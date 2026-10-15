import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { createOutbox, rowCommand, type CaptureInput, type Outbox } from '../src/outbox/outbox';
import { createReplayer, type Replayer } from '../src/outbox/replayer';
import { createOutboxStore, type OutboxStore } from '../src/outbox/store';
import { nodeBridge } from './node-bridge';
import {
  BIZ,
  CTX,
  DEVICE,
  ModelServer,
  deviceKeyPair,
  fakeClock,
  manualTimers,
} from './outbox-helpers';

/**
 * Property tests for the outbox (offline-write-brief §15, client-core row):
 * random captures interleaved with sends under chaos (network errors, 5xx,
 * 401, 429, lost responses), process restarts between any two steps, and
 * server-side deferrals, poison commands and rejections. After the chaos
 * stops and the outbox drains:
 *
 * - every command is finished (synced, in review, or failed): nothing vanished;
 * - every applied command had exactly one effect on the server;
 * - the server saw the device's chain unbroken (seq order, no gap, no edit);
 * - the bytes the server received are the bytes the device stored;
 * - seqs are 1..n with no reuse; no order shows unsent commands.
 */

type Step =
  | { t: 'create'; items: number }
  | { t: 'round'; order: number }
  | { t: 'kot'; order: number }
  | { t: 'void'; order: number; line: number }
  | { t: 'discount'; order: number; value: number }
  | { t: 'pay'; order: number; amount: number }
  | { t: 'status'; order: number; status: 'serving' | 'completed' | 'cancelled' }
  | { t: 'send'; chaos: 'ok' | 'network' | 'http500' | 'http401' | 'http429' | 'lost' }
  | { t: 'restart' }
  | { t: 'time'; ms: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('create' as const),
      items: fc.integer({ min: 1, max: 3 }),
    }),
  },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('round' as const), order: fc.nat(9) }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('kot' as const), order: fc.nat(9) }) },
  {
    weight: 1,
    arbitrary: fc.record({ t: fc.constant('void' as const), order: fc.nat(9), line: fc.nat(5) }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('discount' as const),
      order: fc.nat(9),
      value: fc.constantFrom(5, 10, 35),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      t: fc.constant('pay' as const),
      order: fc.nat(9),
      amount: fc.constantFrom(10, 25, 400),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('status' as const),
      order: fc.nat(9),
      status: fc.constantFrom('serving' as const, 'completed' as const, 'cancelled' as const),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('send' as const),
      chaos: fc.constantFrom(
        'ok' as const,
        'ok' as const,
        'network' as const,
        'http500' as const,
        'http401' as const,
        'http429' as const,
        'lost' as const,
      ),
    }),
  },
  { weight: 1, arbitrary: fc.constant({ t: 'restart' as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('time' as const),
      ms: fc.integer({ min: 0, max: 120_000 }),
    }),
  },
);

async function runScenario(steps: Step[], failSeed: number): Promise<void> {
  const shared: { db: DatabaseSync | null } = { db: null };
  const { key, verify } = await deviceKeyPair();
  const clock = fakeClock();
  const timers = manualTimers(clock);
  // Server-side trouble keyed by seq: some commands fail 1–4 times (4 = stuck,
  // then cleared by the stuck retry); large discounts are refused.
  const server = new ModelServer(verify, {
    failures: (c) => ((c.seq * 7919 + failSeed) % 11 === 0 ? 1 + ((c.seq + failSeed) % 4) : 0),
    reject: (c) =>
      c.kind === 'order.discount' && c.payload.value === 35 ? 'ORDER_DISCOUNT_NOT_ALLOWED' : null,
  });
  let chaos: Step & { t: 'send' } = { t: 'send', chaos: 'ok' };
  const transport = {
    async send(_b: string, body: string) {
      switch (chaos.chaos) {
        case 'network':
          throw new TypeError('offline');
        case 'http500':
          return { status: 500, body: {} };
        case 'http401':
          return { status: 401, body: {} };
        case 'http429':
          return { status: 429, body: { code: 'RATE_LIMITED' } };
        case 'lost': {
          await server.handle(body);
          throw new TypeError('lost');
        }
        default:
          return server.handle(body);
      }
    },
  };

  let store!: OutboxStore;
  let outbox!: Outbox;
  let replayer!: Replayer;
  const boot = () => {
    replayer?.dispose();
    void shared.db; // the database file outlives the process objects
    store = createOutboxStore(nodeBridge(':memory:', shared), DEVICE);
    outbox = createOutbox({
      store,
      businessId: BIZ,
      deviceId: DEVICE,
      deviceKey: key,
      context: () => CTX,
      clock,
    });
    replayer = createReplayer({
      store,
      outbox,
      transport,
      now: clock.now,
      random: () => 0.37,
      setTimer: timers.setTimer,
      clearTimer: timers.clearTimer,
    });
  };
  boot();

  const orders: { id: string; lines: string[] }[] = [];
  const pick = (i: number) => (orders.length ? orders[i % orders.length]! : null);
  const base = { actorUserId: 'u-staff', grantId: 'g-1' };

  for (const step of steps) {
    let input: CaptureInput | null = null;
    switch (step.t) {
      case 'create':
        input = {
          ...base,
          kind: 'order.create',
          payload: {
            orderType: 'takeaway',
            items: Array.from({ length: step.items }, (_, k) => ({
              menuItemId: ['m-tea', 'm-dosa', 'm-water'][k % 3]!,
              quantity: 1,
            })),
          },
        };
        break;
      case 'round': {
        const o = pick(step.order);
        if (o)
          input = {
            ...base,
            kind: 'order.addItems',
            payload: { orderId: o.id, items: [{ menuItemId: 'm-tea', quantity: 1 }] },
          };
        break;
      }
      case 'kot': {
        const o = pick(step.order);
        if (o) input = { ...base, kind: 'order.kot', payload: { orderId: o.id } };
        break;
      }
      case 'void': {
        const o = pick(step.order);
        if (o)
          input = {
            ...base,
            kind: 'order.voidItem',
            payload: { orderId: o.id, itemId: o.lines[step.line % o.lines.length]!, reason: 'wrong_item' },
          };
        break;
      }
      case 'discount': {
        const o = pick(step.order);
        if (o)
          input = {
            ...base,
            kind: 'order.discount',
            payload: { orderId: o.id, type: 'percentage', value: step.value },
          };
        break;
      }
      case 'pay': {
        const o = pick(step.order);
        if (o)
          input = {
            ...base,
            kind: 'payment.record',
            payload: { orderId: o.id, amount: step.amount, method: 'cash' },
          };
        break;
      }
      case 'status': {
        const o = pick(step.order);
        if (o)
          input = {
            ...base,
            kind: 'order.status',
            payload: { orderId: o.id, status: step.status },
          };
        break;
      }
      case 'send':
        chaos = step;
        if (replayer.status.get().state.kind === 'paused') replayer.resume();
        await replayer.kick();
        break;
      case 'restart':
        boot();
        break;
      case 'time':
        clock.advance(step.ms);
        break;
    }
    if (input) {
      const r = await outbox.capture(input);
      if (input.kind === 'order.create') orders.push({ id: r.orderId!, lines: [...r.lineIds] });
      else if (input.kind === 'order.addItems')
        orders.find((o) => o.id === r.orderId)!.lines.push(...r.lineIds);
    }
  }

  // The network comes back for good: drain, retrying stuck commands hourly.
  chaos = { t: 'send', chaos: 'ok' };
  for (let i = 0; i < 400; i++) {
    const st = replayer.status.get().state;
    if (st.kind === 'paused') replayer.resume();
    if (st.kind === 'backoff') clock.advance(Math.max(0, st.until - clock.now()));
    const counts = await store.counts(BIZ);
    if (!counts.pending && !counts.stuck) break;
    // Only stuck work (and what waits on it) is left: the hourly retry fires.
    if (counts.stuck && replayer.status.get().state.kind === 'idle') {
      clock.advance(60 * 60_000);
      timers.fireDue(clock.now());
    }
    timers.fireDue(clock.now());
    await replayer.drain();
  }
  replayer.dispose();

  // ── Invariants ────────────────────────────────────────────────────────
  const counts = await store.counts(BIZ);
  expect(counts.pending, 'nothing left pending').toBeUndefined();
  expect(counts.stuck, 'nothing left stuck').toBeUndefined();
  const all = shared
    .db!.prepare('SELECT id, seq, status, canonical FROM outbox ORDER BY seq')
    .all() as { id: string; seq: number; status: string; canonical: Uint8Array }[];
  expect(all.map((r) => r.seq)).toEqual(all.map((_, i) => i + 1));
  const received = new Set(server.received.flatMap((b) => b.split(/,(?={"actorUserId")/)));
  for (const r of all) {
    const text = new TextDecoder().decode(r.canonical);
    expect(['synced', 'needs_review', 'failed']).toContain(r.status);
    expect(received.has(text), `bytes of seq ${r.seq} arrived verbatim`).toBe(true);
    const stored = server.stored.get(r.id);
    expect(stored, `server finished seq ${r.seq}`).toBeDefined();
    if (stored!.outcome === 'applied') {
      expect(r.status).toBe('synced');
      expect(server.effects.get(r.id)).toBe(1);
    } else {
      expect(r.status).toBe('needs_review');
    }
  }
  expect(server.chainBroken).toBe(false);
  for (const v of await outbox.openOrders()) expect(v.pendingCount).toBe(0);
  // A synced create carries its server number onto the projection.
  for (const o of orders) {
    const createRow = all.find((r) => {
      const cmd = rowCommand({ canonical: new TextDecoder().decode(r.canonical) });
      return (
        cmd.kind === 'order.create' && (cmd.payload.offline as { orderId: string }).orderId === o.id
      );
    });
    const view = await outbox.order(o.id);
    if (createRow?.status === 'synced') expect(view?.order.orderNumber).toMatch(/^ORD-/);
    // A rejected create leaves no order behind on the device.
    if (createRow?.status === 'needs_review') expect(view).toBeNull();
  }
}

describe('outbox properties (fast-check)', () => {
  it('nothing lost, nothing applied twice, chain unbroken, bytes verbatim — under chaos and restarts', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(stepArb, { minLength: 1, maxLength: 60 }),
        fc.nat(1000),
        runScenario,
      ),
      {
        numRuns: Number(process.env.OUTBOX_PROPERTY_RUNS ?? 150),
        seed: Number(process.env.OUTBOX_PROPERTY_SEED ?? 20261015),
      },
    );
  }, 120_000);
});

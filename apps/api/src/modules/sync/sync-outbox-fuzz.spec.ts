// Sync fuzz harness END TO END (OFF-03b acceptance, offline-write-brief §15
// and §16 row 5): the real client outbox and replayer from
// `@ocopus/client-core` — capture, WebCrypto P-256 capture signatures, the
// hash chain, the shared named statements on SQLite (Node's, the same SQL the
// Tauri and Capacitor stores run), batching, backoff, dependencies — talking
// to the real OFF-03a SyncService, OrderService and PaymentService on the
// in-memory money db (transactions, row locks, pricing, idempotency).
//
// Chaos per session: network errors, lost responses (the server applied, the
// device never heard), server failures mid-transaction (poison → stuck →
// hourly retry), 401 → sign-in → resume, the app killed mid-batch and
// restarted from the same database, online menu edits and 86s.
//
// Invariants: every captured command finished on the server exactly once
// (one sync_commands row each), the device's status agrees with the server's
// outcome, one order/payment per applied command with the device's ids,
// every line once, the chain unbroken (the replayer never reorders or skips),
// no failure counters left, and the device's projection prices like the
// server when nothing was re-priced.
//
// SYNC_OUTBOX_FUZZ_ITERATIONS (default 1000 in the unit run; the nightly/acceptance run uses 10000) and SYNC_OUTBOX_FUZZ_SEED
// reproduce a run.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('src/modules/inventory', () => ({
  // The pure flag reader the order service reads through the barrel.
  inventoryFlagsOf: jest.requireActual('src/modules/inventory/inventory-flags')
    .inventoryFlagsOf,
  RefundRestockService: class RefundRestockService {},
}));
jest.mock('src/modules/order/order.gateway', () => ({
  OrderGateway: class OrderGateway {},
}));
jest.mock('src/modules/subscription/usage-tracking.service', () => ({
  UsageTrackingService: class UsageTrackingService {},
}));
jest.mock('src/modules/table/table.service', () => ({
  TableService: class TableService {},
}));
jest.mock('src/modules/loyalty/loyalty.service', () => ({
  LoyaltyService: class LoyaltyService {},
}));
jest.mock('src/modules/tax/tax.service', () => ({
  TaxService: class TaxService {},
}));
jest.mock('src/modules/tax', () => ({
  TaxService: class TaxService {},
  // The pure helpers the order service reads through the barrel.
  resolvePlaceOfSupply: jest.requireActual(
    'src/modules/tax/utils/place-of-supply',
  ).resolvePlaceOfSupply,
  resolveTaxSettings: jest.requireActual('src/modules/tax/utils/tax-settings')
    .resolveTaxSettings,
  // ORD-4: the payment service takes the credit-note allocator from the barrel.
  assignCreditNoteNumberInTx: jest.requireActual(
    'src/modules/tax/utils/credit-note-number',
  ).assignCreditNoteNumberInTx,
}));
jest.mock('src/modules/inventory/inventory.service', () => ({
  InventoryService: class InventoryService {},
}));
jest.mock('src/modules/menu/menu.service', () => ({
  MenuService: class MenuService {},
}));
jest.mock('src/modules/cash-drawer', () => ({
  CashDrawerService: class CashDrawerService {},
}));
jest.mock('src/modules/payment/razorpay/razorpay.service', () => ({
  RazorpayService: class RazorpayService {},
}));
jest.mock('src/modules/payment/gateways/stripe.gateway', () => ({
  StripeGateway: class StripeGateway {},
}));
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 9)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  generateReceiptNumber: () => 'RCPT',
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import { HttpException, Logger } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import type { ReducerContext } from '@ocopus/domain';
import {
  createSyncEnv,
  type SyncEnv,
} from '../../../test/helpers/fake-sync-env';
import { netHeld } from '../../../test/helpers/fake-money-db';
// The client under test, from source (as the apps bundle it).
import {
  createOutbox,
  rowCommand,
  type CaptureInput,
  type Outbox,
} from '../../../../../packages/client-core/src/outbox/outbox';
import {
  createReplayer,
  type Replayer,
  type SyncHttpResponse,
} from '../../../../../packages/client-core/src/outbox/replayer';
import {
  createOutboxStore,
  type OutboxStore,
} from '../../../../../packages/client-core/src/outbox/store';
import {
  memoryDeviceKeyStore,
  type DeviceKey,
} from '../../../../../packages/client-core/src/native/stores';
import { nodeBridge } from '../../../../../packages/client-core/test/node-bridge';

const ITERATIONS = Number(process.env.SYNC_OUTBOX_FUZZ_ITERATIONS ?? 1000);
const SEED = Number(process.env.SYNC_OUTBOX_FUZZ_SEED ?? 20261016);
const STATS: Record<string, number> = {};
const bump = (k: string) => (STATS[k] = (STATS[k] ?? 0) + 1);

/** mulberry32. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p: number) => next() < p,
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
  };
}

const MENU = ['m-tea', 'm-dosa', 'm-water'] as const;

function contextOf(env: SyncEnv): ReducerContext {
  return {
    menu: structuredClone({
      revision: env.menu.revision,
      items: env.menu.items,
      categories: env.menu.categories as {
        id: string;
        requiresKitchen?: boolean;
      }[],
    }),
    tax: { mode: 'flat' },
    taxDefaults: { regimeDefaultRate: 0, flatRate: 5 },
  };
}

type Chaos = 'ok' | 'network' | 'lost' | 'http401' | 'kill';

interface Device {
  store: OutboxStore;
  outbox: Outbox;
  replayer: Replayer;
}

let key: DeviceKey;

async function runIteration(i: number): Promise<void> {
  const r = prng(SEED + i * 7919);
  const env = createSyncEnv({
    deviceKey: { publicKey: key.publicKey, keyAlgorithm: 'p256' },
  });
  const shared: { db: DatabaseSync | null } = { db: null };
  let vnow = Date.parse('2026-10-15T10:00:00.000Z');
  const timers = new Map<number, { at: number; fn: () => void }>();
  let tid = 0;
  let ctx = contextOf(env);
  let chaos: Chaos = 'ok';
  let menuMoved = false;

  const transport = {
    async send(_biz: string, body: string): Promise<SyncHttpResponse> {
      const mode = chaos;
      if (mode === 'network') throw new TypeError('fetch failed');
      if (mode === 'http401')
        return { status: 401, body: { code: 'UNAUTHORIZED' } };
      if (r.chance(0.12)) env.failNextTransactions(r.int(1, 2)); // 5xx mid-transaction
      let res: SyncHttpResponse;
      try {
        // The HTTP layer parses the body: exactly the stored bytes.
        const parsed = JSON.parse(body) as { commands: unknown[] };
        res = { status: 200, body: await env.send(parsed.commands) };
      } catch (error) {
        if (error instanceof HttpException) {
          res = { status: error.getStatus(), body: error.getResponse() };
        } else {
          res = { status: 500, body: { code: 'INTERNAL' } };
        }
      }
      if (mode === 'lost' || mode === 'kill')
        throw new TypeError('connection reset');
      return res;
    },
  };

  let device!: Device;
  const boot = (): Device => {
    device?.replayer.dispose();
    const store = createOutboxStore(
      nodeBridge(':memory:', shared),
      env.grant.claims.sub,
    );
    const outbox = createOutbox({
      store,
      businessId: env.grant.claims.bid,
      deviceId: env.grant.claims.sub,
      deviceKey: key,
      context: () => ctx,
      refs: () => ({ deviceCode: 'A1', day: '2026-10-15' }),
    });
    const replayer = createReplayer({
      store,
      outbox,
      transport,
      now: () => vnow,
      random: () => r.next(),
      setTimer: (fn, ms) => {
        tid += 1;
        timers.set(tid, { at: vnow + ms, fn });
        return tid;
      },
      clearTimer: (h) => {
        timers.delete(h as number);
      },
      maxBatch: r.pick([50, 50, 8, 3]),
    });
    return { store, outbox, replayer };
  };
  device = boot();

  const fireDue = () => {
    for (const [id, t] of [...timers]) {
      if (t.at <= vnow) {
        timers.delete(id);
        t.fn();
      }
    }
  };

  // ── One offline session through the outbox, sends interleaved ─────────
  const orders: { id: string; lines: string[]; createId: string }[] = [];
  const nOrders = r.int(1, 4);
  const actor = () => r.pick(['u-staff', 'u-staff2', 'u-mgr']);
  const capture = async (input: CaptureInput) => {
    try {
      return await device.outbox.capture(input);
    } catch (error) {
      // A line the device's menu no longer has (deleted mid-session) is
      // refused at capture, as the till would. Nothing was stored.
      if ((error as { code?: string }).code === 'OUTBOX_ITEM_NOT_ON_MENU')
        return null;
      throw error;
    }
  };
  const maybeSend = async () => {
    if (!r.chance(0.35)) return;
    vnow += r.int(0, 90_000); // time passes: backoffs run out
    fireDue();
    chaos = r.pick<Chaos>([
      'ok',
      'ok',
      'ok',
      'network',
      'lost',
      'http401',
      'kill',
    ]);
    bump(`chaos:${chaos}`);
    await device.replayer.kick();
    if (chaos === 'kill') device = boot(); // the app died mid-batch: restart
    if (device.replayer.status.get().state.kind === 'paused')
      device.replayer.resume();
    chaos = 'ok';
  };

  for (let o = 0; o < nOrders; o++) {
    const items = Array.from({ length: r.int(1, 3) }, () => ({
      menuItemId: r.pick(MENU),
      quantity: r.int(1, 3),
    }));
    const created = await capture({
      kind: 'order.create',
      payload: { orderType: 'takeaway', items },
      actorUserId: actor(),
      grantId: env.grant.id,
    });
    if (!created) continue;
    const ord = {
      id: created.orderId!,
      lines: [...created.lineIds],
      createId: created.commandId,
    };
    orders.push(ord);
    await maybeSend();

    // Online interference during the outage (another phone on 4G).
    if (r.chance(0.05)) {
      env.publishMenu((xs) => {
        const it = r.pick(xs);
        it.price = Math.max(1, it.price + r.pick([-5, 5, 10]));
      });
      menuMoved = true;
    }
    if (r.chance(0.03)) {
      const it = r.pick(env.menu.items);
      it.isAvailable = !it.isAvailable;
    }
    if (r.chance(0.04)) ctx = contextOf(env); // the device catches the new menu

    for (let k = r.int(0, 2); k > 0; k--) {
      const round = await capture({
        kind: 'order.addItems',
        payload: {
          orderId: ord.id,
          items: [{ menuItemId: r.pick(MENU), quantity: r.int(1, 2) }],
        },
        actorUserId: actor(),
        grantId: env.grant.id,
      });
      if (round) ord.lines.push(...round.lineIds);
      await maybeSend();
    }
    if (r.chance(0.7)) {
      await capture({
        kind: 'order.kot',
        payload: { orderId: ord.id, printedAt: new Date().toISOString() },
        actorUserId: actor(),
        grantId: env.grant.id,
      });
    }
    if (r.chance(0.4)) {
      await capture({
        kind: 'order.voidItem',
        payload: {
          orderId: ord.id,
          itemId: r.pick(ord.lines),
          reason: 'customer_changed_mind',
        },
        actorUserId: r.pick(['u-staff', 'u-mgr']),
        grantId: env.grant.id,
      });
    }
    if (r.chance(0.4)) {
      await capture({
        kind: 'order.discount',
        payload: {
          orderId: ord.id,
          type: 'percentage',
          value: r.pick([5, 10, 20, 35]),
        },
        actorUserId: actor(),
        grantId: env.grant.id,
      });
    }
    if (r.chance(0.5)) {
      await capture({
        kind: 'kds.itemStatus',
        payload: {
          orderId: ord.id,
          itemIds: [r.pick(ord.lines)],
          status: r.pick(['preparing', 'ready', 'served'] as const),
        },
        actorUserId: actor(),
        grantId: env.grant.id,
      });
    }
    await maybeSend();
    for (let p = r.int(0, 2); p > 0; p--) {
      await capture({
        kind: 'payment.record',
        payload: {
          orderId: ord.id,
          amount: r.pick([5, 10, 15, 400]),
          method: 'cash',
        },
        actorUserId: actor(),
        grantId: env.grant.id,
      });
    }
    if (r.chance(0.3)) {
      await capture({
        kind: 'order.status',
        payload: {
          orderId: ord.id,
          status: r.pick(['serving', 'completed'] as const),
        },
        actorUserId: actor(),
        grantId: env.grant.id,
      });
    }
    await maybeSend();
  }

  // ── The network comes back for good ───────────────────────────────────
  chaos = 'ok';
  for (let guard = 0; ; guard++) {
    if (guard > 600) throw new Error(`iteration ${i}: did not drain`);
    const counts = await device.store.counts(env.grant.claims.bid);
    if (!counts.pending && !counts.stuck) break;
    const st = device.replayer.status.get().state;
    if (st.kind === 'paused') device.replayer.resume();
    if (st.kind === 'backoff') vnow = Math.max(vnow, st.until);
    if (st.kind === 'idle' && counts.stuck) vnow += 60 * 60_000; // hourly stuck retry
    fireDue();
    await device.replayer.drain();
  }
  device.replayer.dispose();

  // ── Invariants ────────────────────────────────────────────────────────
  const db = shared.db!;
  const local = db
    .prepare('SELECT id, seq, kind, status, canonical FROM outbox ORDER BY seq')
    .all() as {
    id: string;
    seq: number;
    kind: string;
    status: string;
    canonical: Uint8Array;
  }[];
  const rows = env.side.syncCommands;
  // seqs are 1..n, never reused.
  expect(local.map((x) => x.seq)).toEqual(local.map((_, k) => k + 1));
  // One server row per captured command, and nothing the device didn't capture.
  expect(new Set(rows.map((s) => s.commandId)).size).toBe(rows.length);
  expect(rows.map((s) => s.commandId).sort()).toEqual(
    local.map((x) => x.id).sort(),
  );
  const outcome = new Map(rows.map((s) => [s.commandId as string, s]));
  for (const x of local) {
    const s = outcome.get(x.id)!;
    bump(`${x.kind}:${s.outcome}${s.code ? `:${s.code}` : ''}`);
    if (s.outcome === 'rejected') {
      expect(['needs_review', 'failed']).toContain(x.status);
    } else {
      expect(x.status).toBe('synced');
    }
  }
  const applied = (kind: string) =>
    local.filter(
      (x) => x.kind === kind && outcome.get(x.id)!.outcome !== 'rejected',
    );

  // Orders: one per applied create, with the device's id and key.
  const creates = applied('order.create');
  expect(env.db.orders).toHaveLength(creates.length);
  for (const c of creates) {
    const cmd = rowCommand({
      canonical: Buffer.from(c.canonical).toString('utf8'),
    });
    const o = env.db.orders.find(
      (x) => x.id === (cmd.payload.offline as { orderId: string }).orderId,
    );
    expect(o).toBeDefined();
    expect(o!.idempotencyKey).toBe(c.id);
  }
  // Lines: every applied create/round line exactly once on its order.
  for (const o of env.db.orders) {
    const ids = (o.items as Array<{ id: string }>).map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    const expected = local
      .filter(
        (x) =>
          (x.kind === 'order.create' || x.kind === 'order.addItems') &&
          outcome.get(x.id)!.outcome !== 'rejected',
      )
      .map((x) =>
        rowCommand({ canonical: Buffer.from(x.canonical).toString('utf8') }),
      )
      .filter((c) =>
        c.kind === 'order.create'
          ? (c.payload.offline as { orderId: string }).orderId === o.id
          : c.payload.orderId === o.id,
      )
      .flatMap((c) => (c.payload.offline as { lineIds: string[] }).lineIds);
    expect([...ids].sort()).toEqual([...expected].sort());
    const held = netHeld(env.db, o.id);
    expect(Number(o.balanceDue)).toBeCloseTo(
      Math.max(0, o.pricing.total - held),
      2,
    );

    // The device's projection prices like the server when nothing was re-priced.
    const view = await device.outbox.order(o.id);
    expect(view).not.toBeNull();
    expect(view!.pendingCount).toBe(0);
    expect(view!.order.orderNumber).toBe(o.orderNumber);
    const flags = (o.offlineFlags as string[]) ?? [];
    const repriced =
      menuMoved ||
      flags.some((f) =>
        ['repriced', 'item_deleted', 'priced_from_offline_menu'].includes(f),
      );
    if (!repriced) {
      if (
        process.env.FUZZ_DEBUG &&
        Math.abs(view!.order.pricing.total - o.pricing.total) > 0.004
      ) {
        process.stdout.write(
          JSON.stringify(
            {
              local: view!.order,
              server: {
                items: o.items,
                pricing: o.pricing,
                discounts: o.discountsApplied,
              },
            },
            null,
            1,
          ),
        );
      }
      expect(view!.order.pricing.subtotal).toBeCloseTo(o.pricing.subtotal, 2);
      expect(view!.order.pricing.discountAmount).toBeCloseTo(
        o.pricing.discountAmount,
        2,
      );
      expect(view!.order.pricing.total).toBeCloseTo(o.pricing.total, 2);
      bump('parity:checked');
    }
  }
  // Payments: one per applied payment command, with the device's id.
  const pays = applied('payment.record');
  expect(env.db.payments).toHaveLength(pays.length);
  for (const p of pays) {
    const cmd = rowCommand({
      canonical: Buffer.from(p.canonical).toString('utf8'),
    });
    const row = env.db.payments.find((x) => x.idempotencyKey === p.id);
    expect(row?.id).toBe(
      (cmd.payload.offline as { paymentId: string }).paymentId,
    );
  }
  // The chain: the replayer never reorders or skips an unseen seq.
  if (local.length) {
    const head = env.side.deviceSyncState[0];
    expect(head.lastSeq).toBe(local.length);
    expect(head.chainBrokenAt ?? null).toBeNull();
  }
  expect(env.side.syncFailures).toHaveLength(0);
  db.close();
}

describe(`client outbox ↔ sync endpoint fuzz (${ITERATIONS} iterations, seed ${SEED})`, () => {
  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    key = await memoryDeviceKeyStore().create();
  });
  afterAll(() => {
    jest.restoreAllMocks();
    if (process.env.SYNC_FUZZ_STATS) {
      process.stdout.write(`${JSON.stringify(STATS, null, 1)}\n`);
    }
  });

  it(
    'a device-signed outbox drains every captured command exactly once, in order, under chaos and restarts',
    async () => {
      const from = Number(process.env.SYNC_OUTBOX_FUZZ_FROM ?? 0);
      for (let i = from; i < from + ITERATIONS; i++) {
        try {
          await runIteration(i);
        } catch (error) {
          throw new Error(
            `outbox fuzz iteration ${i} failed (SYNC_OUTBOX_FUZZ_SEED=${SEED}): ${(error as Error).stack ?? (error as Error).message}`,
          );
        }
      }
    },
    60 * 60_000,
  );
});

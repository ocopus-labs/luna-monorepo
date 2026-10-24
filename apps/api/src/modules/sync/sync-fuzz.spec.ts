// Sync fuzz harness, API side (OFF-03a acceptance, offline-write-brief §15):
// random offline sessions replayed with random batching, duplicates, resends
// of answered commands, lost responses, server failures mid-transaction and
// reordered batches, then invariants: every command finishes, every effect
// happened exactly once, totals and balances agree, answers are stable.
//
// SYNC_FUZZ_ITERATIONS (default 1000) and SYNC_FUZZ_SEED reproduce a run.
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

import { Logger } from '@nestjs/common';
import type { OfflineCommand } from '@ocopus/domain';
import {
  createSyncEnv,
  line,
  testUuid,
  type SyncEnv,
} from '../../../test/helpers/fake-sync-env';
import { netHeld } from '../../../test/helpers/fake-money-db';

const ITERATIONS = Number(process.env.SYNC_FUZZ_ITERATIONS ?? 1000);
const SEED = Number(process.env.SYNC_FUZZ_SEED ?? 20261015);

/** mulberry32: a small seeded PRNG, so a failing iteration can be replayed. */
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
    shuffle: <T>(xs: T[]) => {
      for (let i = xs.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [xs[i], xs[j]] = [xs[j], xs[i]];
      }
      return xs;
    },
  };
}

const MENU = ['m-tea', 'm-dosa', 'm-water'] as const;
const NAMES: Record<string, string> = {
  'm-tea': 'Tea',
  'm-dosa': 'Dosa',
  'm-water': 'Water',
};
const STATS: Record<string, number> = {};
const TERMINAL = new Set([
  'applied',
  'applied_with_flags',
  'replayed',
  'rejected',
]);

interface Captured {
  cmd: OfflineCommand;
  orderKey?: string;
}

/** One random offline session on one till: the commands in capture (seq) order. */
function captureSession(env: SyncEnv, r: ReturnType<typeof prng>): Captured[] {
  const out: Captured[] = [];
  const orders = r.int(1, 4);
  for (let o = 0; o < orders; o++) {
    const orderId = testUuid();
    const lines: string[] = [];
    const deps: string[] = [];
    const rounds: string[] = [];
    const n = r.int(1, 3);
    const items = Array.from({ length: n }, () => r.pick(MENU));
    const lineIds = items.map(() => testUuid());
    lines.push(...lineIds);
    const create = env.cmd(
      'order.create',
      {
        orderType: 'takeaway',
        items: items.map((id) => line(id, NAMES[id], r.int(1, 3))),
        offline: {
          orderId,
          lineIds,
          capturedUnitPrices: items.map(
            (id) => env.menu.items.find((m) => m.id === id)?.price ?? 0,
          ),
        },
      },
      { actor: r.pick(['u-staff', 'u-staff2', 'u-mgr']) },
    );
    out.push({ cmd: create, orderKey: orderId });
    deps.push(create.id);

    for (let k = r.int(0, 2); k > 0; k--) {
      const id = r.pick(MENU);
      const lid = testUuid();
      const round = env.cmd(
        'order.addItems',
        {
          orderId,
          items: [line(id, NAMES[id], r.int(1, 2))],
          offline: {
            lineIds: [lid],
            capturedUnitPrices: [
              env.menu.items.find((m) => m.id === id)?.price ?? 0,
            ],
          },
        },
        { dependsOn: [create.id] },
      );
      out.push({ cmd: round, orderKey: orderId });
      deps.push(round.id);
      rounds.push(round.id);
      lines.push(lid);
    }
    if (r.chance(0.7)) {
      const kot = env.cmd(
        'order.kot',
        {
          orderId,
          lineIds: lines.slice(),
          printedAt: new Date().toISOString(),
        },
        { dependsOn: deps.slice() },
      );
      out.push({ cmd: kot, orderKey: orderId });
      deps.push(kot.id);
    }
    if (r.chance(0.4)) {
      const void1 = env.cmd(
        'order.voidItem',
        { orderId, itemId: r.pick(lines), reason: 'customer_changed_mind' },
        { dependsOn: deps.slice(), actor: r.pick(['u-staff', 'u-mgr']) },
      );
      out.push({ cmd: void1, orderKey: orderId });
      deps.push(void1.id);
    }
    if (r.chance(0.4)) {
      const disc = env.cmd(
        'order.discount',
        { orderId, type: 'percentage', value: r.pick([5, 10, 20, 35]) },
        { dependsOn: [create.id] },
      );
      out.push({ cmd: disc, orderKey: orderId });
      deps.push(disc.id);
    }
    if (r.chance(0.5)) {
      const bump = env.cmd(
        'kds.itemStatus',
        {
          orderId,
          itemIds: [r.pick(lines)],
          status: r.pick(['preparing', 'ready', 'served']),
        },
        { dependsOn: [create.id] },
      );
      out.push({ cmd: bump, orderKey: orderId });
    }
    for (let p = r.int(0, 2); p > 0; p--) {
      const pay = env.cmd(
        'payment.record',
        {
          orderId,
          amount: r.pick([5, 10, 15, 400]),
          method: 'cash',
          offline: { paymentId: testUuid() },
        },
        // Brief §3.2: a payment depends on the order's create and rounds.
        { dependsOn: [create.id, ...rounds] },
      );
      out.push({ cmd: pay, orderKey: orderId });
    }
    if (r.chance(0.3)) {
      const done = env.cmd(
        'order.status',
        { orderId, status: r.pick(['serving', 'completed']) },
        { dependsOn: deps.slice() },
      );
      out.push({ cmd: done, orderKey: orderId });
    }
  }
  return out;
}

interface Answer {
  outcome: string;
  code?: string;
  refs?: object;
}

async function runIteration(i: number): Promise<void> {
  const r = prng(SEED + i * 7919);
  const env = createSyncEnv();
  const session = captureSession(env, r);
  const byId = new Map(session.map((c) => [c.cmd.id, c]));
  const done = new Map<string, Answer>(); // first terminal answer the device saw
  const shuffled = r.chance(0.25); // this device reorders batches (a hub + direct path)
  let rounds = 0;
  while (done.size < session.length) {
    rounds += 1;
    if (rounds > 400) throw new Error(`iteration ${i}: did not converge`);
    // Online interference during the outage.
    if (r.chance(0.05)) {
      env.publishMenu((items) => {
        const it = r.pick(items);
        it.price = Math.max(1, it.price + r.pick([-5, 5, 10]));
      });
    }
    if (r.chance(0.03)) {
      const it = r.pick(env.menu.items);
      it.isAvailable = !it.isAvailable;
    }
    const pending = session.filter((c) => !done.has(c.cmd.id));
    const size = r.int(1, Math.min(8, pending.length));
    let batch = pending.slice(0, size).map((c) => c.cmd);
    if (r.chance(0.3)) batch.push(r.pick(batch)); // duplicate in the batch
    if (done.size > 0 && r.chance(0.3)) {
      batch.unshift(byId.get(r.pick([...done.keys()]))!.cmd); // resend an answered one
    }
    if (shuffled && r.chance(0.5)) batch = r.shuffle(batch);
    if (r.chance(0.15)) env.failNextTransactions(r.int(1, 2)); // 5xx mid-transaction
    const lostResponse = r.chance(0.1);

    const res = await env.send(batch);
    if (lostResponse) continue;
    for (const result of res.results) {
      const prior = done.get(result.id);
      if (prior) {
        // A finished command answers the same way forever.
        if (prior.outcome === 'rejected') {
          expect(result).toMatchObject({
            outcome: 'rejected',
            code: prior.code,
          });
        } else if (TERMINAL.has(result.outcome)) {
          expect(result.outcome).toBe('replayed');
          expect(result.refs ?? {}).toEqual(prior.refs ?? {});
        }
        continue;
      }
      if (TERMINAL.has(result.outcome)) {
        done.set(result.id, {
          outcome: result.outcome,
          code: result.code,
          refs: result.refs,
        });
      } else {
        expect(['deferred', 'retry']).toContain(result.outcome);
      }
    }
  }

  // ── Invariants ────────────────────────────────────────────────────────
  const rows = env.side.syncCommands;
  for (const s of rows) {
    const key = `${s.kind}:${s.outcome}${s.code ? `:${s.code}` : ''}`;
    STATS[key] = (STATS[key] ?? 0) + 1;
  }
  // One row per command, never two.
  expect(new Set(rows.map((s) => s.commandId)).size).toBe(rows.length);
  expect(rows).toHaveLength(session.length);
  const finished = (kind: string) =>
    session.filter(
      (c) =>
        c.cmd.kind === kind &&
        rows.find((s) => s.commandId === c.cmd.id)!.outcome !== 'rejected',
    );

  // Orders: exactly one per applied create, with the device's id and key.
  const creates = finished('order.create');
  expect(env.db.orders).toHaveLength(creates.length);
  for (const c of creates) {
    const o = env.db.orders.find((x) => x.id === c.orderKey);
    expect(o).toBeDefined();
    expect(o!.idempotencyKey).toBe(c.cmd.id);
  }

  // Lines: every applied create/round line exactly once on its order.
  for (const o of env.db.orders) {
    const ids = (o.items as Array<{ id: string }>).map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    const expected = session
      .filter(
        (c) =>
          c.orderKey === o.id &&
          (c.cmd.kind === 'order.create' || c.cmd.kind === 'order.addItems') &&
          rows.find((s) => s.commandId === c.cmd.id)!.outcome !== 'rejected',
      )
      .flatMap((c) => (c.cmd.payload.offline as { lineIds: string[] }).lineIds);
    expect([...ids].sort()).toEqual([...expected].sort());

    // Totals: the subtotal is the live lines; the balance is total − held.
    const live = (
      o.items as Array<{ status: string; totalPrice: number }>
    ).filter((x) => x.status !== 'cancelled');
    const subtotal =
      Math.round(live.reduce((s, x) => s + x.totalPrice, 0) * 100) / 100;
    expect(o.pricing.subtotal).toBeCloseTo(subtotal, 2);
    const held = netHeld(env.db, o.id);
    expect(Number(o.balanceDue)).toBeCloseTo(
      Math.max(0, o.pricing.total - held),
      2,
    );
    // More cash than the bill only ever lands flagged (the excess is owed
    // back); an offline cash tender is never refused for the balance.
    if (
      held > o.pricing.total + 0.005 ||
      (o.status === 'cancelled' && held > 0)
    ) {
      // Either the cash itself overpaid (flagged), or a later void or
      // discount brought the bill under what was held (a refund owed, audited
      // by the re-price as online).
      const refundDue = (o.auditTrail as Array<{ action: string }>).some(
        (e) => e.action === 'order.refund_required',
      );
      expect(
        refundDue || (o.offlineFlags as string[]).includes('overpaid_offline'),
      ).toBe(true);
    }

    // KOT audit entries = applied KOT commands for this order.
    const kots = session.filter(
      (c) =>
        c.orderKey === o.id &&
        c.cmd.kind === 'order.kot' &&
        rows.find((s) => s.commandId === c.cmd.id)!.outcome !== 'rejected',
    ).length;
    const printed = (o.auditTrail as Array<{ action: string }>).filter((e) =>
      e.action.startsWith('order.kot_'),
    ).length;
    expect(printed).toBe(kots);
  }

  // Payments: one per applied payment command, keyed by it, with its id.
  const pays = finished('payment.record');
  expect(env.db.payments).toHaveLength(pays.length);
  for (const c of pays) {
    const p = env.db.payments.find((x) => x.idempotencyKey === c.cmd.id);
    expect(p?.id).toBe(
      (c.cmd.payload.offline as { paymentId: string }).paymentId,
    );
  }

  // The chain: the head is the last seq; an in-order device is never "broken".
  const head = env.side.deviceSyncState[0];
  expect(head.lastSeq).toBe(Math.max(...session.map((c) => c.cmd.seq)));
  if (!shuffled) expect(head.chainBrokenAt ?? null).toBeNull();
  // Nothing left counted as failing.
  expect(env.side.syncFailures).toHaveLength(0);
}

describe(`offline sync fuzz (${ITERATIONS} iterations, seed ${SEED})`, () => {
  beforeAll(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterAll(() => {
    jest.restoreAllMocks();
    if (process.env.SYNC_FUZZ_STATS) {
      process.stdout.write(`${JSON.stringify(STATS, null, 1)}\n`);
    }
  });

  it(
    'exactly-once effects and consistent totals under retries, duplicates, reorders and failures',
    async () => {
      for (let i = 0; i < ITERATIONS; i++) {
        try {
          await runIteration(i);
        } catch (error) {
          throw new Error(
            `fuzz iteration ${i} failed (SYNC_FUZZ_SEED=${SEED}): ${(error as Error).message}`,
          );
        }
      }
    },
    30 * 60_000,
  );
});

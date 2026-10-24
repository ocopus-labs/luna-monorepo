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
import {
  BIZ,
  createSyncEnv,
  line,
  testUuid,
  type SyncEnv,
} from '../../../test/helpers/fake-sync-env';

// OFF-07: manager approvals offline (offline-write-brief §9) on the in-memory
// money db, as sync-tenders.spec.ts: transactions, locks, pricing, payment
// state, the capture signatures and the grant checks are real.

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const approvalBy = (approverUserId: string, at = new Date()) => ({
  approverUserId,
  method: 'device_pin' as const,
  at: at.toISOString(),
});

/** An offline takeaway of `dosas` Dosas (₹80 each + 5 % tax), lines of ≤ 999. */
async function placed(env: SyncEnv, dosas: number, capturedAt?: Date) {
  const orderId = testUuid();
  const items: ReturnType<typeof line>[] = [];
  for (let left = dosas; left > 0; left -= 999) {
    items.push({
      ...line('m-dosa', 'Dosa', Math.min(999, left)),
      basePrice: 80,
    });
  }
  const command = env.cmd(
    'order.create',
    {
      orderType: 'takeaway',
      items,
      offline: {
        orderId,
        lineIds: items.map(() => testUuid()),
        capturedUnitPrices: items.map(() => 80),
      },
    },
    capturedAt ? { capturedAt } : {},
  );
  expect((await env.send([command])).results[0].outcome).toBe('applied');
  return orderId;
}

const discount = (
  env: SyncEnv,
  orderId: string,
  value: number,
  approval?: ReturnType<typeof approvalBy>,
  capturedAt?: Date,
) =>
  env.cmd(
    'order.discount',
    { orderId, type: 'percentage', value, reason: 'regular' },
    {
      ...(approval && { approval }),
      ...(capturedAt && { capturedAt }),
    },
  );

const order = (env: SyncEnv, id: string) =>
  env.db.orders.find((o) => o.id === id)!;

const alerts = (env: SyncEnv) =>
  env.events.emit.mock.calls.filter(
    ([name, e]) =>
      name === 'device.attention' && e.issue === 'offline_over_limit',
  );

const syncAudit = (env: SyncEnv) =>
  (
    env.db as unknown as { auditLogs: Array<Record<string, any>> }
  ).auditLogs.filter((a) => a.action === 'sync.command_applied');

describe('OFF-07 — manager approvals offline (offline-write-brief §9)', () => {
  it('a STAFF discount above 20 % approved with a manager’s device PIN syncs with approvedBy and offline_device_pin in the audit', async () => {
    const env = createSyncEnv();
    const orderId = await placed(env, 25); // ₹2 000 subtotal
    const res = await env.send([
      discount(env, orderId, 30, approvalBy('u-mgr')),
    ]);
    expect(res.results[0]).toMatchObject({ outcome: 'applied' });
    expect(res.results[0].flags ?? []).toEqual([]);
    const row = order(env, orderId);
    expect(row.pricing.discountAmount).toBe(600);
    expect(row.discountsApplied.at(-1)).toMatchObject({
      value: 30,
      approvedBy: 'u-mgr',
    });
    expect(row.auditTrail.at(-1)).toMatchObject({
      action: 'order.discount_applied',
      details: {
        approvedBy: 'u-mgr',
        approval: 'offline_device_pin',
        source: 'offline',
      },
    });
    expect(syncAudit(env).at(-1)?.details).toMatchObject({
      approval: 'offline_device_pin',
      approvedBy: 'u-mgr',
    });
    expect(row.offlineFlags ?? []).toEqual([]);
    expect(alerts(env)).toHaveLength(0);
    // Counted against the device's approvals this offline period.
    expect(
      env.side.syncCommands.find((c) => c.kind === 'order.discount'),
    ).toMatchObject({ capBucket: 'discount_above_staff', capAmount: 600 });
  });

  it('an approved discount over the grant’s limits (a tampered device) is applied, flagged discount_over_offline_cap and the owner is alerted', async () => {
    const env = createSyncEnv();
    // Above 50 %.
    const a = await placed(env, 25);
    const pct = await env.send([discount(env, a, 60, approvalBy('u-mgr'))]);
    expect(pct.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['discount_over_offline_cap'],
    });
    expect(order(env, a).pricing.discountAmount).toBe(1200);
    // Above ₹2 000 on one order (25 % of ₹10 000).
    const b = await placed(env, 125);
    const amt = await env.send([discount(env, b, 25, approvalBy('u-mgr'))]);
    expect(amt.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['discount_over_offline_cap'],
    });
    expect(order(env, b).discountsApplied.at(-1).approvedBy).toBe('u-mgr');
    expect(order(env, b).offlineFlags).toContain('discount_over_offline_cap');
    expect(syncAudit(env).at(-1)?.details.notes.discountOverCap).toMatchObject({
      amount: 2500,
      approvedBy: 'u-mgr',
    });
    expect(alerts(env)).toHaveLength(2);
    expect(alerts(env)[0][1]).toMatchObject({
      businessId: BIZ,
      deviceId: 'dev-1',
    });
  });

  it('a non-manager approver or one not in the grant is refused: applied under the actor’s caps, flagged and alerted', async () => {
    const env = createSyncEnv();
    // Ravi is STAFF in the grant.
    const a = await placed(env, 25);
    const staffApprover = await env.send([
      discount(env, a, 30, approvalBy('u-staff2')),
    ]);
    expect(staffApprover.results[0].outcome).toBe('applied_with_flags');
    expect(staffApprover.results[0].flags).toEqual(
      expect.arrayContaining([
        'offline_approval_refused',
        'discount_over_offline_cap',
      ]),
    );
    expect(order(env, a).discountsApplied.at(-1).approvedBy).toBeUndefined();
    expect(syncAudit(env).at(-1)?.details).toMatchObject({
      approvalRefused: true,
    });

    // Kiran is an active manager of the business but not in this grant.
    env.side.businessUsers.push({
      id: 'bu-x',
      businessId: BIZ,
      userId: 'u-kiran',
      role: 'manager',
      status: 'active',
      deactivatedAt: null,
    });
    const b = await placed(env, 25);
    const outsider = await env.send([
      discount(env, b, 30, approvalBy('u-kiran')),
    ]);
    expect(outsider.results[0].flags).toEqual(
      expect.arrayContaining([
        'offline_approval_refused',
        'discount_over_offline_cap',
      ]),
    );
    expect(order(env, b).offlineFlags).toContain('offline_approval_refused');
    expect(alerts(env)).toHaveLength(2);
  });

  it('the approver must have been a MANAGER+ member at capture (demoted or removed before it = refused)', async () => {
    const env = createSyncEnv();
    const mgr = env.side.businessUsers.find((r) => r.userId === 'u-mgr')!;
    const capturedAt = new Date(Date.now() - 60_000);
    // Demoted after the capture: the grant's role stands.
    mgr.role = 'staff';
    mgr.previousRole = 'manager';
    mgr.roleChangedAt = new Date();
    const a = await placed(env, 25, capturedAt);
    const later = await env.send([
      discount(env, a, 30, approvalBy('u-mgr', capturedAt), capturedAt),
    ]);
    expect(later.results[0]).toMatchObject({ outcome: 'applied' });
    expect(order(env, a).discountsApplied.at(-1).approvedBy).toBe('u-mgr');
    // Demoted before the capture: refused.
    mgr.roleChangedAt = new Date(Date.now() - 120_000);
    const b = await placed(env, 25, capturedAt);
    const before = await env.send([
      discount(env, b, 30, approvalBy('u-mgr', capturedAt), capturedAt),
    ]);
    expect(before.results[0].flags).toContain('offline_approval_refused');
    // Demoted before the capture, promoted back after it: the role in
    // between (staff) is the role then, so still refused.
    Object.assign(mgr, {
      role: 'manager',
      previousRole: 'staff',
      roleChangedAt: new Date(),
    });
    const b2 = await placed(env, 25, capturedAt);
    const between = await env.send([
      discount(env, b2, 30, approvalBy('u-mgr', capturedAt), capturedAt),
    ]);
    expect(between.results[0].flags).toContain('offline_approval_refused');
    // Removed before the capture: refused.
    Object.assign(mgr, {
      role: 'manager',
      roleChangedAt: null,
      previousRole: null,
      status: 'removed',
      deactivatedAt: new Date(Date.now() - 120_000),
    });
    const c = await placed(env, 25, capturedAt);
    const removed = await env.send([
      discount(env, c, 30, approvalBy('u-mgr', capturedAt), capturedAt),
    ]);
    expect(removed.results[0].flags).toContain('offline_approval_refused');
  });

  it('a void after the KOT: approved = applied with the approver on the line; a refused approver = applied and flagged, never lost', async () => {
    const env = createSyncEnv();
    const orderId = await placed(env, 3);
    const round = env.cmd('order.addItems', {
      orderId,
      items: [{ ...line('m-tea', 'Tea', 2), basePrice: 20 }],
      offline: { lineIds: [testUuid()], capturedUnitPrices: [20] },
    });
    await env.send([round]);
    const lineIds = (order(env, orderId).items as Array<{ id: string }>).map(
      (i) => i.id,
    );
    await env.send([env.cmd('order.kot', { orderId, lineIds })]);

    // STAFF alone: refused (needs a manager).
    const alone = env.cmd('order.voidItem', {
      orderId,
      itemId: lineIds[0],
      reason: 'wrong_item',
    });
    expect((await env.send([alone])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });

    const approved = env.cmd(
      'order.voidItem',
      { orderId, itemId: lineIds[0], reason: 'wrong_item' },
      { approval: approvalBy('u-mgr') },
    );
    expect((await env.send([approved])).results[0].outcome).toBe('applied');
    const row = order(env, orderId);
    expect(row.items[0].status).toBe('cancelled');
    expect(row.auditTrail.at(-1)).toMatchObject({
      action: 'order.item_cancelled',
      details: { approvedBy: 'u-mgr', approval: 'offline_device_pin' },
    });

    // A STAFF "approver" (only a tampered device names one): still refused.
    const forged = env.cmd(
      'order.voidItem',
      { orderId, itemId: lineIds[1], reason: 'wrong_item' },
      { approval: approvalBy('u-staff2') },
    );
    expect((await env.send([forged])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });
    expect(order(env, orderId).items[1].status).not.toBe('cancelled');

    // The manager in the grant, demoted before the capture (the till hadn't
    // heard): the void the till made stands, flagged and alerted.
    const mgr = env.side.businessUsers.find((r) => r.userId === 'u-mgr')!;
    Object.assign(mgr, {
      role: 'staff',
      previousRole: 'manager',
      roleChangedAt: new Date(Date.now() - 60_000),
    });
    const stale = env.cmd(
      'order.voidItem',
      { orderId, itemId: lineIds[1], reason: 'wrong_item' },
      { approval: approvalBy('u-mgr') },
    );
    const res = await env.send([stale]);
    expect(res.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['offline_approval_refused'],
    });
    expect(order(env, orderId).items[1].status).toBe('cancelled');
    expect(alerts(env)).toHaveLength(1);
  });

  it('cancelling an order the kitchen had: STAFF alone refused; approved = applied with the approver in the order audit; a non-approver stays refused', async () => {
    const env = createSyncEnv();
    const kot = async () => {
      const id = await placed(env, 2);
      const lineIds = (order(env, id).items as Array<{ id: string }>).map(
        (i) => i.id,
      );
      await env.send([env.cmd('order.kot', { orderId: id, lineIds })]);
      return id;
    };
    const cancel = (id: string, approval?: ReturnType<typeof approvalBy>) =>
      env.cmd(
        'order.status',
        { orderId: id, status: 'cancelled', reason: 'walked out' },
        approval ? { approval } : {},
      );
    const a = await kot();
    expect((await env.send([cancel(a)])).results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });
    expect(
      (await env.send([cancel(a, approvalBy('u-staff2'))])).results[0],
    ).toMatchObject({
      outcome: 'rejected',
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    });
    const ok = await env.send([cancel(a, approvalBy('u-mgr'))]);
    expect(ok.results[0].outcome).toBe('applied');
    const row = order(env, a);
    expect(row.status).toBe('cancelled');
    expect(
      row.auditTrail.find(
        (e: { action: string }) => e.action === 'order.status_cancelled',
      ),
    ).toMatchObject({
      details: { approvedBy: 'u-mgr', approval: 'offline_device_pin' },
    });
  });

  it('self-approval is refused, and an approval that wasn’t needed isn’t credited', async () => {
    const env = createSyncEnv();
    // A STAFF member naming themselves: refused, flagged.
    const a = await placed(env, 25);
    const self = await env.send([discount(env, a, 30, approvalBy('u-staff'))]);
    expect(self.results[0].flags).toEqual(
      expect.arrayContaining([
        'offline_approval_refused',
        'discount_over_offline_cap',
      ]),
    );
    // A manager's own 30 % (within their caps) with an approval attached:
    // applied, the approver not credited.
    const b = await placed(env, 25);
    const own = env.cmd(
      'order.discount',
      { orderId: b, type: 'percentage', value: 30 },
      { actor: 'u-mgr', approval: approvalBy('u-mgr') },
    );
    await env.send([own]);
    const c = await placed(env, 25);
    const unneeded = env.cmd(
      'order.discount',
      { orderId: c, type: 'percentage', value: 15 },
      { approval: approvalBy('u-mgr') },
    );
    expect((await env.send([unneeded])).results[0].outcome).toBe('applied');
    expect(order(env, c).discountsApplied.at(-1).approvedBy).toBeUndefined();
  });

  it('an approval stamped far from the capture time flags clock_suspect', async () => {
    const env = createSyncEnv();
    const a = await placed(env, 25);
    const res = await env.send([
      discount(
        env,
        a,
        30,
        approvalBy('u-mgr', new Date(Date.now() - 3 * 3_600_000)),
      ),
    ]);
    expect(res.results[0].flags).toContain('clock_suspect');
    expect(order(env, a).discountsApplied.at(-1).approvedBy).toBe('u-mgr');
  });

  it('a STAFF payment over the device’s offline cap: an approval covers it; without one (or a refused one) it is flagged', async () => {
    const env = createSyncEnv();
    // ₹56 000 + 5 % = ₹58 800, over the ₹50 000 per-period cap.
    const a = await placed(env, 700);
    const total = order(env, a).pricing.total as number;
    expect(total).toBe(58_800);
    const approved = env.cmd(
      'payment.record',
      {
        orderId: a,
        amount: total,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { approval: approvalBy('u-mgr') },
    );
    const ok = await env.send([approved]);
    expect(ok.results[0]).toMatchObject({
      outcome: 'applied',
      server: { paymentStatus: 'paid' },
    });
    expect(syncAudit(env).at(-1)?.details).toMatchObject({
      approval: 'offline_device_pin',
      approvedBy: 'u-mgr',
      notes: { cashOverCap: { approvedBy: 'u-mgr' } },
    });

    const b = await placed(env, 10);
    const unapproved = env.cmd('payment.record', {
      orderId: b,
      amount: order(env, b).pricing.total,
      method: 'cash',
      offline: { paymentId: testUuid() },
    });
    const flagged = await env.send([unapproved]);
    expect(flagged.results[0]).toMatchObject({
      outcome: 'applied_with_flags',
      flags: ['cash_over_offline_cap'],
    });

    const c = await placed(env, 10);
    const refused = env.cmd(
      'payment.record',
      {
        orderId: c,
        amount: order(env, c).pricing.total,
        method: 'cash',
        offline: { paymentId: testUuid() },
      },
      { approval: approvalBy('u-staff2') },
    );
    const r = await env.send([refused]);
    expect(r.results[0].flags).toEqual(
      expect.arrayContaining([
        'cash_over_offline_cap',
        'offline_approval_refused',
      ]),
    );
    expect(order(env, c).paymentStatus).toBe('paid');
  });

  it('approved discounts accumulate per device per offline period (≤ ₹10 000): the one that crosses it is flagged', async () => {
    const env = createSyncEnv();
    // 30 % of ₹4 000 = ₹1 200 each: eight fit (₹9 600), the ninth makes ₹10 800.
    const outcomes: string[] = [];
    for (let i = 0; i < 9; i++) {
      const id = await placed(env, 50);
      const res = await env.send([discount(env, id, 30, approvalBy('u-mgr'))]);
      outcomes.push(res.results[0].outcome);
    }
    expect(outcomes.slice(0, 8).every((o) => o === 'applied')).toBe(true);
    expect(outcomes[8]).toBe('applied_with_flags');
    const used = env.side.syncCommands
      .filter((c) => c.capBucket === 'discount_above_staff')
      .reduce((s, c) => s + Number(c.capAmount), 0);
    expect(used).toBe(10_800);
    expect(alerts(env)).toHaveLength(1);
  });

  it('a replay of an approved discount is answered from the stored result, never applied or alerted twice', async () => {
    const env = createSyncEnv();
    const id = await placed(env, 25);
    const command = discount(env, id, 60, approvalBy('u-mgr'));
    await env.send([command]);
    const again = await env.send([command]);
    expect(again.results[0].outcome).toBe('replayed');
    expect(order(env, id).discountsApplied).toHaveLength(1);
    expect(alerts(env)).toHaveLength(1);
  });
});

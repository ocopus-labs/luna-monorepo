/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- jest mocks and fake-db rows are untyped */
// CH-8 characterisation: the branches of cancelItem (a line void, online and
// replayed offline, and the last-line void that cancels the order and lets
// the table pack release its table) that no other spec reached (found by
// recording which branches the whole API suite executes). They pin today's
// behaviour before the split into `order/items/` and must pass unchanged
// after it. Behaviour is asserted as it is, not as it should be. Fixtures:
// order-items-fixtures.
jest.mock('src/lib/billing/order-quota', () => ({
  ...jest.requireActual('src/lib/billing/order-quota'),
  consumeOrderQuota: jest.fn().mockResolvedValue({ used: 1, limit: -1 }),
}));
jest.mock('./order.gateway', () => ({ OrderGateway: class OrderGateway {} }));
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
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/lib/common', () => ({
  // The real exports first (decorators the barrels' controllers use), then the stubs.
  ...jest.requireActual('src/lib/common'),
  ...jest.requireActual('src/lib/common/utils/idempotency.util'),
  generateOrderNumber: () => `ORD-${Math.random().toString(36).slice(2, 7)}`,
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
  assertBusinessPubliclyUsable: () => undefined,
}));
jest.mock('src/lib/events', () => ({
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: jest.requireActual('src/lib/events/order.events')
    .OrderStatusChangedEvent,
  emitTableUpdated: jest.fn(),
}));

import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { emitTableUpdated } from 'src/lib/events';
import {
  MANAGER,
  STAFF,
  activeOrder,
  codeOf,
  lastTrail,
  line,
  oneLineOrder,
  paidCash,
  quietLogs,
  rejectionOf,
  setup,
  snapshot,
  voidCtx,
  voidDto,
  type Actor,
  type Harness,
  type OfflineCtx,
  type Row,
} from '../../../test/helpers/order-items-fixtures';

quietLogs();

/** Void `itemId` on o-1 as `actor`, replayed offline when `ctx` is given. */
const voidLine = (
  t: Harness,
  itemId: string,
  actor: Actor = STAFF,
  ctx?: OfflineCtx,
) =>
  t.service.cancelItem(
    'r-1',
    'o-1',
    actor.userId,
    itemId,
    voidDto(),
    actor,
    ctx as never,
  );

const withCancelled = {
  items: [line('i-x', { status: 'cancelled' }), line('i-new')],
};
const BOSS = { userId: 'u-boss', caps: { approveOffline: true } };

interface GuardRow {
  label: string;
  order: Row;
  itemId: string;
  actor: Actor;
  ctx?: Row;
  error:
    | typeof BadRequestException
    | typeof NotFoundException
    | typeof ForbiddenException;
  message?: string;
  code?: string;
}

describe('cancelItem: refusals (nothing changed)', () => {
  it.each<GuardRow>([
    {
      label:
        "an order not active/preparing/ready: 400 Cannot cancel items on an order with status 'serving'",
      order: { status: 'serving' },
      itemId: 'i-new',
      actor: MANAGER,
      error: BadRequestException,
      message: "Cannot cancel items on an order with status 'serving'",
    },
    {
      label: 'an unknown item: 404 Item not found in order',
      order: {},
      itemId: 'nope',
      actor: MANAGER,
      error: NotFoundException,
      message: 'Item not found in order',
    },
    {
      label:
        'online void of an already-cancelled line: 400 Item is already cancelled',
      order: withCancelled,
      itemId: 'i-x',
      actor: MANAGER,
      error: BadRequestException,
      message: 'Item is already cancelled',
    },
    {
      label:
        'offline: a line sent to the kitchen, neither voidAfterKot nor approveOffline: 403 OFFLINE_ACTION_NOT_ALLOWED',
      order: {},
      itemId: 'i-sent',
      actor: STAFF,
      ctx: {
        grantStaff: { caps: { voidAfterKot: false } },
        approver: { userId: 'u-x', caps: { approveOffline: false } },
      },
      error: ForbiddenException,
      code: 'OFFLINE_ACTION_NOT_ALLOWED',
    },
  ])('$label', async (row) => {
    const t = setup([activeOrder(row.order)]);
    const ctx = row.ctx && voidCtx(row.ctx);
    const before = snapshot(t.order());
    const err = await rejectionOf(voidLine(t, row.itemId, row.actor, ctx));
    expect(err).toBeInstanceOf(row.error);
    if (row.message) expect(err.message).toBe(row.message);
    if (row.code) expect(codeOf(err)).toBe(row.code);
    expect(snapshot(t.order())).toEqual(before);
    if (ctx) expect(ctx.commit).not.toHaveBeenCalled();
  });
});

describe('cancelItem: approvals', () => {
  it.each([
    {
      label:
        'offline with a valid approver: voidApprovedBy noted, audit approval offline_device_pin',
      ctx: { approver: BOSS },
      approval: 'offline_device_pin',
      notes: { voidApprovedBy: 'u-boss' },
    },
  ])('$label', async (row) => {
    const t = setup();
    const require = jest.spyOn(t.service as any, 'requireOrderActionApproval');
    const ctx = voidCtx(row.ctx);
    const res = await voidLine(t, 'i-sent', STAFF, ctx);
    expect(require).not.toHaveBeenCalled();
    expect(t.item('i-sent').status).toBe('cancelled');
    expect(lastTrail(t)).toMatchObject({
      action: 'order.item_cancelled',
      performedBy: 'u-staff',
      details: expect.objectContaining({
        itemId: 'i-sent',
        approvedBy: 'u-boss',
        approval: row.approval,
      }),
    });
    expect(ctx.notes).toEqual(row.notes);
    expect(res).not.toHaveProperty('refundDue');
    expect(t.gateway.emitItemStatusChanged).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ itemId: 'i-sent', status: 'cancelled' }),
    );
  });

  it('CH-FX2: captured ONLINE, sent through sync, with an approver: not taken as the approval; a STAFF void of a sent line is refused', async () => {
    const t = setup();
    const require = jest.spyOn(t.service as any, 'requireOrderActionApproval');
    const ctx = voidCtx({ grantId: 'online', online: true, approver: BOSS });
    const before = snapshot(t.order());
    const err: any = await voidLine(t, 'i-sent', STAFF, ctx).catch((e) => e);
    // The online rule with no token (sync carries none): 403.
    expect(require).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'void',
        sentToKitchen: true,
        token: undefined,
      }),
    );
    expect(codeOf(err)).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(snapshot(t.order())).toEqual(before);
    expect(ctx.commit).not.toHaveBeenCalled();
  });

  it('CH-FX2: captured ONLINE with an approver, by a manager: passes on their own role, no approval recorded', async () => {
    const t = setup();
    const ctx = voidCtx({ grantId: 'online', online: true, approver: BOSS });
    await voidLine(t, 'i-sent', MANAGER, ctx);
    expect(t.item('i-sent').status).toBe('cancelled');
    const details = lastTrail(t).details;
    expect(details).not.toHaveProperty('approvedBy');
    expect(details).not.toHaveProperty('approval');
    expect(ctx.notes).toEqual({});
  });

  it('offline with a stale approval: the void stands, voidAfterKotApprovalRefused noted', async () => {
    const t = setup();
    const ctx = voidCtx({
      approval: { approverUserId: 'u-old', approvalId: 'a-1' },
      approvalStale: true,
    });
    await voidLine(t, 'i-sent', STAFF, ctx);
    expect(t.item('i-sent').status).toBe('cancelled');
    expect(ctx.notes.voidAfterKotApprovalRefused).toBe(true);
    expect(ctx.notes).not.toHaveProperty('voidApprovedBy');
    expect(lastTrail(t).details).not.toHaveProperty('approvedBy');
  });
});

describe('cancelItem: the bill and the order', () => {
  it('an already-cancelled line offline: noop, the order answered, no refundDue, no item socket event', async () => {
    const t = setup([activeOrder(withCancelled)]);
    const ctx = voidCtx();
    const res = await voidLine(t, 'i-x', STAFF, ctx);
    expect(ctx.noop).toBe(true);
    expect(res.message).toBe('Item cancelled');
    expect((res.order as Row).id).toBe('o-1');
    expect(res).not.toHaveProperty('refundDue');
    expect(t.gateway.emitItemStatusChanged).not.toHaveBeenCalled();
    expect(t.order().auditTrail).toEqual([]);
    expect(ctx.commit).toHaveBeenCalled();
  });

  it('a void on a paid order (MANAGER) that leaves money above the total: refundDue', async () => {
    const t = setup([activeOrder({ paymentStatus: 'paid', balanceDue: 0 })], {
      payments: [paidCash(400)],
    });
    const res = await voidLine(t, 'i-new', MANAGER);
    expect(res).toMatchObject({ message: 'Item cancelled', refundDue: 200 });
    expect(t.order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.item_cancelled',
        details: expect.objectContaining({ afterPayment: true }),
      }),
    );
  });

  it('last-line void on a takeaway order (no table): the order is cancelled, no table freed', async () => {
    const t = setup([oneLineOrder()]);
    const res = await voidLine(t, 'i-new');
    expect(t.order().status).toBe('cancelled');
    expect(t.order().timestamps.cancelledAt).toEqual(expect.any(String));
    expect(t.order().pricing.total).toBe(0);
    expect(lastTrail(t)).toMatchObject({
      action: 'order.status_cancelled',
      details: { reason: 'all items cancelled', previousStatus: 'active' },
    });
    expect(t.statusEvents()).toEqual([['active', 'cancelled']]);
    expect(emitTableUpdated).not.toHaveBeenCalled();
    expect(res.message).toBe('Item cancelled');
    expect(res).not.toHaveProperty('refundDue');
  });

  it('last-line void where the table pack releases the table: onSettle gets lines_cancelled, its after-commit effect runs after the write', async () => {
    const t = setup([oneLineOrder({ orderType: 'dine_in', tableId: 't-1' })]);
    const ran: string[] = [];
    const onSettle = jest.fn((_tx: unknown, settle: Row) => {
      settle.table = { released: true, status: 'available' };
      settle.afterCommit(() => ran.push(t.order().status));
      return Promise.resolve();
    });
    (t.service as any).lifecycle = { onSettle };
    await t.service.cancelItem(
      'r-1',
      'o-1',
      'u-staff',
      'i-new',
      { reason: 'wrong_item' } as never,
      STAFF,
    );
    expect(onSettle).toHaveBeenCalledTimes(1);
    expect(onSettle.mock.calls[0][1]).toMatchObject({
      businessId: 'r-1',
      order: { id: 'o-1', tableId: 't-1' },
      status: 'cancelled',
      trigger: 'lines_cancelled',
      recalledBefore: false,
    });
    // The floor event ran after commit, on the cancelled order.
    expect(ran).toEqual(['cancelled']);
  });
});

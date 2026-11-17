/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment -- jest mocks and fake-db rows are untyped */
// CQ-27 (CE-9): the KDS "All ready" action is the existing bulk-status route
// with every cooking line of the ticket, moved to `ready`. No new semantics:
// the same per-line transition a single tap makes, the order's status
// derived as for any item move (ready, never closed: kitchen done is the
// separate Complete, `serving`, #234), and the offline replay
// (`kds.itemStatus` with several lines) lands on the same state.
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

import { kdsBulkLineIds } from '@ocopus/domain';
import {
  activeOrder,
  line,
  offlineCtx,
  pricingOf,
  quietLogs,
  setup,
  type OfflineCtx,
} from '../../../test/helpers/order-items-fixtures';

quietLogs();

/** A dine-in ticket the kitchen started: two lines cooking, one done, one cancelled. */
const cooking = () =>
  activeOrder({
    orderType: 'dine_in',
    status: 'preparing',
    pricing: pricingOf(800),
    balanceDue: 800,
    items: [
      line('i-1', { status: 'preparing' }),
      line('i-2', { status: 'preparing' }),
      line('i-3', { status: 'ready' }),
      line('i-x', { status: 'cancelled' }),
    ],
  });

async function allReady(ctx?: OfflineCtx) {
  const t = setup([cooking()]);
  const close = jest
    .spyOn(t.service, 'closeWhenSettled')
    .mockResolvedValue(undefined);
  const ids = kdsBulkLineIds(t.order().items, 'ready');
  const res = await t.service.bulkUpdateItemStatuses(
    'r-1',
    'o-1',
    'u-staff',
    ids,
    'ready' as never,
    ctx as never,
  );
  return { t, ids, res, close };
}

describe('KDS All ready (bulk ready)', () => {
  it('moves every cooking line to ready, leaves done and cancelled lines alone', async () => {
    const { t, ids, res } = await allReady();
    expect(ids).toEqual(['i-1', 'i-2']);
    expect(res.message).toBe('2 item(s) status updated');
    expect(t.order().items.map((i: { status: string }) => i.status)).toEqual([
      'ready',
      'ready',
      'ready',
      'cancelled',
    ]);
    const moves = t
      .order()
      .auditTrail.filter(
        (e: { action: string }) => e.action === 'order.item_status_updated',
      );
    expect(moves.map((e: { details: unknown }) => e.details)).toEqual([
      { itemId: 'i-1', oldStatus: 'preparing', newStatus: 'ready' },
      { itemId: 'i-2', oldStatus: 'preparing', newStatus: 'ready' },
    ]);
  });

  it('the order follows to ready, and is not closed or served (#234)', async () => {
    const { t, close } = await allReady();
    expect(t.order().status).toBe('ready');
    expect(t.statusEvents()).toEqual([['preparing', 'ready']]);
    // CQ-23: every line ready asks the settle-close, which leaves an unpaid
    // order open (`closesOnSettle`: paid AND kitchen done).
    expect(close).toHaveBeenCalledWith({
      businessId: 'r-1',
      orderId: 'o-1',
      cause: 'settlement',
    });
    expect(t.order().paymentStatus).toBe('pending');
    expect(t.gateway.emitItemStatusChanged).toHaveBeenCalledWith(
      'r-1',
      expect.objectContaining({ itemId: 'i-1,i-2', status: 'ready' }),
    );
  });

  it('offline (kds.itemStatus replayed through sync): the same end state as online', async () => {
    const online = await allReady();
    const ctx = offlineCtx({ kind: 'kds.itemStatus' });
    const offline = await allReady(ctx);
    expect(ctx.noop).toBe(false);
    expect(ctx.commit).toHaveBeenCalled();
    expect(offline.t.order().status).toBe(online.t.order().status);
    expect(offline.t.order().items).toEqual(online.t.order().items);
    expect(offline.close).not.toHaveBeenCalled();
  });

  it('a replay after the lines moved on is a no-op, never a regression', async () => {
    const t = setup([
      activeOrder({
        status: 'preparing',
        items: [
          line('i-1', { status: 'served' }),
          line('i-2', { status: 'ready' }),
          line('i-3', { status: 'preparing' }),
        ],
      }),
    ]);
    const ctx = offlineCtx({ kind: 'kds.itemStatus' });
    await t.service.bulkUpdateItemStatuses(
      'r-1',
      'o-1',
      'u-staff',
      ['i-1', 'i-2'],
      'ready' as never,
      ctx as never,
    );
    expect(ctx.noop).toBe(true);
    expect(t.item('i-1').status).toBe('served');
    expect(t.item('i-2').status).toBe('ready');
  });
});

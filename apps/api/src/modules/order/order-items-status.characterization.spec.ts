/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unnecessary-type-assertion -- jest mocks and fake-db rows are untyped */
// CH-8 characterisation: the branches of updateItemQuantity,
// updateItemStatus, bulkUpdateItemStatuses and removeItemFromOrder that no
// other spec reached (found by recording which branches the whole API suite
// executes). They pin today's behaviour before the split into `order/items/`
// and must pass unchanged after it. Behaviour is asserted as it is, not as it
// should be. Fixtures: order-items-fixtures.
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

import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  MANAGER,
  STAFF,
  activeOrder,
  lastTrail,
  line,
  offlineCtx,
  paidCash,
  pricingOf,
  quietLogs,
  rejectionOf,
  setup,
  snapshot,
  type Harness,
  type OfflineCtx,
  type Row,
} from '../../../test/helpers/order-items-fixtures';

quietLogs();

type Route = 'quantity' | 'status' | 'bulk' | 'remove';

/** The item route under test, on o-1 (quantity → 3, status / bulk → ready). */
function callRoute(t: Harness, route: Route, target: string | string[]) {
  const s = t.service;
  switch (route) {
    case 'quantity':
      return s.updateItemQuantity(
        'r-1',
        'o-1',
        'u-staff',
        { itemId: target, quantity: 3 } as never,
        STAFF,
      );
    case 'status':
      return s.updateItemStatus(
        'r-1',
        'o-1',
        'u-staff',
        target as string,
        'ready' as never,
      );
    case 'bulk':
      return s.bulkUpdateItemStatuses(
        'r-1',
        'o-1',
        'u-staff',
        target as string[],
        'ready' as never,
      );
    case 'remove':
      return s.removeItemFromOrder(
        'r-1',
        'o-1',
        'u-mgr',
        target as string,
        MANAGER,
      );
  }
}

/** Bump o-1's lines to `status`, offline when `ctx` is given. */
const bump = (t: Harness, ids: string[], status: string, ctx?: OfflineCtx) =>
  t.service.bulkUpdateItemStatuses(
    'r-1',
    'o-1',
    'u-staff',
    ids,
    status as never,
    ctx as never,
  );

const withCancelled = {
  items: [line('i-x', { status: 'cancelled' }), line('i-new')],
};
const NON_ACTIVE = 'Cannot modify a non-active order';
const NOT_FOUND = 'Item not found in order';

interface GuardRow {
  label: string;
  route: Route;
  order: Row;
  target: string | string[];
  error: typeof BadRequestException | typeof NotFoundException;
  message: string;
  locks?: number;
}

describe('item routes: refusals (nothing changed)', () => {
  it.each<GuardRow>([
    {
      label:
        'updateItemQuantity: a non-active order: 400 Cannot modify a non-active order',
      route: 'quantity',
      order: { status: 'preparing' },
      target: 'i-new',
      error: BadRequestException,
      message: NON_ACTIVE,
    },
    {
      label: 'updateItemQuantity: an unknown item: 404 Item not found in order',
      route: 'quantity',
      order: {},
      target: 'nope',
      error: NotFoundException,
      message: NOT_FOUND,
    },
    {
      label:
        'updateItemQuantity: a cancelled item: 400 Cannot change a cancelled item',
      route: 'quantity',
      order: withCancelled,
      target: 'i-x',
      error: BadRequestException,
      message: 'Cannot change a cancelled item',
    },
    {
      label:
        "updateItemStatus: an order not active/preparing/ready: 400 Cannot modify items on an order with status 'serving'",
      route: 'status',
      order: { status: 'serving' },
      target: 'i-new',
      error: BadRequestException,
      message: "Cannot modify items on an order with status 'serving'",
    },
    {
      label: 'updateItemStatus: an unknown item: 404 Item not found in order',
      route: 'status',
      order: {},
      target: 'nope',
      error: NotFoundException,
      message: NOT_FOUND,
    },
    {
      label:
        "updateItemStatus: an unknown current line status (legacy 'weird') is a refused move",
      route: 'status',
      order: { items: [line('i-w', { status: 'weird' }), line('i-new')] },
      target: 'i-w',
      error: BadRequestException,
      message: "Cannot move an item from 'weird' to 'ready'",
    },
    {
      label:
        'bulkUpdateItemStatuses: empty itemIds: 400 itemIds must be a non-empty array',
      route: 'bulk',
      order: {},
      target: [],
      error: BadRequestException,
      message: 'itemIds must be a non-empty array',
      locks: 0,
    },
    {
      label:
        "bulkUpdateItemStatuses: an ONLINE bump on a completed order: 400 Cannot modify items on an order with status 'completed'",
      route: 'bulk',
      order: { status: 'completed' },
      target: ['i-new'],
      error: BadRequestException,
      message: "Cannot modify items on an order with status 'completed'",
    },
    {
      label:
        "bulkUpdateItemStatuses: every matching line refused (served / cancelled): 400 None of these items can be moved to 'ready'",
      route: 'bulk',
      order: {
        items: [
          line('i-s', { status: 'served' }),
          line('i-c', { status: 'cancelled' }),
          line('i-new'),
        ],
      },
      target: ['i-s', 'i-c'],
      error: BadRequestException,
      message: "None of these items can be moved to 'ready'",
    },
    {
      label:
        'removeItemFromOrder: a non-active order: 400 Cannot modify a non-active order',
      route: 'remove',
      order: { status: 'ready' },
      target: 'i-new',
      error: BadRequestException,
      message: NON_ACTIVE,
    },
    {
      label:
        'removeItemFromOrder: an unknown item: 404 Item not found in order',
      route: 'remove',
      order: {},
      target: 'nope',
      error: NotFoundException,
      message: NOT_FOUND,
    },
    {
      label:
        'removeItemFromOrder: removing the last live line: 400 Cannot remove the last item. Cancel the order instead.',
      route: 'remove',
      order: withCancelled,
      target: 'i-new',
      error: BadRequestException,
      message: 'Cannot remove the last item. Cancel the order instead.',
    },
  ])('$label', async (row) => {
    const t = setup([activeOrder(row.order)]);
    const before = snapshot(t.order());
    const err = await rejectionOf(callRoute(t, row.route, row.target));
    expect(err).toBeInstanceOf(row.error);
    expect(err.message).toBe(row.message);
    expect(snapshot(t.order())).toEqual(before);
    if (row.locks !== undefined) expect(t.db.locks).toBe(row.locks);
  });
});

describe('updateItemQuantity', () => {
  it('on a paid order (MANAGER): audit afterPayment, and fewer leaves refundDue', async () => {
    const t = setup(
      [
        activeOrder({
          paymentStatus: 'paid',
          balanceDue: 0,
          items: [line('i-1')],
          pricing: pricingOf(200),
        }),
      ],
      { payments: [paidCash(200)] },
    );
    const res = await t.service.updateItemQuantity(
      'r-1',
      'o-1',
      'u-mgr',
      { itemId: 'i-1', quantity: 1 } as never,
      MANAGER,
    );
    expect(res).toMatchObject({
      message: 'Item quantity updated',
      refundDue: 100,
    });
    expect(t.item('i-1')).toMatchObject({ quantity: 1, totalPrice: 100 });
    expect(t.order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.item_quantity_updated',
        performedBy: 'u-mgr',
        details: {
          itemId: 'i-1',
          oldQuantity: 2,
          newQuantity: 1,
          afterPayment: true,
        },
      }),
    );
    expect(t.db.auditLogs).toContainEqual(
      expect.objectContaining({
        action: 'order.refund_required',
        details: expect.objectContaining({ refundDue: 100 }),
      }),
    );
  });
});

describe('updateItemStatus', () => {
  it('the same status re-sent: no write, the order returned, no derived status', async () => {
    const t = setup();
    const updateMany = jest.spyOn(t.db.client.order, 'updateMany');
    const res = await t.service.updateItemStatus(
      'r-1',
      'o-1',
      'u-staff',
      'i-new',
      'pending' as never,
    );
    expect(updateMany).not.toHaveBeenCalled();
    expect(res.message).toBe('Item status updated');
    expect((res.order as Row).id).toBe('o-1');
    expect(t.order().auditTrail).toEqual([]);
    expect(t.statusEvents()).toEqual([]);
    expect(t.gateway.emitOrderUpdated).not.toHaveBeenCalled();
    // The item socket event still goes out for the re-send.
    expect(t.gateway.emitItemStatusChanged).toHaveBeenCalledWith('r-1', {
      orderId: 'o-1',
      itemId: 'i-new',
      status: 'pending',
      order: res.order,
    });
  });

  it('a kitchen move on an order with timestamps: null derives preparing and stamps preparingAt on a fresh object', async () => {
    const t = setup([activeOrder({ timestamps: null })]);
    await t.service.updateItemStatus(
      'r-1',
      'o-1',
      'u-staff',
      'i-new',
      'preparing' as never,
    );
    expect(t.order().status).toBe('preparing');
    expect(t.order().timestamps).toEqual({ preparingAt: expect.any(String) });
    expect(lastTrail(t)).toMatchObject({
      action: 'order.auto_status_preparing',
      performedBy: 'system',
      details: { trigger: 'item_status_change', previousStatus: 'active' },
    });
    expect(t.statusEvents()).toEqual([['active', 'preparing']]);
  });
});

describe('bulkUpdateItemStatuses', () => {
  const readyOrder = () =>
    activeOrder({
      status: 'ready',
      items: [line('i-1', { status: 'ready' })],
      pricing: pricingOf(200),
    });

  it.each([
    {
      label:
        'a bump that serves the last live line online: derived serving, closeWhenSettled called',
      offline: false,
    },
    {
      label:
        'the same bump offline: derived serving, closeWhenSettled NOT called, the command committed',
      offline: true,
    },
  ])('$label', async ({ offline }) => {
    const t = setup([readyOrder()]);
    const close = jest
      .spyOn(t.service, 'closeWhenSettled')
      .mockResolvedValue(undefined);
    const ctx = offline ? offlineCtx({ kind: 'order.itemStatus' }) : undefined;
    const res = await bump(t, ['i-1'], 'served', ctx);
    expect(res.message).toBe('1 item(s) status updated');
    expect(t.order().status).toBe('serving');
    expect(t.order().timestamps.servingAt).toEqual(expect.any(String));
    expect(lastTrail(t)).toMatchObject({
      action: 'order.auto_status_serving',
      details: { trigger: 'item_status_change', previousStatus: 'ready' },
    });
    expect(t.statusEvents()).toEqual([['ready', 'serving']]);
    if (ctx) {
      expect(close).not.toHaveBeenCalled();
      expect(ctx.noop).toBe(false);
      expect(ctx.commit).toHaveBeenCalled();
    } else {
      expect(close).toHaveBeenCalledWith({
        businessId: 'r-1',
        orderId: 'o-1',
        cause: 'settlement',
      });
    }
  });

  it.each([
    {
      label:
        'an offline bump on an order the server completed: noop, the order answered, no write, no item socket event',
      order: { status: 'completed' },
      ids: ['i-new'],
      skipped: undefined,
      kept: ['i-new', 'pending'],
    },
    {
      label:
        'an offline bump: one line already there, one ready-to-serve line refused: noop, skippedItemIds kept, no write',
      order: {
        items: [
          line('i-ready', { status: 'ready' }),
          line('i-rts', { status: 'pending', readyToServe: true }),
        ],
      },
      ids: ['i-ready', 'i-rts'],
      skipped: ['i-rts'],
      kept: ['i-ready', 'ready'],
    },
  ])('$label', async (row) => {
    const t = setup([activeOrder(row.order)]);
    const updateMany = jest.spyOn(t.db.client.order, 'updateMany');
    const ctx = offlineCtx({ kind: 'order.itemStatus' });
    const res = await bump(t, row.ids, 'ready', ctx);
    expect(ctx.noop).toBe(true);
    expect(ctx.commit).toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
    expect(res).toEqual({
      message: '0 item(s) status updated',
      order: expect.objectContaining({ id: 'o-1' }),
      ...(row.skipped && { skippedItemIds: row.skipped }),
    });
    expect(t.gateway.emitItemStatusChanged).not.toHaveBeenCalled();
    expect(t.item(row.kept[0]).status).toBe(row.kept[1]);
  });
});

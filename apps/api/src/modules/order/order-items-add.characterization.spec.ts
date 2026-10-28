/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- jest mocks and fake-db rows are untyped */
// CH-8 characterisation: the branches of addItemsToOrder (and the
// statusAfterAddingItems helper) that no other spec reached (found by
// recording which branches the whole API suite executes). They pin today's
// behaviour before the split into `order/items/` and must pass unchanged
// after it. Behaviour is asserted as it is, not as it should be; anything
// that looks off carries a `CH-8 note:`. Fixtures: order-items-fixtures.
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
import { requestFingerprint } from 'src/lib/common';
import { OrderService } from './order.service';
import {
  MANAGER,
  MENU,
  STAFF,
  activeOrder,
  codeOf,
  cola,
  dish,
  lastTrail,
  line,
  offlineCtx,
  paidCash,
  pricingOf,
  quietLogs,
  rejectionOf,
  resolvedTax,
  setup,
  snapshot,
  type Actor,
  type Harness,
  type OfflineCtx,
  type Row,
} from '../../../test/helpers/order-items-fixtures';

quietLogs();

/**
 * addItemsToOrder on o-1. `actor: null` = no actor (the system path); the
 * staff id is the actor's user, else u-staff.
 */
function add(
  t: Harness,
  opts: { dto?: Row; actor?: Actor | null; ctx?: OfflineCtx } = {},
) {
  const actor = opts.actor === null ? undefined : (opts.actor ?? STAFF);
  return t.service.addItemsToOrder(
    'r-1',
    'o-1',
    actor?.userId ?? 'u-staff',
    (opts.dto ?? { items: [dish()] }) as never,
    actor,
    opts.ctx as never,
  );
}

/** The device's price book is today's menu here. */
function priceSyncFromToday(t: Harness) {
  const priceLines = (t.service as any).priceLines.bind(t.service);
  jest.spyOn(t.service as any, 'priceLinesSync').mockImplementation(priceLines);
}

/** The menu prices the round as these lines. */
function pricedAs(t: Harness, lines: Row[]) {
  jest.spyOn(t.service as any, 'priceLines').mockResolvedValue({
    menu: MENU,
    lines,
  });
}

function spyTax(t: Harness, mode: 'flat' | 'regime' = 'flat') {
  return jest
    .spyOn(t.service as any, 'resolveTax')
    .mockResolvedValue(resolvedTax(mode));
}

/** An order of 400 at a blended 5 %, under its own tax context. */
const taxed = (taxContext: Row) =>
  activeOrder({ pricing: { ...pricingOf(400), taxRate: 5, taxContext } });

/** A Dish line priced at 500 against an MRP of 100. */
const overMrp = (quantity: number) => ({
  menuItem: { ...MENU.items[0], mrp: 100 },
  name: 'Dish',
  quantity,
  basePrice: 500,
  modifierUnitPrice: 0,
  totalPrice: 500,
});

describe('addItemsToOrder: offline rounds', () => {
  it('offline capture where the till stock check overrides a line: oversold flag, stockOverride line, soldOverStock in the trail', async () => {
    const t = setup();
    priceSyncFromToday(t);
    t.inventory.checkLines.mockResolvedValue({ overridden: [0] });
    const ctx = offlineCtx();
    const res = await add(t, { ctx });
    expect(ctx.flags.has('oversold')).toBe(true);
    // A lenient replay submits every line as overridden.
    expect(t.inventory.checkLines.mock.calls[0][2]).toEqual([
      expect.objectContaining({ lineIndex: 0, stockOverride: true }),
    ]);
    expect(t.order().items[2]).toMatchObject({
      menuItemId: 'm-1',
      name: 'Dish',
      stockOverride: true,
      status: 'pending',
    });
    expect(lastTrail(t)).toMatchObject({
      action: 'order.items_added',
      performedBy: 'u-staff',
      details: {
        itemsAdded: 1,
        newItemNames: ['Dish'],
        soldOverStock: ['Dish'],
      },
    });
    expect(ctx.commit).toHaveBeenCalledWith(expect.anything(), {
      orderId: 'o-1',
    });
    expect(res.message).toBe('Items added to order');
    expect(res).not.toHaveProperty('refundDue');
  });

  it('offline line ids that are new become the new lines’ ids', async () => {
    const t = setup();
    priceSyncFromToday(t);
    const ctx = offlineCtx({ fields: { lineIds: ['dev-line-1'] } });
    await add(t, { ctx });
    expect(t.order().items[2].id).toBe('dev-line-1');
    expect(t.order().items[2]).not.toHaveProperty('stockOverride');
    expect(ctx.flags.has('oversold')).toBe(false);
  });
});

interface RefusalRow {
  label: string;
  order: Row;
  payments: Row[];
  ctx?: Row;
  status: number;
  code?: string;
  message?: string;
}

describe('addItemsToOrder: refusals (nothing written)', () => {
  it.each<RefusalRow>([
    {
      label:
        'OFF-03a offline line-id conflict: a device line id already on the order is OFFLINE_ID_CONFLICT',
      order: {},
      payments: [],
      ctx: { fields: { lineIds: ['i-sent'] } },
      status: 409,
      code: 'OFFLINE_ID_CONFLICT',
      message: 'This id is already in use. Create the action again.',
    },
    {
      label:
        'STAFF adding to a settled order: 403 PAID_ORDER_EDIT_REQUIRES_MANAGER',
      order: { paymentStatus: 'paid', balanceDue: 0 },
      payments: [paidCash(400)],
      status: 403,
      code: 'PAID_ORDER_EDIT_REQUIRES_MANAGER',
    },
    {
      label:
        'a completed order takes no items: 400 Cannot modify a non-active order',
      order: { status: 'completed' },
      payments: [],
      status: 400,
      message: 'Cannot modify a non-active order',
    },
  ])('$label', async (row) => {
    const t = setup([activeOrder(row.order)], { payments: row.payments });
    const ctx = row.ctx && offlineCtx(row.ctx);
    if (ctx) priceSyncFromToday(t);
    const before = snapshot(t.order());
    const err = await rejectionOf(add(t, { ctx }));
    expect(err.getStatus()).toBe(row.status);
    if (row.code) expect(codeOf(err)).toBe(row.code);
    if (row.message) expect(err.message).toBe(row.message);
    expect(snapshot(t.order())).toEqual(before);
    if (ctx) expect(ctx.commit).not.toHaveBeenCalled();
  });
});

describe('addItemsToOrder: lines and money', () => {
  it('a round line with modifiers keeps its modifiers on the new line', async () => {
    const t = setup();
    const modifiers = { addOns: [{ id: 'ao-1', name: 'Cheese', price: 20 }] };
    pricedAs(t, [
      {
        menuItem: MENU.items[0],
        name: 'Dish',
        quantity: 1,
        basePrice: 100,
        modifierUnitPrice: 20,
        totalPrice: 120,
        modifiers,
      },
    ]);
    await add(t);
    expect(t.order().items[2]).toMatchObject({
      menuItemId: 'm-1',
      totalPrice: 120,
      modifiers,
    });
    // The add-on is part of the till stock check.
    expect(t.inventory.checkLines.mock.calls[0][2][0]).toMatchObject({
      optionNames: { 'ao-1': 'Cheese' },
    });
    expect(t.order().pricing.total).toBe(520);
  });

  it('adding items to an order already paid above its new total (MANAGER): refundDue in the response', async () => {
    const t = setup([activeOrder({ paymentStatus: 'paid', balanceDue: 0 })], {
      payments: [paidCash(1000)],
    });
    const res = await add(t, { actor: MANAGER });
    expect(t.order().pricing.total).toBe(500);
    expect(res).toMatchObject({
      message: 'Items added to order',
      refundDue: 500,
    });
    expect(t.order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: 'order.items_added',
        details: expect.objectContaining({ afterPayment: true }),
      }),
    );
    expect(lastTrail(t)).toMatchObject({
      action: 'order.refund_required',
      details: { refundDue: 500, total: 500, netPaid: 1000 },
    });
  });
});

describe('addItemsToOrder: an order with its own tax context', () => {
  it.each([
    {
      label:
        'tax inputs at capture: the business settings are NOT read, the captured rate feeds resolveTax',
      captured: { taxRate: 7, serviceCharge: 0 },
      rate: 7,
      readsSettings: false,
    },
    {
      label: 'no capture: the business settings are read for the flat rate',
      captured: null,
      rate: 18,
      readsSettings: true,
    },
  ])('$label', async ({ captured, rate, readsSettings }) => {
    const t = setup([taxed({ mode: 'flat' })], { settings: { taxRate: 18 } });
    if (captured) {
      jest.spyOn(t.service as any, 'taxAtCapture').mockResolvedValue(captured);
    }
    const resolve = spyTax(t);
    const findUnique = jest.spyOn(t.db.client.business, 'findUnique');
    await add(t);
    if (readsSettings) {
      expect(findUnique).toHaveBeenCalledWith({
        where: { id: 'r-1' },
        select: { settings: true },
      });
    } else {
      expect(findUnique).not.toHaveBeenCalled();
    }
    expect(resolve).toHaveBeenCalledTimes(1);
    const [businessId, customerId, flatRate, , regime, atCapture] =
      resolve.mock.calls[0];
    expect([businessId, customerId, flatRate, regime]).toEqual([
      'r-1',
      null,
      rate,
      'regular',
    ]);
    expect(atCapture).toBe(captured);
  });

  it("orderTaxRegime 'ecom_9_5' passes 'ecom_9_5' to resolveTax", async () => {
    const t = setup([taxed({ mode: 'flat', orderTaxRegime: 'ecom_9_5' })]);
    const resolve = spyTax(t);
    await add(t);
    expect(resolve.mock.calls[0][4]).toBe('ecom_9_5');
  });

  it.each([
    {
      label:
        'the order’s mode equals the resolved mode: the line takes rateFor (rate and taxCode)',
      resolved: 'flat' as const,
      expected: { taxRate: 12, taxCode: '996331' },
      absent: 'taxInclusive',
    },
    {
      label:
        'the modes differ: the line takes the order’s blended pricing.taxRate, no taxCode',
      resolved: 'regime' as const,
      expected: { taxRate: 5 },
      absent: 'taxCode',
    },
  ])('$label', async ({ resolved, expected, absent }) => {
    const t = setup([taxed({ mode: 'flat' })]);
    spyTax(t, resolved);
    await add(t);
    expect(t.order().items[2]).toMatchObject(expected);
    expect(t.order().items[2]).not.toHaveProperty(absent);
  });

  it.each([
    {
      label:
        'MRP check: a priced line above its MRP under tax-inclusive prices is refused',
      quantity: 1,
      refused: true,
    },
    {
      // Without the arm the unit price would be 500 / 0 = Infinity, above MRP.
      label:
        'MRP check, zero-quantity arm: a 0-quantity priced line is checked at unit price 0 and passes',
      quantity: 0,
      refused: false,
    },
  ])('$label', async ({ quantity, refused }) => {
    const t = setup([taxed({ mode: 'flat', pricesIncludeTax: true })]);
    spyTax(t);
    pricedAs(t, [overMrp(quantity)]);
    const err = await rejectionOf(add(t));
    if (refused) {
      expect(err).toBeInstanceOf(BadRequestException);
      expect(err.getResponse()).toMatchObject({
        code: 'ORDER_ITEM_INVALID',
        details: { reason: 'price_above_mrp', mrp: 100, unitPrice: 500 },
      });
      expect(t.order().items).toHaveLength(2);
    } else {
      expect(err.message).toBe('Items added to order');
      expect(t.order().items[2]).toMatchObject({
        quantity: 0,
        totalPrice: 500,
      });
    }
  });
});

describe('addItemsToOrder: idempotent rounds', () => {
  const keyed = { items: [dish()], idempotencyKey: 'round-1' };

  it('idempotent replay where the round exists but the order row is gone (deleted): 404 Order not found, before any lock', async () => {
    const t = setup();
    await add(t, { dto: keyed, actor: null });
    expect(t.db.orderRounds).toHaveLength(1);
    t.order().deletedAt = new Date();
    const locks = t.db.locks;
    const err = await rejectionOf(add(t, { dto: keyed, actor: null }));
    expect(err).toBeInstanceOf(NotFoundException);
    expect(err.message).toBe('Order not found');
    expect(t.db.locks).toBe(locks);
  });

  it('idempotent replay of a live round: the order as it is, idempotentReplay, nothing added twice', async () => {
    const t = setup();
    await add(t, { dto: keyed, actor: null });
    const res = await add(t, { dto: keyed, actor: null });
    expect(res).toMatchObject({
      message: 'Items added to order',
      idempotentReplay: true,
    });
    expect(t.order().items).toHaveLength(3);
    expect(t.db.orderRounds[0]).toMatchObject({
      businessId: 'r-1',
      orderId: 'o-1',
      idempotencyKey: 'round-1',
      itemIds: [t.order().items[2].id],
      createdBy: 'u-staff',
    });
  });

  /** The round's key insert fails with `error`; the lookup answers `winner` after the first miss. */
  function loseRace(t: Harness, error: Error, winner: Row | null) {
    const findUnique = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValue(winner);
    t.db.client.orderRound.findUnique = findUnique;
    t.db.client.orderRound.create = jest.fn().mockRejectedValue(error);
    return findUnique;
  }
  const unique = () => Object.assign(new Error('Unique'), { code: 'P2002' });

  it('lost race: orderRound.create throws P2002 while a winning round now exists → answered as the replay', async () => {
    const t = setup();
    const fingerprint = requestFingerprint({
      orderId: 'o-1',
      items: keyed.items,
    });
    const findUnique = loseRace(t, unique(), {
      orderId: 'o-1',
      idempotencyHash: fingerprint,
    });
    const res = await add(t, { dto: keyed, actor: null });
    expect(res).toMatchObject({
      message: 'Items added to order',
      idempotentReplay: true,
    });
    expect(findUnique).toHaveBeenCalledTimes(2);
    // The losing copy rolled back: nothing of it is on the order.
    expect(t.order().items).toHaveLength(2);
    expect(t.order().auditTrail).toEqual([]);
    expect(t.gateway.emitOrderUpdated).not.toHaveBeenCalled();
  });

  it.each([
    {
      label:
        'lost race variant: a non-unique error from orderRound.create is rethrown (no replay lookup)',
      error: new Error('db down'),
      lookups: 1,
    },
    {
      label: 'a P2002 with no winning round found is rethrown',
      error: unique(),
      lookups: 2,
    },
  ])('$label', async ({ error, lookups }) => {
    const t = setup();
    const findUnique = loseRace(t, error, null);
    const err = await rejectionOf(add(t, { dto: keyed, actor: null }));
    expect(err).toBe(error);
    expect(findUnique).toHaveBeenCalledTimes(lookups);
    expect(t.order().items).toHaveLength(2);
  });
});

describe('addItemsToOrder: status after adding items (statusAfterAddingItems)', () => {
  const water = (id: string, extra: Row = {}) =>
    line(id, {
      menuItemId: 'm-water',
      name: 'Water',
      quantity: 1,
      basePrice: 20,
      totalPrice: 20,
      readyToServe: true,
      status: 'ready',
      ...extra,
    });
  const AT = '2026-10-20T09:00:00.000Z';

  it.each([
    {
      label:
        'a kitchen line on a ready order (ready-to-serve lines only) sends it back to active: trail, event, readyAt cleared',
      items: [water('i-w')],
      from: 'ready',
      timestamps: { readyAt: AT },
      round: dish(),
      to: 'active',
      after: {},
    },
    {
      label:
        'a kitchen line on a serving order with a started kitchen line goes to preparing, servingAt cleared',
      items: [
        water('i-w', { status: 'served' }),
        line('i-k', { status: 'served' }),
      ],
      from: 'serving',
      timestamps: { servingAt: AT },
      round: dish(),
      to: 'preparing',
      after: {},
    },
    {
      label:
        'a ready-to-serve-only add on a serving order with timestamps: null re-derives to ready (readyAt stamped)',
      items: [water('i-w', { status: 'served' })],
      from: 'serving',
      timestamps: null,
      round: cola(),
      to: 'ready',
      after: { readyAt: expect.any(String) },
    },
    {
      label:
        'a ready-to-serve-only add on a ready order: no status change, no event',
      items: [water('i-w')],
      from: 'ready',
      timestamps: {},
      round: cola(),
      to: null,
      after: {},
    },
  ])('$label', async (row) => {
    const t = setup([
      activeOrder({
        items: row.items,
        pricing: pricingOf(20),
        status: row.from,
        timestamps: row.timestamps,
      }),
    ]);
    await add(t, { dto: { items: [row.round] } });
    expect(t.order().status).toBe(row.to ?? row.from);
    expect(t.order().timestamps).toEqual(row.after);
    expect(t.statusEvents()).toEqual(row.to ? [[row.from, row.to]] : []);
    if (!row.to) return;
    expect(t.order().auditTrail).toContainEqual(
      expect.objectContaining({
        action: `order.auto_status_${row.to}`,
        performedBy: 'system',
        details: { trigger: 'items_added', previousStatus: row.from },
      }),
    );
  });

  it('a ready-to-serve round line is stamped ready and readyToServe', async () => {
    const t = setup([
      activeOrder({
        items: [water('i-w', { status: 'served' })],
        pricing: pricingOf(20),
        status: 'serving',
      }),
    ]);
    await add(t, { dto: { items: [cola()] } });
    expect(t.order().items[1]).toMatchObject({
      status: 'ready',
      readyToServe: true,
    });
  });

  // CH-8 note: through addItemsToOrder a ready-to-serve-only add can never
  // derive `serving` (the new line is `ready`, so not every line is
  // served); the `servingAt` arm is reached only through the helper itself
  // (merge also calls it). Pinned on the static, with `timestamps: null`.
  it('the helper: a derived serving stamps servingAt on a null timestamps object; null derive is no change', () => {
    const rts = { status: 'ready', readyToServe: true } as never;
    const move = (status: string, derived: string | null) =>
      OrderService.statusAfterAddingItems(
        { status, timestamps: null },
        [rts],
        [rts],
        () => derived,
      );
    expect(move('ready', 'serving')).toEqual({
      status: 'serving',
      timestamps: { servingAt: expect.any(String) },
    });
    expect(move('serving', null)).toBeNull();
    expect(move('active', 'serving')).toBeNull();
  });
});

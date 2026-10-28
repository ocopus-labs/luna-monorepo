/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return -- the in-memory money db and jest mock args are untyped */
// CH-9 characterisation: applyOfflinePriceAdjustmentTx (OFF-06). The branches of OrderService's
// pricing and discount code that no other spec reached (found by
// recording which branches the whole API suite executes), pinned before
// the split into order/pricing/; they pass unchanged after it. Fixtures:
// test/helpers/order-pricing-harness.ts.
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
  ...jest.requireActual('src/lib/common'),
  generateOrderNumber: () => 'ORD-NEW',
  generatePaymentNumber: () => `PAY-${Math.random().toString(36).slice(2)}`,
  PrintService: class PrintService {},
}));
jest.mock('src/lib/events', () => ({
  emitTableUpdated: jest.fn(),
  OrderCreatedEvent: class OrderCreatedEvent {},
  OrderCompletedEvent: class OrderCompletedEvent {},
  OrderStatusChangedEvent: class OrderStatusChangedEvent {},
}));

import {
  FLAT,
  item,
  order,
  TERMS,
  setup,
  offlineCtx,
  lastAudit,
  type Row,
  muteLoggers,
} from '../../../test/helpers/order-pricing-harness';

muteLoggers();

// ---------------------------------------------------------------------------
// 5. applyOfflinePriceAdjustmentTx
// ---------------------------------------------------------------------------

describe('applyOfflinePriceAdjustmentTx', () => {
  /** Two units the server charges ₹100 each, captured at ₹90; 5 % tax. */
  const underCharged = (over: Row = {}, itemExtra: Row = {}) =>
    order({
      items: [
        item('i-1', 200, {
          quantity: 2,
          basePrice: 100,
          taxRate: 5,
          offlineCapturedUnitPrice: 90,
          ...itemExtra,
        }),
      ],
      pricing: {
        subtotal: 200,
        taxRate: 5,
        taxAmount: 10,
        discountAmount: 0,
        serviceCharge: 0,
        total: 210,
        taxContext: FLAT,
      },
      balanceDue: 210,
      ...over,
    });

  const run = (
    s: ReturnType<typeof setup>,
    wanted: number,
    ctx = offlineCtx(),
  ) =>
    s.service.applyOfflinePriceAdjustmentTx(
      s.db.client,
      'r-1',
      'o-1',
      'u-1',
      wanted,
      ctx as never,
    );

  it('writes off the re-price gap plus its tax, at most what is wanted', async () => {
    const s = setup({ orders: [underCharged()] });
    const ctx = offlineCtx();
    const amount = await run(s, 25, ctx);
    expect(amount).toBe(21);
    const o = s.find();
    expect(o.pricing).toMatchObject({
      subtotal: 200,
      discountType: 'fixed',
      discountValue: 20,
      discountAmount: 20,
      taxAmount: 9,
      total: 189,
    });
    expect(o.balanceDue).toBe(189);
    expect(o.discountsApplied).toEqual([
      {
        id: expect.any(String),
        type: 'fixed',
        value: 20,
        amount: 20,
        reason: 'offline_price_adjustment',
      },
    ]);
    expect(lastAudit(o)).toEqual({
      action: 'order.offline_price_adjustment',
      performedBy: 'u-1',
      performedAt: expect.any(String),
      details: {
        writtenOff: 21,
        preTax: 20,
        repriceGap: 20,
        capturedAt: '2026-10-01T09:30:00.000Z',
        deviceId: 'dev-1',
      },
    });
    expect(o.items[0].offlineCapturedUnitPrice).toBeUndefined();
    expect(o.items[0].totalPrice).toBe(200);
    expect([...ctx.flags]).toEqual(['offline_price_adjustment']);
    expect(ctx.notes).toEqual({ priceAdjustment: 21 });
  });

  it('bisects to the largest pre-tax amount whose drop fits the due', async () => {
    const s = setup({ orders: [underCharged()] });
    expect(await run(s, 10.5)).toBe(10.5);
    expect(s.find().pricing).toMatchObject({
      discountValue: 10,
      discountAmount: 10,
      total: 199.5,
    });
  });

  it('adds to a fixed discount already on the bill', async () => {
    const s = setup({
      orders: [
        underCharged({
          pricing: {
            subtotal: 200,
            discountType: 'fixed',
            discountValue: 10,
            discountAmount: 10,
            serviceCharge: 0,
            taxAmount: 9.5,
            total: 199.5,
            taxContext: FLAT,
          },
          balanceDue: 199.5,
          discountsApplied: null,
        }),
      ],
    });
    expect(await run(s, 100)).toBe(21);
    const o = s.find();
    expect(o.pricing).toMatchObject({ discountValue: 30, total: 178.5 });
    expect(o.discountsApplied).toHaveLength(1);
  });

  it('a pricing without discountAmount; lines without a captured price are kept as they are', async () => {
    const plain = item('i-2', 50, { taxRate: 5 });
    const s = setup({
      orders: [
        underCharged({
          pricing: {
            subtotal: 250,
            taxAmount: 12.5,
            total: 262.5,
            taxContext: FLAT,
          },
          balanceDue: 262.5,
          items: [
            item('i-1', 200, {
              quantity: 2,
              basePrice: 100,
              taxRate: 5,
              offlineCapturedUnitPrice: 90,
            }),
            plain,
          ],
        }),
      ],
    });
    expect(await run(s, 100)).toBe(21);
    const o = s.find();
    expect(o.items[1]).toEqual(plain);
    expect(o.items[0].offlineCapturedUnitPrice).toBeUndefined();
    expect(o.pricing).toMatchObject({ discountValue: 20, total: 241.5 });
  });

  it('a stored total that is not a number: the drop is never positive, 0', async () => {
    const s = setup({
      orders: [
        underCharged({
          pricing: { subtotal: 200, total: 'x', taxContext: FLAT },
        }),
      ],
    });
    const ctx = offlineCtx();
    expect(await run(s, 25, ctx)).toBe(0);
    expect(s.find().discountsApplied).toEqual([]);
    expect(ctx.flags.size).toBe(0);
  });

  it('wanted at or below half a paisa: 0, nothing read', async () => {
    const s = setup({ orders: [underCharged()] });
    const findFirst = jest.spyOn(s.db.client.order, 'findFirst');
    expect(await run(s, 0.005)).toBe(0);
    expect(await run(s, Number.NaN)).toBe(0);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('an online command: 0', async () => {
    const s = setup({ orders: [underCharged()] });
    const ctx = offlineCtx({ online: true });
    expect(await run(s, 25, ctx)).toBe(0);
    expect(ctx.flags.size).toBe(0);
    expect(s.find().pricing.total).toBe(210);
  });

  it('an unknown order: 0', async () => {
    const s = setup({ orders: [underCharged({ id: 'o-other' })] });
    expect(await run(s, 25)).toBe(0);
  });

  it.each([
    ['cancelled', { status: 'cancelled' }],
    ['invoiced', { invoiceNumber: 'INV-1' }],
    [
      'with a coupon',
      {
        pricing: { subtotal: 200, total: 210, taxContext: FLAT, coupon: TERMS },
      },
    ],
    [
      'with points',
      {
        pricing: {
          subtotal: 200,
          total: 210,
          taxContext: FLAT,
          loyaltyRedemption: { points: 10, rate: 1 },
        },
      },
    ],
    [
      'with a percentage discount',
      {
        pricing: {
          subtotal: 200,
          total: 210,
          taxContext: FLAT,
          discountType: 'percentage',
          discountValue: 5,
        },
      },
    ],
  ])('%s: 0, left for the manager', async (_l, over) => {
    const s = setup({ orders: [underCharged(over)] });
    const before = structuredClone(s.find());
    const ctx = offlineCtx();
    expect(await run(s, 25, ctx)).toBe(0);
    expect(s.find()).toEqual(before);
    expect(ctx.flags.size).toBe(0);
  });

  it('a 0 % percentage discount does not block', async () => {
    const s = setup({
      orders: [
        underCharged({
          pricing: {
            subtotal: 200,
            taxAmount: 10,
            total: 210,
            discountType: 'percentage',
            discountValue: 0,
            discountAmount: 0,
            taxContext: FLAT,
          },
        }),
      ],
    });
    expect(await run(s, 25)).toBe(21);
  });

  it('no captured lines, or none charged above capture: 0', async () => {
    const none = setup({
      orders: [underCharged({}, { offlineCapturedUnitPrice: undefined })],
    });
    expect(await run(none, 25)).toBe(0);
    const above = setup({
      orders: [underCharged({}, { offlineCapturedUnitPrice: 100 })],
    });
    expect(await run(above, 25)).toBe(0);
    // A cancelled captured line is not on the bill.
    const cancelled = setup({
      orders: [underCharged({}, { status: 'cancelled' })],
    });
    expect(await run(cancelled, 25)).toBe(0);
  });

  it('a captured line of quantity 0 adds no gap', async () => {
    const s = setup({ orders: [underCharged({}, { quantity: 0 })] });
    expect(await run(s, 25)).toBe(0);
  });

  it('nothing due on the order: 0', async () => {
    const s = setup({ orders: [underCharged({ balanceDue: 0 })] });
    expect(await run(s, 25)).toBe(0);
    const junk = setup({ orders: [underCharged({ balanceDue: 'x' })] });
    expect(await run(junk, 25)).toBe(0);
  });

  it('a due smaller than one paisa with its tax: the bisection lands on 0', async () => {
    const s = setup({ orders: [underCharged()] });
    const ctx = offlineCtx();
    expect(await run(s, 0.006, ctx)).toBe(0);
    expect(s.find().pricing.total).toBe(210);
    expect(ctx.flags.size).toBe(0);
  });
});

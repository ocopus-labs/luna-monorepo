// RX-20 (retail-erp-plan §6 lane T): line discounts, salesperson. The
// API/reducer/hub parity of the money is in pricing-parity.test.ts (the
// `line-discount:*` cases); this file covers the rules themselves.
import { describe, expect, it } from 'vitest';
import {
  STAFF_MAX_DISCOUNT_PERCENT,
  appliedLineDiscount,
  applyCommand,
  billDiscountForApproval,
  lineDiscountAmount,
  lineDiscountProblem,
  localOrderFromServer,
  netSubtotal,
  offlineDiscountVerdict,
  posLayoutFor,
  priceOrder,
  toPricingLines,
  type OfflineCommand,
  type ReducerContext,
} from '../src';

describe('lineDiscountAmount', () => {
  it('takes a percentage of the gross line, to the paisa, capped at 100%', () => {
    expect(lineDiscountAmount(2800, { type: 'percentage', value: 15 })).toBe(420);
    expect(lineDiscountAmount(99.99, { type: 'percentage', value: 33.333 })).toBe(33.33);
    expect(lineDiscountAmount(500, { type: 'percentage', value: 150 })).toBe(500);
  });
  it('takes a fixed amount, never more than the line', () => {
    expect(lineDiscountAmount(999, { type: 'fixed', value: 200 })).toBe(200);
    expect(lineDiscountAmount(999, { type: 'fixed', value: 5000 })).toBe(999);
  });
  it('takes nothing for no, an unknown or a non-positive discount', () => {
    expect(lineDiscountAmount(999, null)).toBe(0);
    expect(lineDiscountAmount(999, { type: 'bogus', value: 10 })).toBe(0);
    expect(lineDiscountAmount(999, { type: 'fixed', value: -5 })).toBe(0);
    expect(appliedLineDiscount(999, { type: 'fixed', value: 0 })).toBeUndefined();
  });
  it('names why a submitted discount is refused online', () => {
    expect(lineDiscountProblem(999, undefined)).toBeNull();
    expect(lineDiscountProblem(999, { type: 'percentage', value: 100 })).toBeNull();
    expect(lineDiscountProblem(999, { type: 'percentage', value: 100.5 })).toBe('above_100');
    expect(lineDiscountProblem(999, { type: 'fixed', value: 999.01 })).toBe('above_line');
    expect(lineDiscountProblem(999, { type: 'fixed', value: -1 })).toBe('value');
    expect(lineDiscountProblem(999, { type: 'x', value: 1 })).toBe('type');
  });
});

describe('priceOrder with line discounts', () => {
  const tax = { mode: 'regime' as const, regime: 'gst_india' as const, regionCode: '27' };
  const lines = [
    { id: 'a', name: 'Blazer', totalPrice: 2800, quantity: 1, taxRate: 5, taxCode: '620333', lineDiscount: { type: 'fixed' as const, value: 200, amount: 200 } },
    { id: 'b', name: 'Tee', totalPrice: 1998, quantity: 2, taxRate: 5, taxCode: '61091000', lineDiscount: { type: 'percentage' as const, value: 5, amount: 99.9 } },
  ];

  it('the order discount is a share of the net subtotal; the shares add up', () => {
    const p = priceOrder({ lines: toPricingLines(lines), discount: { type: 'percentage', value: 10 }, tax });
    expect(p.lineDiscountAmount).toBe(299.9);
    expect(p.subtotal).toBe(4498.1);
    expect(p.discountAmount).toBe(449.81);
    const taxable = p.taxBreakdown!.items.reduce((s, i) => s + i.taxableValue, 0);
    expect(Math.round(taxable * 100) / 100).toBe(Math.round((4498.1 - 449.81) * 100) / 100);
    expect(p.total).toBe(Math.round((p.subtotal - p.discountAmount + p.taxAmount) * 100) / 100);
  });

  it('re-prices from type and value against the gross line (a stale amount is ignored)', () => {
    const stale = [{ ...lines[0]!, lineDiscount: { type: 'fixed' as const, value: 200, amount: 1 } }];
    expect(priceOrder({ lines: toPricingLines(stale), tax }).lineDiscountAmount).toBe(200);
  });

  it('TAX-1: a line discount can move a piece across the apparel slab', () => {
    const at = '2026-10-24T09:00:00.000Z';
    const blazer = { id: 'a', name: 'Blazer', totalPrice: 2800, quantity: 1, taxRate: 5, taxCode: '620333' };
    const full = priceOrder({ lines: toPricingLines([blazer]), supplyAt: at, tax });
    const off = priceOrder({
      lines: toPricingLines([{ ...blazer, lineDiscount: { type: 'percentage', value: 15 } }]),
      supplyAt: at,
      tax,
    });
    expect(full.taxBreakdown!.items[0]!.taxRate).toBe(18);
    expect(off.taxBreakdown!.items[0]!.taxRate).toBe(5);
    expect(off.taxBreakdown!.items[0]!.taxableValue).toBe(2380);
  });

  it('no line discount: the pricing has no lineDiscountAmount key (byte-identical)', () => {
    const p = priceOrder({ lines: toPricingLines([{ id: 'a', name: 'X', totalPrice: 100, taxRate: 5 }]), tax });
    expect('lineDiscountAmount' in p).toBe(false);
  });
});

describe('billDiscountForApproval (STAFF cap over line + order discounts)', () => {
  const plain = [{ totalPrice: 1000 }, { totalPrice: 500 }];
  it('without line discounts: the order discount unchanged, on the subtotal', () => {
    expect(billDiscountForApproval(plain, { type: 'percentage', value: 15 })).toEqual({
      discount: { type: 'percentage', value: 15 },
      subtotal: 1500,
    });
    expect(billDiscountForApproval(plain, null)).toBeNull();
  });

  it('with line discounts: one fixed discount on the gross subtotal', () => {
    const lines = [{ totalPrice: 1000, lineDiscount: { type: 'percentage', value: 10 } }, { totalPrice: 500 }];
    expect(netSubtotal(lines)).toBe(1400);
    // 100 off the line + 15% of 1,400 (210) = 310 of 1,500 = 20.67%: above the STAFF 20%.
    const bill = billDiscountForApproval(lines, { type: 'percentage', value: 15 })!;
    expect(bill).toEqual({ discount: { type: 'fixed', value: 310 }, subtotal: 1500 });
    const v = offlineDiscountVerdict({
      discount: bill.discount,
      subtotal: bill.subtotal,
      actorCaps: { discountPct: STAFF_MAX_DISCOUNT_PERCENT, discountMaxAmount: 0 },
      limits: { approveMaxPct: 50, approveMaxPerOrder: 2000, approvePerPeriod: 10000 },
      usedThisPeriod: 0,
    });
    expect(v.aboveStaff).toBe(true);
    expect(v.needsApproval).toBe(true);
    // A manager's device PIN covers it.
    const approved = offlineDiscountVerdict({
      discount: bill.discount,
      subtotal: bill.subtotal,
      actorCaps: { discountPct: STAFF_MAX_DISCOUNT_PERCENT, discountMaxAmount: 0 },
      approverCaps: { approveMaxPct: 50, approveMaxAmount: 2000 },
      limits: { approveMaxPct: 50, approveMaxPerOrder: 2000, approvePerPeriod: 10000 },
      usedThisPeriod: 0,
    });
    expect(approved.within).toBe(true);
  });

  it('line discounts alone within 20% need no approval', () => {
    const lines = [{ totalPrice: 1000, lineDiscount: { type: 'fixed', value: 200 } }];
    const bill = billDiscountForApproval(lines, null)!;
    expect(bill.discount).toEqual({ type: 'fixed', value: 200 });
    const v = offlineDiscountVerdict({
      discount: bill.discount,
      subtotal: bill.subtotal,
      actorCaps: { discountPct: 20, discountMaxAmount: 0 },
      limits: null,
      usedThisPeriod: 0,
    });
    expect(v.needsApproval).toBe(false);
  });
});

describe('offline reducer: line discounts and salesperson', () => {
  const ctx: ReducerContext = {
    menu: {
      revision: 1,
      items: [{ id: 'm-tee', name: 'Tee', price: 999, categoryId: 'c' }],
      categories: [{ id: 'c', requiresKitchen: false }],
    },
    tax: { mode: 'flat' },
    taxDefaults: { regimeDefaultRate: 5, flatRate: 5 },
  };
  const ORDER = '0192f3a1-7c00-7abc-8def-000000000020';
  const base = (kind: OfflineCommand['kind'], payload: Record<string, unknown>, seq: number): OfflineCommand => ({
    v: 1,
    id: `0192f3a1-7c00-7abc-8def-30000000000${seq}`,
    businessId: 'b',
    deviceId: 'd',
    seq,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: '2026-10-25T10:00:00.000Z',
    clock: { skewMs: 0, highWater: '2026-10-25T10:00:00.000Z' },
    grantId: 'g',
    menuRevision: 1,
    kind,
    dependsOn: [],
    payload,
    sig: 'x',
  });

  it('a create keeps the salesperson, each line its discount and seller', () => {
    const s = applyCommand(
      {},
      base(
        'order.create',
        {
          orderType: 'counter',
          salesStaffId: 'u-sales',
          items: [{ menuItemId: 'm-tee', quantity: 2, discount: { type: 'percentage', value: 10 }, soldBy: 'u-2' }],
          offline: { orderId: ORDER, lineIds: ['0192f3a1-7c00-7abc-8def-400000000001'] },
        },
        1,
      ),
      ctx,
    );
    const o = s[ORDER]!;
    expect(o.salesStaffId).toBe('u-sales');
    expect(o.items[0]).toMatchObject({ totalPrice: 1998, lineDiscount: { type: 'percentage', value: 10, amount: 199.8 }, soldBy: 'u-2' });
    expect(o.pricing.lineDiscountAmount).toBe(199.8);
    expect(o.pricing.subtotal).toBe(1798.2);
    // A round never carries them (the server drops them from a synced round).
    const s2 = applyCommand(
      s,
      base(
        'order.addItems',
        {
          orderId: ORDER,
          items: [{ menuItemId: 'm-tee', quantity: 1, discount: { type: 'fixed', value: 500 }, soldBy: 'u-3' }],
          offline: { lineIds: ['0192f3a1-7c00-7abc-8def-400000000002'] },
        },
        2,
      ),
      ctx,
    );
    const added = s2[ORDER]!.items[1]!;
    expect(added.lineDiscount).toBeUndefined();
    expect(added.soldBy).toBeUndefined();
  });

  it('a server copy keeps them for re-pricing', () => {
    const o = localOrderFromServer({
      id: ORDER,
      salesStaffId: 'u-sales',
      items: [{ id: 'l1', menuItemId: 'm-tee', name: 'Tee', quantity: 1, totalPrice: 999, lineDiscount: { type: 'fixed', value: 99, amount: 99 }, soldBy: 'u-2' }],
      pricing: { subtotal: 900, lineDiscountAmount: 99, discountAmount: 0, serviceCharge: 0, taxRate: 5, taxAmount: 45, total: 945, taxContext: { mode: 'flat' } },
    })!;
    expect(o.salesStaffId).toBe('u-sales');
    expect(o.items[0]!.lineDiscount).toEqual({ type: 'fixed', value: 99, amount: 99 });
    expect(o.pricing.lineDiscountAmount).toBe(99);
  });
});

describe('posLayoutFor (RX-20)', () => {
  it('retail offers line discounts and the salesperson; the food till does not', () => {
    expect(posLayoutFor('retail')).toMatchObject({ lineDiscounts: true, salesperson: true });
    expect(posLayoutFor('restaurant')).toMatchObject({ lineDiscounts: false, salesperson: false });
  });
});

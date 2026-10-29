// CH-FX2: the order-module money and print bugs CH-7..CH-10 found, as pure
// checks: the thermal receipt's line amounts, a zero discount clearing the
// previous one, and the points cap at exactly `maxPctOfBill`.
import { encodeReceipt, type ReceiptData } from '@ocopus/print';
import { redemptionCap } from 'src/lib/loyalty';
import { roundMoney } from 'src/lib/payments';
import type { OrderItem, OrderPricing } from './interfaces';
import { repriceOrder } from './pricing/reprice';
import { thermalLines } from './receipt/thermal-lines';

type Row = Record<string, any>;

const line = (id: string, totalPrice: number, extra: Row = {}): OrderItem => ({
  id,
  menuItemId: 'm-1',
  name: `Item ${id}`,
  quantity: 1,
  basePrice: totalPrice,
  totalPrice,
  taxRate: 0,
  status: 'pending',
  ...extra,
});

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe('CH-FX2: the thermal receipt prints what each line was charged', () => {
  // 2 × (₹100 + ₹20 large + ₹15 cheese) = ₹270; a plain ₹50 line.
  const items = [
    line('i-1', 270, {
      quantity: 2,
      basePrice: 100,
      modifiers: {
        size: { id: 's', name: 'Large', price: 20 },
        addOns: [{ id: 'a', name: 'Cheese', price: 15 }],
      },
    }),
    line('i-2', 50),
    line('i-3', 999, { status: 'cancelled' }),
  ];

  it('the line total and unit price include the options (was qty × base price)', () => {
    const out = thermalLines(items, []);
    expect(out).toEqual([
      {
        name: 'Item i-1',
        quantity: 2,
        price: 135,
        lineTotal: 270,
        modifiers: 'Large, Cheese',
      },
      { name: 'Item i-2', quantity: 1, price: 50, lineTotal: 50 },
    ]);
  });

  it('a line discount and a scheme print under the gross line, as before', () => {
    const out = thermalLines(
      [
        line('i-1', 270, {
          quantity: 2,
          basePrice: 100,
          lineDiscount: { type: 'fixed', value: 20, amount: 20 },
          promotions: [{ id: 'p-1', name: 'Combo', amount: 10 }],
          promotionId: 'p-1',
        }),
      ],
      [],
    );
    expect(out[0]).toMatchObject({
      price: 135,
      lineTotal: 270,
      lineDiscount: 20,
      promotion: { name: 'Combo', amount: 10 },
    });
  });

  it('a third of a rupee per unit: the line total is the charged total, the unit price rounded', () => {
    const out = thermalLines([line('i-1', 100, { quantity: 3 })], []);
    expect(out[0]).toMatchObject({ price: 33.33, lineTotal: 100 });
  });

  it.each([58, 80] as const)(
    'the printed lines add up to the subtotal (%i mm)',
    (paperWidth) => {
      const data: ReceiptData = {
        businessName: 'Cafe',
        receiptNumber: 'ORD-1',
        items: thermalLines(items, []),
        subtotal: 320,
        total: 320,
        paymentMethod: 'cash',
        amountPaid: 320,
        timestamp: new Date('2026-10-29T10:00:00.000Z'),
      };
      const text = Buffer.from(
        encodeReceipt(data, {
          paperWidth,
          formatTimestamp: () => '29/10/2026 15:30',
        }),
      ).toString('latin1');
      expect(text).toContain('270.00');
      expect(text).toContain('50.00');
      expect(text).toContain('320.00');
      // Never the old base-price figure (2 × ₹100).
      expect(text).not.toContain('200.00');
    },
  );
});

describe('CH-FX2: a zero discount clears the previous one', () => {
  const pricing = (over: Row = {}): OrderPricing => ({
    subtotal: 100,
    taxRate: 0,
    taxAmount: 0,
    discountAmount: 10,
    serviceCharge: 0,
    total: 90,
    taxContext: { mode: 'flat' },
    ...over,
  });
  const lines = () => [line('i-1', 50), line('i-2', 50)];

  it.each(['percentage', 'fixed'] as const)(
    'a %s discount of 0 takes nothing off (no fallback to the stored ₹10)',
    (type) => {
      const out = repriceOrder(
        pricing({ discountType: type, discountValue: 0 }),
        lines(),
      );
      expect(out.discountAmount).toBe(0);
      expect(out.total).toBe(100);
      expect(out.discountType).toBeUndefined();
    },
  );

  it('an older order that stored only the amount keeps it as a fixed discount', () => {
    const out = repriceOrder(pricing(), lines());
    expect(out).toMatchObject({
      discountType: 'fixed',
      discountValue: 10,
      discountAmount: 10,
      total: 90,
    });
  });

  it('a stored type with a value keeps applying it', () => {
    const out = repriceOrder(
      pricing({ discountType: 'percentage', discountValue: 20 }),
      lines(),
    );
    expect(out).toMatchObject({ discountAmount: 20, total: 80 });
  });

  it('a legacy (pre-taxContext) order: a zero discount clears it too', () => {
    const out = repriceOrder(
      pricing({
        taxContext: undefined,
        discountType: 'fixed',
        discountValue: 0,
      }),
      lines(),
    );
    expect(out.discountAmount).toBe(0);
    expect(out.total).toBe(100);
  });
});

describe('CH-FX2: points redeemed at exactly the cap stay on the re-price', () => {
  // `setLoyaltyRedemption` spends at most `redemptionCap` points on the bill
  // priced without points (`subtotal − discountAmount`), then re-prices with
  // them; that re-price must keep them. Reported as a possible mismatch:
  // it does not reproduce (both sides read the same net subtotal), so this
  // pins it and nothing was changed.
  function redeemAtCap(
    pricing: Row,
    items: OrderItem[],
    rate: number,
    maxPctOfBill: number,
  ) {
    const next = repriceOrder(clone(pricing) as OrderPricing, clone(items));
    const cap = redemptionCap({
      balance: 1e9,
      discountedSubtotal: roundMoney(next.subtotal - next.discountAmount),
      rate,
      maxPctOfBill,
    });
    const redemption = {
      customerId: 'c',
      points: cap.maxPoints,
      value: cap.maxValue,
      rate,
      maxPctOfBill,
      seq: 1,
    };
    const after = repriceOrder(
      { ...next, loyaltyRedemption: redemption },
      clone(items),
    );
    return { cap, after };
  }

  const base = {
    subtotal: 0,
    taxRate: 5,
    taxAmount: 0,
    discountAmount: 0,
    serviceCharge: 0,
    total: 0,
  };
  const discounted = (id: string, total: number, pct: number) =>
    line(id, total, {
      taxRate: 5,
      lineDiscount: { type: 'percentage', value: pct, amount: 0 },
    });

  interface CapCase {
    label: string;
    over: Row;
    items: OrderItem[];
    rate: number;
    pct: number;
  }
  const cases: CapCase[] = [
    {
      label: 'no discount',
      over: {},
      items: [line('a', 100.5), line('b', 33.33)],
      rate: 0.5,
      pct: 100,
    },
    {
      label: 'a percentage discount with a half-paisa',
      over: { discountType: 'percentage', discountValue: 1 },
      items: [line('a', 100.5)],
      rate: 0.5,
      pct: 100,
    },
    {
      label: 'an odd cap',
      over: { discountType: 'percentage', discountValue: 7 },
      items: [line('a', 99.99), line('b', 0.07)],
      rate: 0.01,
      pct: 37,
    },
    {
      label: 'line discounts and a bill discount',
      over: { discountType: 'percentage', discountValue: 13 },
      items: [discounted('a', 100.01, 33), discounted('b', 50.03, 17)],
      rate: 0.01,
      pct: 50,
    },
  ];

  it.each(cases)('$label', (c) => {
    for (const pricesIncludeTax of [false, true]) {
      const taxContext = {
        mode: 'flat',
        ...(pricesIncludeTax && { pricesIncludeTax: true }),
      };
      const { cap, after } = redeemAtCap(
        { ...base, ...c.over, taxContext },
        c.items,
        c.rate,
        c.pct,
      );
      expect(cap.maxPoints).toBeGreaterThan(0);
      expect(after.loyaltyRedemption?.points).toBe(cap.maxPoints);
    }
  });
});

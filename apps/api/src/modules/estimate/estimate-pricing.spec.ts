/* eslint-disable @typescript-eslint/no-unsafe-argument -- hand-built quote results are untyped */
import { BadRequestException } from '@nestjs/common';
import {
  normalizeDiscount,
  normalizeLines,
  pricedEstimate,
  quoteRequest,
  totalsOf,
  type StoredEstimateLine,
} from './estimate-pricing';

/**
 * RX-70 estimate pricing (pure). Contracts:
 * - a catalog line never carries a client price or tax rate: one sent is
 *   refused (`ESTIMATE_LINE_INVALID` with its index), and the quote request
 *   built from stored lines never sets `basePrice` on a catalog item, so the
 *   server prices it from the catalog;
 * - a typed (manual) line rides as an `extraLines` entry with its own
 *   rate, its gross rounded to the paisa and its line discount applied;
 * - the priced estimate maps the engine's result back onto the lines in
 *   their own order, and the totals are the engine's to the paisa.
 */

type Input = Parameters<typeof normalizeLines>[0] extends
  readonly (infer T)[] | null | undefined
  ? T
  : never;

const catalog = (over: Partial<Input> = {}): Input => ({
  kind: 'catalog',
  menuItemId: 'm-1',
  quantity: 2,
  ...over,
});

const manual = (over: Partial<Input> = {}): Input => ({
  kind: 'manual',
  name: ' Installation ',
  quantity: 1,
  unitPrice: 499.999,
  taxRate: 18,
  ...over,
});

function codeOf(fn: () => unknown): { code?: string; details?: unknown } {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).getResponse() as {
      code?: string;
      details?: unknown;
    };
  }
  throw new Error('expected a throw');
}

describe('normalizeLines', () => {
  it('refuses a catalog line that carries a unit price', () => {
    const body = codeOf(() =>
      normalizeLines([manual(), catalog({ unitPrice: 1 })]),
    );
    expect(body).toMatchObject({
      code: 'ESTIMATE_LINE_INVALID',
      details: { lineIndex: 1 },
    });
  });

  it('refuses a catalog line that carries a tax rate (even 0)', () => {
    expect(
      codeOf(() => normalizeLines([catalog({ taxRate: 0 })])),
    ).toMatchObject({
      code: 'ESTIMATE_LINE_INVALID',
      details: { lineIndex: 0 },
    });
  });

  it('refuses a catalog line without an item', () => {
    expect(
      codeOf(() => normalizeLines([catalog({ menuItemId: undefined })])).code,
    ).toBe('ESTIMATE_LINE_INVALID');
  });

  it('refuses no lines at all', () => {
    expect(codeOf(() => normalizeLines([])).code).toBe('ESTIMATE_INVALID');
    expect(codeOf(() => normalizeLines(null)).code).toBe('ESTIMATE_INVALID');
  });

  it.each([
    ['no name', { name: '  ' }],
    ['no price', { unitPrice: undefined }],
    ['a catalog id', { menuItemId: 'm-1' }],
    ['a percentage over 100', { discount: { type: 'percentage', value: 101 } }],
    [
      'a fixed discount over the line',
      {
        discount: { type: 'fixed', value: 1000.01 },
        unitPrice: 500,
        quantity: 2,
      },
    ],
  ])('refuses a manual line with %s', (_label, over) => {
    expect(
      codeOf(() => normalizeLines([manual(over as Partial<Input>)])).code,
    ).toBe('ESTIMATE_LINE_INVALID');
  });

  it('stores a manual line trimmed, its price to the paisa, 0% when no rate', () => {
    const [m] = normalizeLines([manual({ taxRate: undefined })]);
    expect(m).toEqual({
      kind: 'manual',
      name: 'Installation',
      quantity: 1,
      unitPrice: 500,
      taxRate: 0,
    });
  });

  it('stores a catalog line with only the item, variant, quantity and discount', () => {
    const [c] = normalizeLines([
      catalog({
        variantId: 'v-1',
        name: 'ignored',
        discount: { type: 'percentage', value: 10 },
      }),
    ]);
    expect(c).toEqual({
      kind: 'catalog',
      menuItemId: 'm-1',
      variantId: 'v-1',
      quantity: 2,
      discount: { type: 'percentage', value: 10 },
    });
  });
});

describe('normalizeDiscount', () => {
  it('null for nothing or zero', () => {
    expect(normalizeDiscount(null)).toBeNull();
    expect(normalizeDiscount({ type: 'fixed', value: 0 })).toBeNull();
  });

  it('refuses a percentage over 100; rounds an amount to the paisa', () => {
    expect(() =>
      normalizeDiscount({ type: 'percentage', value: 100.5 }),
    ).toThrow(BadRequestException);
    expect(normalizeDiscount({ type: 'fixed', value: 10.005 })).toEqual({
      type: 'fixed',
      value: 10.01,
    });
  });
});

const STORED: StoredEstimateLine[] = [
  { kind: 'catalog', menuItemId: 'm-1', variantId: 'v-1', quantity: 2 },
  {
    kind: 'manual',
    name: 'Fitting',
    quantity: 3,
    unitPrice: 33.33,
    taxRate: 12,
    taxCode: '998729',
    discount: { type: 'fixed', value: 9.99 },
  },
  {
    kind: 'catalog',
    menuItemId: 'm-2',
    quantity: 1,
    discount: { type: 'percentage', value: 5 },
  },
];

describe('quoteRequest', () => {
  it('a counter quote whose catalog items carry no basePrice', () => {
    const q = quoteRequest(STORED, { type: 'fixed', value: 50 }, 'cust-1');
    expect(q.dto).toMatchObject({
      orderType: 'counter',
      customerId: 'cust-1',
      discount: { type: 'fixed', value: 50 },
    });
    expect(q.dto.items).toHaveLength(2);
    for (const item of q.dto.items) {
      expect(item).not.toHaveProperty('basePrice');
      expect(item).not.toHaveProperty('modifiers');
    }
    expect(q.dto.items[0]).toMatchObject({
      menuItemId: 'm-1',
      variantId: 'v-1',
      quantity: 2,
    });
    expect(q.dto.items[1]).toMatchObject({
      menuItemId: 'm-2',
      discount: { type: 'percentage', value: 5 },
    });
  });

  it('a manual line becomes an extra line: gross to the paisa, its discount applied', () => {
    const q = quoteRequest(STORED, null, null);
    expect(q.extra).toEqual([
      {
        id: 'manual-1',
        name: 'Fitting',
        quantity: 3,
        totalPrice: 99.99,
        lineDiscount: { type: 'fixed', value: 9.99, amount: 9.99 },
        taxRate: 12,
        taxCode: '998729',
      },
    ]);
    expect(q.dto).not.toHaveProperty('customerId');
    expect(q.dto).not.toHaveProperty('discount');
  });

  it('slots keep each stored line pointed at its quote line', () => {
    expect(quoteRequest(STORED, null, null).slots).toEqual([
      { kind: 'catalog', at: 0 },
      { kind: 'manual', id: 'manual-1' },
      { kind: 'catalog', at: 1 },
    ]);
  });
});

const quoteLine = (over: Record<string, unknown>) => ({
  lineIndex: 0,
  menuItemId: 'm-1',
  name: 'Kettle',
  quantity: 2,
  basePrice: 1000,
  modifierUnitPrice: 0,
  totalPrice: 2000,
  taxRate: 18,
  ...over,
});

/** A result as the engine would return it for STORED (₹50 bill discount). */
function engineResult(): any {
  return {
    currency: 'INR',
    lines: [
      quoteLine({ variantId: 'v-1' }),
      quoteLine({
        lineIndex: 1,
        menuItemId: 'm-2',
        name: 'Filter',
        quantity: 1,
        basePrice: 200,
        totalPrice: 200,
        lineDiscountAmount: 10,
        taxRate: 5,
      }),
    ],
    pricing: {
      subtotal: 2280,
      discountAmount: 50,
      taxAmount: 380.55,
      total: 2610.55,
      taxContext: { pricesIncludeTax: false },
      taxBreakdown: {
        regime: 'gst_india',
        items: [
          { itemId: 'line-0', taxRate: 18 },
          { itemId: 'manual-1', taxRate: 12 },
        ],
        componentTotals: { cgst: 190.275, sgst: 190.275 },
        rateSummary: [{ rate: 18, taxableValue: 1955.4, total: 351.97 }],
      },
    },
  };
}

describe('pricedEstimate', () => {
  const run = () => {
    const quote = quoteRequest(STORED, { type: 'fixed', value: 50 }, null);
    return pricedEstimate(STORED, quote, engineResult());
  };

  it('maps the quote back in the estimate line order, money as strings', () => {
    const { lines } = run();
    expect(lines.map((l) => [l.lineIndex, l.kind, l.name, l.amount])).toEqual([
      [0, 'catalog', 'Kettle', '2000.00'],
      [1, 'manual', 'Fitting', '99.99'],
      [2, 'catalog', 'Filter', '200.00'],
    ]);
    expect(lines[0]).toMatchObject({
      unitPrice: '1000.00',
      variantId: 'v-1',
      taxRate: 18,
    });
    expect(lines[2]).toMatchObject({
      discountAmount: '10.00',
      discount: { type: 'percentage', value: 5 },
    });
  });

  it('a manual line shows the rate the engine charged it and its own HSN', () => {
    const manualLine = run().lines[1];
    expect(manualLine).toMatchObject({
      unitPrice: '33.33',
      discountAmount: '9.99',
      taxRate: 12,
      taxCode: '998729',
      menuItemId: null,
    });
  });

  it('totals are the engine figures, not recomputed from the request', () => {
    expect(run().totals).toEqual({
      gross: '2299.99',
      lineDiscounts: '19.99',
      billDiscount: '50.00',
      net: '2230.00',
      tax: '380.55',
      total: '2610.55',
      pricesIncludeTax: false,
      taxRegime: 'gst_india',
      taxHeads: { cgst: '190.28', sgst: '190.28' },
      taxRates: [{ rate: 18, taxableValue: '1955.40', tax: '351.97' }],
    });
  });
});

describe('totalsOf', () => {
  it('no breakdown (flat): no regime, no heads', () => {
    const t = totalsOf(
      { subtotal: 100, discountAmount: 0, taxAmount: 5, total: 105 } as any,
      [],
    );
    expect(t).toMatchObject({
      gross: '0.00',
      total: '105.00',
      taxRegime: null,
      taxHeads: {},
      taxRates: [],
      pricesIncludeTax: false,
    });
  });
});

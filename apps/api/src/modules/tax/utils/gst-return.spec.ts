import { priceOrder, withTaxRules } from './order-pricing';
import {
  buildGstReturn,
  hsnDescription,
  lineBaseNames,
  type InvoiceForReturn,
} from './gst-return';
import { orderTaxableValue } from './tax-value';
import { creditNoteFor, summariseCreditNotes } from './credit-notes';
import { financialYearFor } from './invoice-number';

/**
 * The GST return fold (finance-brief §5.4, BE-FIN-06/-20/-21/-27): taxable
 * value after discount with service charge, slabs and HSN per line, the
 * B2B / B2C split, credit notes pro-rata to the invoice, and net liability.
 */

const GST_INTRA = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '29',
  placeOfSupply: '29',
};
const GST_INTER = { ...GST_INTRA, placeOfSupply: '27' };

const EMPTY_CN = summariseCreditNotes([]);

let n = 0;
function invoice(
  pricing: unknown,
  extra: Partial<InvoiceForReturn> = {},
): InvoiceForReturn {
  n += 1;
  return {
    id: `o-${n}`,
    orderNumber: `ORD-${n}`,
    invoiceNumber: `INV/2026-27/${String(n).padStart(4, '0')}`,
    invoicedAt: new Date('2026-10-10T06:00:00Z'),
    customerId: null,
    pricing,
    items: [],
    ...extra,
  };
}

const build = (
  invoices: InvoiceForReturn[],
  opts: Partial<Parameters<typeof buildGstReturn>[0]> = {},
) =>
  buildGstReturn({
    invoices,
    creditNotes: EMPTY_CN,
    buyers: new Map(),
    timeZone: 'Asia/Kolkata',
    placeOfSupply: '29',
    ...opts,
  });

describe('BE-FIN-06: taxable value is what the tax was computed on', () => {
  // subtotal 1000, discount 100, service charge 10% (90), GST 5%.
  const pricing = priceOrder({
    lines: [{ id: 'thali', name: 'Thali', amount: 1000, taxRate: 5 }],
    discount: { type: 'fixed', value: 100 },
    serviceChargeRate: 10,
    tax: GST_INTRA,
  });

  it('prices the order as the brief states', () => {
    expect(pricing).toMatchObject({
      subtotal: 1000,
      discountAmount: 100,
      serviceCharge: 90,
      taxAmount: 49.5,
    });
  });

  it('the return reports taxable 990 and tax 49.50, split CGST/SGST', () => {
    const ret = build([invoice(pricing)]);
    expect(ret.invoices).toMatchObject({
      invoiceCount: 1,
      taxableValue: 990,
      totalTax: 49.5,
      cgst: 24.75,
      sgst: 24.75,
      igst: 0,
      invoiceValue: 1039.5,
    });
    expect(ret.rateSummary).toEqual([
      expect.objectContaining({ rate: 5, taxableValue: 990, totalTax: 49.5 }),
    ]);
    expect(ret.netTaxLiability).toBe(49.5);
    expect(ret.netTaxLiabilityLabel).toBe('payable');
  });

  it('a legacy row without a breakdown falls back to subtotal − discount + service charge', () => {
    expect(
      orderTaxableValue({
        subtotal: 1000,
        discountAmount: 100,
        serviceCharge: 90,
        taxAmount: 49.5,
      }).toNumber(),
    ).toBe(990);
    // The very old key name for the discount still counts.
    expect(orderTaxableValue({ subtotal: 500, discount: 50 }).toNumber()).toBe(
      450,
    );
  });

  it('never the pre-discount subtotal', () => {
    const ret = build([invoice(pricing)]);
    expect(ret.invoices.taxableValue).not.toBe(1000);
  });
});

describe('BE-FIN-27: slabs and HSN per line', () => {
  const pricing = priceOrder({
    lines: [
      {
        id: 'veg',
        name: 'Veg thali',
        amount: 300,
        taxRate: 5,
        taxCode: '9963',
      },
      { id: 'cola', name: 'Cola', amount: 100, taxRate: 18, taxCode: '2202' },
    ],
    tax: GST_INTRA,
  });
  const items = [
    { id: 'veg', name: 'Veg thali', quantity: 3, totalPrice: 300 },
    { id: 'cola', name: 'Cola', quantity: 2, totalPrice: 100 },
  ];

  it('a 5 % + 18 % order lands in two slabs, each with its own lines', () => {
    const ret = build([invoice(pricing, { items })]);
    expect(ret.rateSummary).toEqual([
      expect.objectContaining({
        rate: 5,
        invoiceCount: 1,
        taxableValue: 300,
        totalTax: 15,
      }),
      expect.objectContaining({
        rate: 18,
        invoiceCount: 1,
        taxableValue: 100,
        totalTax: 18,
      }),
    ]);
  });

  it('HSN quantity is the item quantity, not the line count', () => {
    const ret = build([
      invoice(pricing, { items }),
      invoice(pricing, { items }),
    ]);
    const veg = ret.hsnSummary.find((h) => h.hsnCode === '9963')!;
    const cola = ret.hsnSummary.find((h) => h.hsnCode === '2202')!;
    expect(veg).toMatchObject({ quantity: 6, rate: 5, taxableValue: 600 });
    expect(cola).toMatchObject({ quantity: 4, rate: 18, taxableValue: 200 });
    // Two invoices with a line at each rate.
    expect(ret.rateSummary.map((r) => r.invoiceCount)).toEqual([2, 2]);
  });
});

describe('TAX-1: slab-rated apparel lands in the rate it was charged at', () => {
  // Two blazers (HSN 6203, configured 5%) sold on 24 Oct 2026: one at full
  // price (₹2,800 → 18%), one with 15% off (₹2,380 → 5%); plus 3 tees
  // (HSN 6109) at ₹999 (5%, per piece, though the line is ₹2,997).
  const tax = withTaxRules(GST_INTRA, '2026-10-24T06:00:00Z');
  const full = priceOrder({
    lines: [
      {
        id: 'b1',
        name: 'Linen blazer',
        amount: 2800,
        quantity: 1,
        taxRate: 5,
        taxCode: '620333',
      },
      {
        id: 't1',
        name: 'Cotton tee',
        amount: 2997,
        quantity: 3,
        taxRate: 5,
        taxCode: '6109',
      },
    ],
    tax,
  });
  const discounted = priceOrder({
    lines: [
      {
        id: 'b2',
        name: 'Linen blazer',
        amount: 2800,
        quantity: 1,
        taxRate: 5,
        taxCode: '620333',
      },
    ],
    discount: { type: 'percentage', value: 15 },
    tax,
  });
  const invoices = () => [
    invoice(full, {
      items: [
        { id: 'b1', name: 'Linen blazer', quantity: 1, totalPrice: 2800 },
        { id: 't1', name: 'Cotton tee', quantity: 3, totalPrice: 2997 },
      ],
    }),
    invoice(discounted, {
      items: [
        { id: 'b2', name: 'Linen blazer', quantity: 1, totalPrice: 2800 },
      ],
    }),
  ];

  it('the rate-wise summary has the 18% blazer and the 5% lines', () => {
    const ret = build(invoices());
    expect(ret.rateSummary).toEqual([
      expect.objectContaining({
        rate: 5,
        invoiceCount: 2,
        taxableValue: 5377, // 2,997 + 2,380
        cgst: 134.43, // 74.93 + 59.50
        sgst: 134.43,
        totalTax: 268.86,
      }),
      expect.objectContaining({
        rate: 18,
        invoiceCount: 1,
        taxableValue: 2800,
        cgst: 252,
        sgst: 252,
        totalTax: 504,
      }),
    ]);
    expect(ret.invoices).toMatchObject({
      taxableValue: 8177,
      totalTax: 772.86,
    });
  });

  it('the HSN summary splits one HSN by the rate each piece was charged at', () => {
    const ret = build(invoices());
    const rows = ret.hsnSummary.filter((h) => h.hsnCode.startsWith('62'));
    expect(rows).toEqual([
      expect.objectContaining({
        hsnCode: '620333',
        rate: 5,
        quantity: 1,
        taxableValue: 2380,
      }),
      expect.objectContaining({
        hsnCode: '620333',
        rate: 18,
        quantity: 1,
        taxableValue: 2800,
      }),
    ]);
    expect(ret.hsnSummary.find((h) => h.hsnCode === '6109')).toMatchObject({
      rate: 5,
      quantity: 3,
      taxableValue: 2997,
    });
  });
});

describe('QA P1-9: HSN summary grouped by HSN/SAC', () => {
  // The QA day: three dishes with no HSN of their own and one cola with HSN.
  const pricing = priceOrder({
    lines: [
      { id: 'pt', name: 'Paneer Tikka', amount: 295, taxRate: 5 },
      { id: 'dal', name: 'Dal Makhani', amount: 250, taxRate: 5 },
      { id: 'nan', name: 'Butter Naan', amount: 120, taxRate: 5 },
      { id: 'cola', name: 'Cola', amount: 100, taxRate: 18, taxCode: '2202' },
    ],
    tax: GST_INTRA,
  });
  const items = [
    { id: 'pt', name: 'Paneer Tikka', quantity: 1, totalPrice: 295 },
    { id: 'dal', name: 'Dal Makhani', quantity: 2, totalPrice: 250 },
    { id: 'nan', name: 'Butter Naan', quantity: 4, totalPrice: 120 },
    { id: 'cola', name: 'Cola', quantity: 2, totalPrice: 100 },
  ];

  it('a restaurant files lines with no HSN under SAC 996331, described as the service', () => {
    const ret = build(
      [invoice(pricing, { items }), invoice(pricing, { items })],
      {
        defaultHsn: '996331',
      },
    );
    expect(ret.hsnSummary.map((h) => h.hsnCode)).toEqual(['2202', '996331']);
    const sac = ret.hsnSummary.find((h) => h.hsnCode === '996331')!;
    expect(sac).toMatchObject({
      description: 'Restaurant, cafe and takeaway food services',
      rate: 5,
      // (1 + 2 + 4) × 2 invoices
      quantity: 14,
      taxableValue: 1330,
      totalTax: 66.52,
    });
    expect(sac.cgst + sac.sgst).toBeCloseTo(sac.totalTax, 10);
    const cola = ret.hsnSummary.find((h) => h.hsnCode === '2202')!;
    expect(cola).toMatchObject({
      description: 'Cola',
      quantity: 4,
      rate: 18,
      taxableValue: 200,
    });
    // Never the first dish's name for the group.
    expect(sac.description).not.toBe('Paneer Tikka');
  });

  it('without a default (not food service) the group is NA, described by its items', () => {
    const ret = build([invoice(pricing, { items })]);
    const na = ret.hsnSummary.find((h) => h.hsnCode === 'NA')!;
    expect(na.description).toBe('Butter Naan, Dal Makhani, Paneer Tikka');
    expect(na.quantity).toBe(7);
  });

  it('hsnDescription names at most three items', () => {
    expect(
      hsnDescription('1905', new Set(['Rusk', 'Bun', 'Cake', 'Toast', 'Pav'])),
    ).toBe('Bun, Cake, Pav and 2 more');
    expect(hsnDescription('996331', new Set(['Anything']))).toBe(
      'Restaurant, cafe and takeaway food services',
    );
  });
});

describe('CQ-21 V-17: one HSN row per code and rate, described by item not variant', () => {
  // Repro on pos_test (retail, 2026-11-15): order lines are named
  // "Anarkali kurti · S / Maroon" with `variant.label` "S / Maroon", and the
  // tax line carries the same name under HSN 620442 at 5 %.
  const lines = [
    {
      id: 'l1',
      name: 'Anarkali kurti · S / Maroon',
      amount: 2000,
      taxRate: 5,
      taxCode: '620442',
    },
    {
      id: 'l2',
      name: 'Anarkali kurti · M / Maroon',
      amount: 2000,
      taxRate: 5,
      taxCode: '620442',
    },
    {
      id: 'l3',
      name: 'Cotton kurta · M / White',
      amount: 1000,
      taxRate: 5,
      taxCode: '620442',
    },
  ];
  const pricing = priceOrder({ lines, tax: GST_INTRA });
  const items = [
    {
      id: 'l1',
      name: lines[0].name,
      quantity: 1,
      variant: { label: 'S / Maroon' },
    },
    {
      id: 'l2',
      name: lines[1].name,
      quantity: 2,
      variant: { label: 'M / Maroon' },
    },
    {
      id: 'l3',
      name: lines[2].name,
      quantity: 1,
      variant: { label: 'M / White' },
    },
  ];

  it('aggregates every size and colour into the one HSN + rate row', () => {
    const ret = build([invoice(pricing, { items })]);
    expect(ret.hsnSummary).toHaveLength(1);
    expect(ret.hsnSummary[0]).toMatchObject({
      hsnCode: '620442',
      rate: 5,
      quantity: 4,
      description: 'Anarkali kurti, Cotton kurta',
    });
  });

  it('strips only a trailing variant label; other names pass through', () => {
    const names = lineBaseNames([
      { id: 'a', name: 'Kurta · L / Blue', variant: { label: 'L / Blue' } },
      { id: 'b', name: 'Kurta · special', variant: { label: 'M / Red' } },
      { id: 'c', name: 'Masala chai' },
      { id: 'd', name: 'Kurta', variant: null },
    ]);
    expect([...names.values()]).toEqual([
      'Kurta',
      'Kurta · special',
      'Masala chai',
      'Kurta',
    ]);
  });
});

describe('GSTR-1 split: B2B, B2C large, B2C small', () => {
  it('a buyer with a GSTIN is B2B; the rest is B2C small', () => {
    const p = priceOrder({
      lines: [{ id: 'a', name: 'A', amount: 1000, taxRate: 5 }],
      tax: GST_INTRA,
    });
    const ret = build(
      [invoice(p, { customerId: 'c-reg' }), invoice(p), invoice(p)],
      {
        buyers: new Map([
          ['c-reg', { name: 'Acme Foods LLP', gstin: '29ABCDE1234F1Z5' }],
        ]),
      },
    );
    expect(ret.supplies.b2b).toMatchObject({
      invoiceCount: 1,
      taxableValue: 1000,
    });
    expect(ret.supplies.b2cSmall).toMatchObject({
      invoiceCount: 2,
      taxableValue: 2000,
    });
    expect(ret.supplies.b2cLarge.invoiceCount).toBe(0);
    expect(ret.b2bInvoices).toEqual([
      expect.objectContaining({
        buyerGstin: '29ABCDE1234F1Z5',
        buyerName: 'Acme Foods LLP',
        invoiceDate: '2026-10-10',
        taxableValue: 1000,
      }),
    ]);
  });

  it('an inter-state invoice above the B2CL limit is B2C large; at or below it, small', () => {
    const big = priceOrder({
      lines: [{ id: 'a', name: 'Catering', amount: 120_000, taxRate: 5 }],
      tax: GST_INTER,
    });
    const small = priceOrder({
      lines: [{ id: 'a', name: 'Catering', amount: 90_000, taxRate: 5 }],
      tax: GST_INTER,
    });
    const ret = build([invoice(big), invoice(small)], { placeOfSupply: '27' });
    expect(ret.supplies.b2cLarge).toMatchObject({
      invoiceCount: 1,
      igst: 6000,
    });
    expect(ret.b2cLargeInvoices[0]).toMatchObject({
      placeOfSupply: '27',
      igst: 6000,
    });
    expect(ret.supplies.b2cSmall).toMatchObject({
      invoiceCount: 1,
      igst: 4500,
    });
  });
});

describe('credit notes and net liability', () => {
  const pricing = priceOrder({
    lines: [{ id: 'a', name: 'A', amount: 1000, taxRate: 5 }],
    discount: { type: 'fixed', value: 100 },
    serviceChargeRate: 10,
    tax: GST_INTRA,
  });
  const refund = (amount: number, refundedAt: string) => ({
    id: `rf-${amount}`,
    amount,
    creditNoteAmount: null,
    refundedAt: new Date(refundedAt),
    payment: {
      order: {
        id: 'o-x',
        orderNumber: 'ORD-X',
        invoiceNumber: 'INV/2026-27/0042',
        pricing,
      },
    },
  });

  it('a half refund credits half the post-discount taxable value and half the tax', () => {
    // Invoice value 1039.50; half = 519.75.
    const note = creditNoteFor(
      refund(519.75, '2026-10-12T08:00:00Z'),
      'Asia/Kolkata',
    )!;
    expect(note).toMatchObject({
      value: 519.75,
      taxableValue: 495,
      totalTax: 24.75,
      // The rounding paisa goes to the last component: 12.38 + 12.37 = 24.75.
      components: { CGST: 12.38, SGST: 12.37 },
      invoiceNumber: 'INV/2026-27/0042',
    });
  });

  it('components always add up to the credit note tax (a third of CGST/SGST 2.50 each)', () => {
    const p5 = priceOrder({
      lines: [{ id: 'a', name: 'A', amount: 100, taxRate: 5 }],
      tax: GST_INTRA,
    });
    const third = creditNoteFor(
      {
        id: 'rf-3',
        amount: 35,
        creditNoteAmount: null,
        refundedAt: new Date('2026-10-12T08:00:00Z'),
        payment: {
          order: { id: 'o', orderNumber: 'O', invoiceNumber: 'I', pricing: p5 },
        },
      },
      'Asia/Kolkata',
    );
    expect(third).not.toBeNull();
    const { CGST, SGST } = third?.components ?? {};
    expect(third?.totalTax).toBe(1.67);
    expect(Math.round((CGST + SGST) * 100)).toBe(167);
  });

  it('ORD-4: a line return’s note uses its own taxable value and tax (mixed rates, delivery fee), components in proportion', () => {
    // Shirt 800 @5 % (tax 40) + jacket 3000 @18 % (tax 540), plus an
    // untaxed 100 delivery fee: invoice 4480. The shirt comes back: 840.
    const mixed = priceOrder({
      lines: [
        { id: 'shirt', name: 'Shirt', amount: 800, taxRate: 5 },
        { id: 'jacket', name: 'Jacket', amount: 3000, taxRate: 18 },
      ],
      deliveryFee: 100,
      tax: GST_INTRA,
    });
    const note = creditNoteFor(
      {
        id: 'rf-ret',
        amount: 840,
        creditNoteAmount: 840,
        creditNoteTaxable: 800,
        creditNoteTax: 40,
        refundedAt: new Date('2026-10-12T08:00:00Z'),
        payment: {
          order: {
            id: 'o',
            orderNumber: 'O',
            invoiceNumber: 'I',
            pricing: mixed,
          },
        },
      },
      'Asia/Kolkata',
    )!;
    // Pro-rata would have said taxable 750, tax 90 (and reversed 50 of tax
    // the shirt never carried).
    expect(note).toMatchObject({
      value: 840,
      taxableValue: 800,
      totalTax: 40,
      components: { CGST: 20, SGST: 20 },
    });
  });

  it('QA-F1 RCP-5: a split-tender return counts as one credit note (the other refund carries none)', () => {
    const p5 = priceOrder({
      lines: [{ id: 'a', name: 'A', amount: 1000, taxRate: 5 }],
      tax: GST_INTRA,
    });
    const row = (
      id: string,
      amount: number,
      cn: number,
      number: string | null,
    ) => ({
      id,
      amount,
      creditNoteAmount: cn,
      creditNoteNumber: number,
      creditNoteTaxable: cn > 0 ? 1000 : 0,
      creditNoteTax: cn > 0 ? 50 : 0,
      refundedAt: new Date('2026-10-12T08:00:00Z'),
      payment: {
        order: { id: 'o', orderNumber: 'O', invoiceNumber: 'I', pricing: p5 },
      },
    });
    const summary = summariseCreditNotes(
      [row('r1', 700, 1050, 'INV2627/C000013'), row('r2', 350, 0, null)],
      'Asia/Kolkata',
    );
    expect(summary.count).toBe(1);
    expect(summary.notes.map((n) => n.creditNoteNumber)).toEqual([
      'INV2627/C000013',
    ]);
    expect(summary).toMatchObject({
      value: 1050,
      taxableValue: 1000,
      totalTax: 50,
    });
  });

  it('dates the credit note in the business timezone', () => {
    // 19:00 UTC on 31 Oct is 00:30 IST on 1 Nov.
    const note = creditNoteFor(
      refund(100, '2026-10-31T19:00:00Z'),
      'Asia/Kolkata',
    )!;
    expect(note.refundDate).toBe('2026-11-01');
  });

  it('net = invoices − credit notes; more credited than invoiced is carried forward, unclamped', () => {
    const cn = summariseCreditNotes(
      [refund(1039.5, '2026-10-12T08:00:00Z')],
      'Asia/Kolkata',
    );
    const ret = build([], { creditNotes: cn });
    expect(ret.net).toMatchObject({ taxableValue: -990, totalTax: -49.5 });
    expect(ret.netTaxLiability).toBe(-49.5);
    expect(ret.netTaxLiabilityLabel).toBe('adjustment carried forward');
  });

  it('sums in decimals: 0.1 + 0.2 is 0.3', () => {
    const ret = build([
      invoice({ subtotal: 0.1, taxAmount: 0.01, total: 0.11 }),
      invoice({ subtotal: 0.2, taxAmount: 0.02, total: 0.22 }),
    ]);
    expect(ret.invoices.taxableValue).toBe(0.3);
    expect(ret.invoices.totalTax).toBe(0.03);
    expect(ret.invoices.invoiceValue).toBe(0.33);
  });
});

describe('D10: the invoice financial year is the business’s', () => {
  it('an invoice at 00:10 IST on 1 April 2027 is in FY 2027-28', () => {
    // 18:40 UTC on 31 March = 00:10 IST on 1 April.
    const at = new Date('2027-03-31T18:40:00Z');
    expect(financialYearFor(4, at, 'Asia/Kolkata')).toBe('2027-28');
    expect(financialYearFor(4, at, 'UTC')).toBe('2026-27');
  });

  it('a January financial year is the calendar year in the zone', () => {
    const at = new Date('2026-12-31T19:00:00Z'); // 1 Jan 2027 in IST
    expect(financialYearFor(1, at, 'Asia/Kolkata')).toBe('2027');
  });
});

describe('TAX-2: tax-inclusive (MRP) lines in the return', () => {
  const INCL = withTaxRules(
    { ...GST_INTRA, pricesIncludeTax: true as const },
    '2026-10-10T06:00:00Z',
  );
  // Tag prices: a ₹3,000 blazer less 15% (₹2,550 → 5%), 2 tees at ₹999 (5%),
  // a ₹3,000 jacket (18%) and an alteration priced ex-tax (18% on top).
  const discounted = priceOrder({
    lines: [
      {
        id: 'b',
        name: 'Blazer',
        amount: 3000,
        taxRate: 5,
        taxCode: '620333',
        quantity: 1,
      },
    ],
    discount: { type: 'percentage', value: 15 },
    tax: INCL,
  });
  const mixed = priceOrder({
    lines: [
      {
        id: 't',
        name: 'Tee',
        amount: 1998,
        taxRate: 5,
        taxCode: '6109',
        quantity: 2,
      },
      {
        id: 'j',
        name: 'Jacket',
        amount: 3000,
        taxRate: 5,
        taxCode: '6201',
        quantity: 1,
      },
      {
        id: 'a',
        name: 'Alteration',
        amount: 200,
        taxRate: 18,
        taxCode: '998821',
        taxInclusive: false,
      },
    ],
    tax: INCL,
  });

  it('the invoices charge the tag prices', () => {
    expect(discounted.total).toBe(2550);
    expect(mixed.total).toBe(1998 + 3000 + 236);
  });

  it('rate slabs and HSN rows carry the back-calculated taxable values, and taxable + tax = the invoices', () => {
    const ret = build([invoice(discounted), invoice(mixed)]);
    const items = [
      ...discounted.taxBreakdown.items,
      ...mixed.taxBreakdown.items,
    ];
    const taxable =
      Math.round(items.reduce((s, i) => s + i.taxableValue, 0) * 100) / 100;
    expect(ret.invoices.taxableValue).toBe(taxable);
    expect(
      Math.round((ret.invoices.taxableValue + ret.invoices.totalTax) * 100) /
        100,
    ).toBe(Math.round((discounted.total + mixed.total) * 100) / 100);
    expect(ret.rateSummary.map((r) => r.rate)).toEqual([5, 18]);
    const five = ret.rateSummary.find((r) => r.rate === 5);
    expect(five.taxableValue).toBe(
      Math.round((2428.58 + mixed.taxBreakdown.items[0].taxableValue) * 100) /
        100,
    );
    expect(five.cgst).toBe(five.sgst);
    const jacket = ret.hsnSummary.find((h) => h.hsnCode === '6201');
    expect(jacket).toMatchObject({ rate: 18 });
    expect(
      Math.round((jacket.taxableValue + jacket.totalTax) * 100) / 100,
    ).toBe(3000);
    const alteration = ret.hsnSummary.find((h) => h.hsnCode === '998821');
    expect(alteration).toMatchObject({
      rate: 18,
      taxableValue: 200,
      totalTax: 36,
    });
  });

  it('a credit note on an inclusive invoice is pro rata to its back-calculated value', () => {
    expect(orderTaxableValue(discounted).toNumber()).toBe(2428.58);
  });
});

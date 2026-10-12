import { lineTaxInfo, operatorPaysTax, priceOrder } from './order-pricing';
import { buildGstReturn, type InvoiceForReturn } from './gst-return';
import { summariseCreditNotes } from './credit-notes';

/**
 * AG-02 / AG-04: an app (Swiggy/Zomato) order under section 9(5). The
 * pricing engine charges it no GST on every price and re-price, and the
 * GST return keeps it out of the restaurant's own invoices (B2B/B2C, rate
 * slabs, HSN, net liability) and reports it in GSTR-1 Table 14(b), per
 * operator GSTIN, net of the period's refunds. CA to confirm the treatment.
 */

const GST = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '29',
  placeOfSupply: '29',
};
const ECOM = { ...GST, orderTaxRegime: 'ecom_9_5' as const };

const lines = [
  { id: 'l1', name: 'Biryani', amount: 400, taxRate: 0, taxCode: '996331' },
  { id: 'l2', name: 'Raita', amount: 100, taxRate: 0 },
];

describe('pricing an app order (s.9(5))', () => {
  it('charges no tax, with no breakdown, and keeps the context for re-prices', () => {
    const priced = priceOrder({ lines, tax: ECOM });
    expect(priced).toMatchObject({
      subtotal: 500,
      taxAmount: 0,
      taxRate: 0,
      total: 500,
    });
    expect(priced.taxBreakdown).toBeUndefined();
    expect(operatorPaysTax(priced.taxContext)).toBe(true);
  });

  it('even a line still carrying a rate is not taxed (a re-price can never add GST)', () => {
    const priced = priceOrder({
      lines: [{ id: 'l1', name: 'Biryani', amount: 400, taxRate: 5 }],
      discount: { type: 'fixed', value: 40 },
      tax: ECOM,
    });
    expect(priced).toMatchObject({
      discountAmount: 40,
      taxAmount: 0,
      total: 360,
    });
  });

  it('new lines on the 9(5) context are rated 0, their HSN/SAC kept', () => {
    expect(
      lineTaxInfo(
        ECOM,
        { taxCode: '996331', customTaxRate: 5 },
        {
          regimeDefaultRate: 5,
          flatRate: 5,
        },
      ),
    ).toEqual({ taxRate: 0, taxCode: '996331' });
    expect(
      lineTaxInfo({ mode: 'flat', orderTaxRegime: 'ecom_9_5' }, undefined, {
        regimeDefaultRate: 0,
        flatRate: 5,
      }),
    ).toEqual({ taxRate: 0 });
  });

  it('the same lines on the regular context are taxed as usual', () => {
    const priced = priceOrder({
      lines: lines.map((l) => ({ ...l, taxRate: 5 })),
      tax: GST,
    });
    expect(priced.taxAmount).toBe(25);
    expect(operatorPaysTax(priced.taxContext)).toBe(false);
  });
});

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
    items: [{ id: 'l1', quantity: 1 }],
    ...extra,
  };
}

describe('the GST return with app orders (GSTR-1 Table 14(b))', () => {
  const regular = invoice(
    priceOrder({
      lines: [
        {
          id: 'l1',
          name: 'Thali',
          amount: 1000,
          taxRate: 5,
          taxCode: '996331',
        },
      ],
      tax: GST,
    }),
  );
  const swiggy1 = invoice(priceOrder({ lines, tax: ECOM }), {
    invoiceNumber: null,
    taxRegime: 'ecom_9_5',
    channel: 'swiggy',
  });
  const swiggy2 = invoice(
    priceOrder({ lines, discount: { type: 'fixed', value: 50 }, tax: ECOM }),
    { invoiceNumber: null, taxRegime: 'ecom_9_5', channel: 'swiggy' },
  );
  const zomato = invoice(priceOrder({ lines, tax: ECOM }), {
    invoiceNumber: null,
    taxRegime: 'ecom_9_5',
    channel: 'zomato',
  });
  // A ₹100 refund of a Swiggy order in the period.
  const swiggyRefund = summariseCreditNotes([
    {
      id: 'rf-1',
      amount: 100,
      creditNoteAmount: 100,
      refundedAt: new Date('2026-10-11T06:00:00Z'),
      payment: {
        order: {
          id: swiggy1.id,
          orderNumber: swiggy1.orderNumber,
          invoiceNumber: null,
          pricing: swiggy1.pricing,
          channel: 'swiggy',
        },
      },
    },
  ]);

  const ret = buildGstReturn({
    invoices: [regular, swiggy1, swiggy2, zomato],
    creditNotes: summariseCreditNotes([]),
    ecoCreditNotes: swiggyRefund,
    operatorGstins: new Map([
      ['swiggy', '29AABCB1234C1Z5'],
      ['zomato', null],
    ]),
    buyers: new Map(),
    timeZone: 'Asia/Kolkata',
    placeOfSupply: '29',
  });

  it("keeps app orders out of the restaurant's invoices, B2C, rate slabs and HSN", () => {
    expect(ret.invoices).toMatchObject({
      invoiceCount: 1,
      taxableValue: 1000,
      totalTax: 50,
      invoiceValue: 1050,
    });
    expect(ret.supplies.b2cSmall).toMatchObject({
      invoiceCount: 1,
      taxableValue: 1000,
    });
    expect(ret.rateSummary).toEqual([
      expect.objectContaining({ rate: 5, invoiceCount: 1, taxableValue: 1000 }),
    ]);
    expect(ret.hsnSummary).toHaveLength(1);
    expect(ret.hsnSummary[0]).toMatchObject({
      taxableValue: 1000,
      quantity: 1,
    });
    expect(ret.netTaxLiability).toBe(50);
    // An app refund is not a GST credit note.
    expect(ret.creditNotes.count).toBe(0);
  });

  it('reports them in Table 14(b), one row per operator, net of refunds', () => {
    expect(ret.ecoSupplies.rows).toEqual([
      {
        channel: 'swiggy',
        operator: 'Swiggy',
        operatorGstin: '29AABCB1234C1Z5',
        orderCount: 2,
        supplyValue: 950,
        returnsValue: 100,
        netValue: 850,
      },
      {
        channel: 'zomato',
        operator: 'Zomato',
        operatorGstin: null,
        orderCount: 1,
        supplyValue: 500,
        returnsValue: 0,
        netValue: 500,
      },
    ]);
    expect(ret.ecoSupplies).toMatchObject({
      orderCount: 3,
      netValue: 1350,
      missingOperatorGstin: true,
    });
  });

  it('a cancelled line refunded to the app is not subtracted twice', () => {
    // ₹500 app order, a ₹200 line cancelled: the order re-prices to ₹300 and
    // the ₹200 goes back to the app as an overpayment (creditNoteAmount 0).
    const after = invoice(
      priceOrder({
        lines: [{ id: 'l1', name: 'Biryani', amount: 300, taxRate: 0 }],
        tax: ECOM,
      }),
      { invoiceNumber: null, taxRegime: 'ecom_9_5', channel: 'swiggy' },
    );
    const overpayment = summariseCreditNotes([
      {
        id: 'rf-over',
        amount: 200,
        creditNoteAmount: 0,
        refundedAt: new Date('2026-10-11T06:00:00Z'),
        payment: {
          order: {
            id: after.id,
            orderNumber: after.orderNumber,
            invoiceNumber: null,
            pricing: after.pricing,
            channel: 'swiggy',
          },
        },
      },
    ]);
    const r = buildGstReturn({
      invoices: [after],
      creditNotes: summariseCreditNotes([]),
      ecoCreditNotes: overpayment,
      buyers: new Map(),
      timeZone: 'Asia/Kolkata',
      placeOfSupply: '29',
    });
    expect(r.ecoSupplies.rows).toEqual([
      expect.objectContaining({
        channel: 'swiggy',
        supplyValue: 300,
        returnsValue: 0,
        netValue: 300,
      }),
    ]);
  });

  it('a period with no app orders has an empty Table 14(b)', () => {
    const plain = buildGstReturn({
      invoices: [regular],
      creditNotes: summariseCreditNotes([]),
      buyers: new Map(),
      timeZone: 'Asia/Kolkata',
      placeOfSupply: '29',
    });
    expect(plain.ecoSupplies).toEqual({
      rows: [],
      orderCount: 0,
      netValue: 0,
      missingOperatorGstin: false,
    });
  });
});

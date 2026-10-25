import Ajv from 'ajv';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import {
  DELIVERY_FEE_TAX_LINE_ID,
  EINVOICE_SCHEMA_VERSION,
  gstinCheckCharacter,
} from '@ocopus/domain';
import { creditNoteFor } from '../../utils/credit-notes';
import { nicEinvoiceSchema } from './schema/nic-schema';
import {
  buildIrpDocument,
  creditNoteLines,
  invoiceLines,
  invoiceOtherCharges,
  irpDate,
  irpHsn,
  type IrpDocument,
  type IrpDocumentInput,
  type IrpParty,
} from './irp-payload';

/**
 * RX-24: the IRP bulk document Luna writes. Money: the payload's totals are
 * the invoice's to the paisa. Shape: every document validates against the
 * vendored NIC schema (INV-01 v1.1).
 */

const gstin = (first14: string) => `${first14}${gstinCheckCharacter(first14)}`;
const SELLER_GSTIN = gstin('27AAPFU0939F1Z');
const BUYER_GSTIN = gstin('27AABCK1234M1Z');
const BUYER_KA = gstin('29AABCK1234M1Z');
const D = (n: number | string) => new Prisma.Decimal(n);

const validate = new Ajv({
  strict: false,
  allErrors: true,
  unicodeRegExp: false,
}).compile(nicEinvoiceSchema());

function expectValid(doc: IrpDocument | null) {
  expect(doc).not.toBeNull();
  const ok = validate(doc);
  if (!ok) throw new Error(JSON.stringify(validate.errors, null, 2));
}

const seller: IrpParty = {
  gstin: SELLER_GSTIN,
  legalName: 'Kapda House Private Limited',
  tradeName: 'Kapda House',
  address1: '12 MG Road',
  location: 'Pune',
  pin: '411001',
  stateCode: '27',
};
const buyer = (g = BUYER_GSTIN): IrpParty => ({
  gstin: g,
  legalName: 'Shree Traders',
  address1: '4 Laxmi Road',
  location: g.startsWith('29') ? 'Bengaluru' : 'Pune',
  pin: g.startsWith('29') ? '560001' : '411002',
  stateCode: g.slice(0, 2),
});

/** A TAX-1/TAX-2 pricing: two shirts at 5 %, one jacket at 18 %, intra-state. */
const intraPricing = {
  subtotal: 3000,
  discountAmount: 100,
  serviceCharge: 0,
  taxAmount: 373.8,
  total: 3273.8,
  taxBreakdown: {
    regime: 'gst_india',
    componentTotals: { CGST: 186.9, SGST: 186.9 },
    totalTax: 373.8,
    rateSummary: [],
    items: [
      {
        itemId: 'l1',
        itemName: 'Cotton shirt',
        taxCode: '6205',
        taxableValue: 1140,
        taxRate: 5,
        components: [
          { name: 'CGST', rate: 2.5, amount: 28.5 },
          { name: 'SGST', rate: 2.5, amount: 28.5 },
        ],
        totalTax: 57,
      },
      {
        itemId: 'l2',
        itemName: 'Jacket',
        taxCode: '620193',
        taxableValue: 1760,
        taxRate: 18,
        components: [
          { name: 'CGST', rate: 9, amount: 158.4 },
          { name: 'SGST', rate: 9, amount: 158.4 },
        ],
        totalTax: 316.8,
      },
    ],
  },
};
const intraItems = [
  { id: 'l1', name: 'Cotton shirt', quantity: 2 },
  { id: 'l2', name: 'Jacket', quantity: 1 },
];

const input = (over: Partial<IrpDocumentInput> = {}): IrpDocumentInput => ({
  docType: 'INV',
  docNumber: 'INV2627/000123',
  docDate: '2026-10-25',
  seller,
  buyer: buyer(),
  lines: invoiceLines(intraPricing, intraItems),
  otherCharges: invoiceOtherCharges(intraPricing),
  value: D(intraPricing.total),
  ...over,
});

describe('buildIrpDocument', () => {
  it('writes an INV-01 v1.1 B2B document that validates against the NIC schema', () => {
    const { document, problems } = buildIrpDocument(input());
    expect(problems).toEqual([]);
    expectValid(document);
    expect(document!.Version).toBe(EINVOICE_SCHEMA_VERSION);
    expect(document!.TranDtls).toEqual({
      TaxSch: 'GST',
      SupTyp: 'B2B',
      RegRev: 'N',
      IgstOnIntra: 'N',
    });
    expect(document!.DocDtls).toEqual({
      Typ: 'INV',
      No: 'INV2627/000123',
      Dt: '25/10/2026',
    });
    expect(document!.BuyerDtls.Pos).toBe('27');
    expect(document!.ItemList[0]).toMatchObject({
      SlNo: '1',
      HsnCd: '6205',
      IsServc: 'N',
      Unit: 'NOS',
      Qty: 2,
      UnitPrice: 570,
      AssAmt: 1140,
      GstRt: 5,
      CgstAmt: 28.5,
      SgstAmt: 28.5,
      IgstAmt: 0,
      TotItemVal: 1197,
    });
  });

  it('totals equal the invoice to the paisa', () => {
    const { document } = buildIrpDocument(input());
    const v = document!.ValDtls;
    expect(v).toEqual({
      AssVal: 2900,
      CgstVal: 186.9,
      SgstVal: 186.9,
      IgstVal: 0,
      CesVal: 0,
      StCesVal: 0,
      Discount: 0,
      OthChrg: 0,
      RndOffAmt: 0,
      TotInvVal: 3273.8,
    });
    const items = document!.ItemList.reduce(
      (s, i) => s.plus(D(i.TotItemVal)),
      D(0),
    );
    expect(items.toNumber()).toBe(3273.8);
  });

  it('never writes the buyer phone or email', () => {
    const { document } = buildIrpDocument(input());
    expect(Object.keys(document!.BuyerDtls).sort()).toEqual(
      ['Addr1', 'Gstin', 'LglNm', 'Loc', 'Pin', 'Pos', 'Stcd'].sort(),
    );
  });

  it('inter-state: IGST, place of supply = the buyer state', () => {
    const pricing = {
      ...intraPricing,
      taxBreakdown: {
        ...intraPricing.taxBreakdown,
        componentTotals: { IGST: 373.8 },
        items: intraPricing.taxBreakdown.items.map((l) => ({
          ...l,
          components: [{ name: 'IGST', rate: l.taxRate, amount: l.totalTax }],
        })),
      },
    };
    const { document, problems } = buildIrpDocument(
      input({
        buyer: buyer(BUYER_KA),
        lines: invoiceLines(pricing, intraItems),
      }),
    );
    expect(problems).toEqual([]);
    expectValid(document);
    expect(document!.BuyerDtls).toMatchObject({ Pos: '29', Stcd: '29' });
    expect(document!.ValDtls).toMatchObject({
      IgstVal: 373.8,
      CgstVal: 0,
      TotInvVal: 3273.8,
    });
  });

  it('an untaxed delivery fee is OthChrg; a taxed one is its own service line', () => {
    const untaxed = { ...intraPricing, deliveryFee: 50, total: 3323.8 };
    const a = buildIrpDocument(
      input({
        lines: invoiceLines(untaxed, intraItems),
        otherCharges: invoiceOtherCharges(untaxed),
        value: D(untaxed.total),
      }),
    );
    expectValid(a.document);
    expect(a.document!.ValDtls).toMatchObject({
      OthChrg: 50,
      RndOffAmt: 0,
      TotInvVal: 3323.8,
    });

    const taxed = {
      ...intraPricing,
      deliveryFee: 50,
      deliveryFeeTaxed: true,
      total: 3326.3,
      taxBreakdown: {
        ...intraPricing.taxBreakdown,
        items: [
          ...intraPricing.taxBreakdown.items,
          {
            itemId: DELIVERY_FEE_TAX_LINE_ID,
            itemName: 'Delivery charge',
            taxCode: '996813',
            taxableValue: 50,
            taxRate: 5,
            components: [
              { name: 'CGST', amount: 1.25 },
              { name: 'SGST', amount: 1.25 },
            ],
            totalTax: 2.5,
          },
        ],
      },
    };
    const b = buildIrpDocument(
      input({
        lines: invoiceLines(taxed, intraItems),
        otherCharges: invoiceOtherCharges(taxed),
        value: D(taxed.total),
      }),
    );
    expectValid(b.document);
    const fee = b.document!.ItemList[2];
    expect(fee).toMatchObject({
      HsnCd: '996813',
      IsServc: 'Y',
      Qty: 1,
      AssAmt: 50,
    });
    expect(fee.Unit).toBeUndefined();
    expect(b.document!.ValDtls).toMatchObject({
      OthChrg: 0,
      TotInvVal: 3326.3,
    });
  });

  it('a paisa of rounding goes to RndOffAmt; a gap over a rupee holds the document back', () => {
    const near = buildIrpDocument(input({ value: D('3273.81') }));
    expect(near.document!.ValDtls.RndOffAmt).toBe(0.01);
    expect(near.document!.ValDtls.TotInvVal).toBe(3273.81);
    const off = buildIrpDocument(input({ value: D(3200) }));
    expect(off.document).toBeNull();
    expect(off.problems).toContain('totals_mismatch');
  });

  it('reports what blocks the file: addresses, PINs, HSN, number format, no lines', () => {
    const r = buildIrpDocument(
      input({
        docNumber: '0INV/1',
        seller: { ...seller, address1: null, pin: '41100' },
        buyer: { ...buyer(), legalName: 'AB', location: null, pin: null },
        lines: invoiceLines(
          {
            ...intraPricing,
            taxBreakdown: {
              ...intraPricing.taxBreakdown,
              items: [{ ...intraPricing.taxBreakdown.items[0], taxCode: '' }],
            },
          },
          intraItems,
        ),
      }),
    );
    expect(r.document).toBeNull();
    expect(r.problems.sort()).toEqual(
      [
        'buyer_address',
        'buyer_name',
        'buyer_pin',
        'doc_number_format',
        'hsn_missing',
        'seller_address',
        'seller_pin',
        'totals_mismatch',
      ].sort(),
    );
    expect(buildIrpDocument(input({ lines: [] })).problems).toContain(
      'no_lines',
    );
  });

  it('a line with no HSN takes the business default (SAC 996331 for food service)', () => {
    const pricing = {
      ...intraPricing,
      taxBreakdown: {
        ...intraPricing.taxBreakdown,
        items: intraPricing.taxBreakdown.items.map((l) => ({
          ...l,
          taxCode: undefined,
        })),
      },
    };
    const lines = invoiceLines(pricing, intraItems, '996331');
    expect(lines.map((l) => l.hsn)).toEqual(['996331', '996331']);
    const { document } = buildIrpDocument(input({ lines }));
    expectValid(document);
    expect(document!.ItemList[0]).toMatchObject({ IsServc: 'Y' });
  });

  it('random invoices: always valid, always the invoice value to the paisa', () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let n = 0; n < 200; n++) {
      const count = 1 + Math.floor(rnd() * 6);
      const items: object[] = [];
      const orderItems: object[] = [];
      let taxable = D(0);
      let tax = D(0);
      for (let i = 0; i < count; i++) {
        const value = D(Math.round(rnd() * 500000) / 100);
        const rate = [0, 5, 12, 18, 28][Math.floor(rnd() * 5)];
        const half = value.times(rate).dividedBy(200).toDecimalPlaces(2);
        items.push({
          itemId: `i${i}`,
          itemName: `Item ${i}`,
          taxCode: '6109',
          taxableValue: value.toNumber(),
          taxRate: rate,
          components: [
            { name: 'CGST', amount: half.toNumber() },
            { name: 'SGST', amount: half.toNumber() },
          ],
          totalTax: half.times(2).toNumber(),
        });
        orderItems.push({ id: `i${i}`, quantity: 1 + Math.floor(rnd() * 4) });
        taxable = taxable.plus(value);
        tax = tax.plus(half.times(2));
      }
      const total = taxable.plus(tax);
      const pricing = { total: total.toNumber(), taxBreakdown: { items } };
      const { document, problems } = buildIrpDocument(
        input({ lines: invoiceLines(pricing, orderItems), value: total }),
      );
      expect(problems).toEqual([]);
      expectValid(document);
      expect(document!.ValDtls.TotInvVal).toBe(total.toNumber());
      expect(document!.ValDtls.RndOffAmt).toBe(0);
      expect(
        D(document!.ValDtls.AssVal)
          .plus(document!.ValDtls.CgstVal)
          .plus(document!.ValDtls.SgstVal)
          .toNumber(),
      ).toBe(total.toNumber());
    }
  });
});

describe('credit notes (CRN)', () => {
  const order = {
    id: 'o1',
    orderNumber: 'ORD-1',
    invoiceNumber: 'INV2627/000123',
    pricing: intraPricing,
  };

  it('a pro-rata note: lines scaled to the note, adding up to it exactly, with the original invoice', () => {
    const note = creditNoteFor(
      {
        id: 'r1',
        amount: 1000,
        refundedAt: new Date('2026-10-26T06:00:00Z'),
        payment: { order },
      },
      'Asia/Kolkata',
    )!;
    const lines = creditNoteLines(invoiceLines(intraPricing, intraItems), note);
    const { document, problems } = buildIrpDocument(
      input({
        docType: 'CRN',
        docNumber: 'INV2627/C000004',
        docDate: note.refundDate,
        lines,
        otherCharges: D(0),
        value: D(note.value),
        precedingInvoice: { number: 'INV2627/000123', date: '2026-10-25' },
      }),
    );
    expect(problems).toEqual([]);
    expectValid(document);
    expect(document!.DocDtls).toMatchObject({ Typ: 'CRN', Dt: '26/10/2026' });
    expect(document!.RefDtls).toEqual({
      PrecDocDtls: [{ InvNo: 'INV2627/000123', InvDt: '25/10/2026' }],
    });
    const v = document!.ValDtls;
    expect(v.AssVal).toBe(note.taxableValue);
    expect(D(v.CgstVal).plus(v.SgstVal).toNumber()).toBe(note.totalTax);
    expect(v.TotInvVal).toBe(1000);
    expect(Math.abs(v.RndOffAmt)).toBeLessThanOrEqual(0.01);
  });

  const lineReturn = (amount: number, taxable: number, tax: number) =>
    creditNoteFor(
      {
        id: 'r2',
        amount,
        creditNoteTaxable: taxable,
        creditNoteTax: tax,
        refundedAt: new Date('2026-10-26T06:00:00Z'),
        payment: { order },
      },
      'Asia/Kolkata',
    )!;
  const crn = (lines: IrpDocumentInput['lines'], value: number) =>
    buildIrpDocument(
      input({
        docType: 'CRN',
        docNumber: 'INV2627/C000005',
        lines,
        otherCharges: D(0),
        value: D(value),
        precedingInvoice: { number: 'INV2627/000123', date: '2026-10-25' },
      }),
    );
  /** Every item's heads match its own rate (the IRP's per-item check). */
  const ratesHold = (doc: IrpDocument) => {
    for (const i of doc.ItemList) {
      const expected = D(i.AssAmt).times(i.GstRt).dividedBy(100);
      const tax = D(i.CgstAmt).plus(i.SgstAmt).plus(i.IgstAmt);
      expect(tax.minus(expected).abs().toNumber()).toBeLessThanOrEqual(0.02);
    }
  };

  it('a line return credits only the returned lines, at the returned quantity', () => {
    const note = lineReturn(1197, 1140, 57);
    const lines = creditNoteLines(
      invoiceLines(intraPricing, intraItems),
      note,
      [{ orderLineId: 'l1', quantity: 2, lineQuantity: 2 }],
    );
    expect(lines.map((l) => [l.itemId, l.quantity])).toEqual([['l1', 2]]);
    const { document } = crn(lines, note.value);
    expectValid(document);
    expect(document!.ValDtls).toMatchObject({
      AssVal: 1140,
      CgstVal: 28.5,
      SgstVal: 28.5,
      TotInvVal: 1197,
      RndOffAmt: 0,
    });
    ratesHold(document!);
  });

  it('mixed rates: returning the 18 % jacket never credits the 5 % shirt', () => {
    const note = lineReturn(2076.8, 1760, 316.8);
    const lines = creditNoteLines(
      invoiceLines(intraPricing, intraItems),
      note,
      [{ orderLineId: 'l2', quantity: 1, lineQuantity: 1 }],
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ itemId: 'l2', rate: 18, quantity: 1 });
    const { document } = crn(lines, note.value);
    expectValid(document);
    expect(document!.ItemList[0]).toMatchObject({
      GstRt: 18,
      AssAmt: 1760,
      CgstAmt: 158.4,
      SgstAmt: 158.4,
    });
    ratesHold(document!);
  });

  it('one of two units returned: half the line, quantity 1', () => {
    const note = lineReturn(598.5, 570, 28.5);
    const lines = creditNoteLines(
      invoiceLines(intraPricing, intraItems),
      note,
      [{ orderLineId: 'l1', quantity: 1, lineQuantity: 2 }],
    );
    expect(lines[0]).toMatchObject({ quantity: 1 });
    const { document } = crn(lines, note.value);
    expectValid(document);
    expect(document!.ItemList[0]).toMatchObject({
      Qty: 1,
      AssAmt: 570,
      UnitPrice: 570,
    });
    ratesHold(document!);
  });

  it('a line return whose lines are not on the invoice gives no lines (held back)', () => {
    const note = lineReturn(1197, 1140, 57);
    expect(
      creditNoteLines(invoiceLines(intraPricing, intraItems), note, [
        { orderLineId: 'gone', quantity: 1, lineQuantity: 1 },
      ]),
    ).toEqual([]);
  });

  it('a pro-rata note keeps every line at its own rate', () => {
    const note = creditNoteFor(
      {
        id: 'r3',
        amount: 1592.2,
        refundedAt: new Date('2026-10-26T06:00:00Z'),
        payment: { order },
      },
      'Asia/Kolkata',
    )!;
    const lines = creditNoteLines(invoiceLines(intraPricing, intraItems), note);
    const { document } = crn(lines, note.value);
    expectValid(document);
    ratesHold(document!);
  });

  it('a pro-rata note on an order with an untaxed delivery fee carries its share as OthChrg', () => {
    const pricing = { ...intraPricing, deliveryFee: 40, total: 3313.8 };
    const withFee = { ...order, pricing };
    const note = creditNoteFor(
      {
        id: 'r4',
        amount: 3313.8,
        refundedAt: new Date('2026-10-26T06:00:00Z'),
        payment: { order: withFee },
      },
      'Asia/Kolkata',
    )!;
    const ratio = D(note.value).dividedBy(pricing.total);
    const { document, problems } = buildIrpDocument(
      input({
        docType: 'CRN',
        docNumber: 'INV2627/C000006',
        lines: creditNoteLines(invoiceLines(pricing, intraItems), note),
        otherCharges: invoiceOtherCharges(pricing)
          .times(ratio)
          .toDecimalPlaces(2),
        value: D(note.value),
        precedingInvoice: { number: 'INV2627/000123', date: '2026-10-25' },
      }),
    );
    expect(problems).toEqual([]);
    expectValid(document);
    expect(document!.ValDtls).toMatchObject({ OthChrg: 40, TotInvVal: 3313.8 });
    expect(Math.abs(document!.ValDtls.RndOffAmt)).toBeLessThanOrEqual(0.01);
  });
});

describe('invoiceOtherCharges', () => {
  it('a fee flagged taxed but with no fee line (0 %) is still outside the taxable value', () => {
    const pricing = {
      ...intraPricing,
      deliveryFee: 60,
      deliveryFeeTaxed: true,
      total: 3333.8,
    };
    expect(invoiceOtherCharges(pricing).toNumber()).toBe(60);
    const { document, problems } = buildIrpDocument(
      input({
        lines: invoiceLines(pricing, intraItems),
        otherCharges: invoiceOtherCharges(pricing),
        value: D(pricing.total),
      }),
    );
    expect(problems).toEqual([]);
    expect(document!.ValDtls).toMatchObject({ OthChrg: 60, TotInvVal: 3333.8 });
  });
});

describe('helpers and the vendored schema', () => {
  it('formats dates and HSN as the IRP wants', () => {
    expect(irpDate('2027-03-31')).toBe('31/03/2027');
    expect(irpHsn('6205')).toBe('6205');
    expect(irpHsn('620520')).toBe('620520');
    expect(irpHsn('62052')).toBeNull();
    expect(irpHsn('0000')).toBeNull();
  });

  it('the vendored source is the NIC v1.1 schema the repair reads', () => {
    const schema = nicEinvoiceSchema() as {
      required: string[];
      properties: Record<
        string,
        { properties?: Record<string, unknown>; type?: string; items?: unknown }
      >;
    };
    expect(schema.required).toEqual([
      'Version',
      'TranDtls',
      'DocDtls',
      'SellerDtls',
      'BuyerDtls',
      'ItemList',
      'ValDtls',
    ]);
    expect(schema.properties.ItemList.type).toBe('array');
    // The repaired schema still refuses what the IRP refuses.
    const good = buildIrpDocument(input()).document!;
    expect(validate(good)).toBe(true);
    expect(
      validate({ ...good, DocDtls: { ...good.DocDtls, No: '0BAD' } }),
    ).toBe(false);
    expect(
      validate({ ...good, DocDtls: { ...good.DocDtls, Dt: '2026-10-25' } }),
    ).toBe(false);
    const { Pos: _pos, ...noPos } = good.BuyerDtls;
    expect(validate({ ...good, BuyerDtls: noPos })).toBe(false);
    expect(
      validate({ ...good, ItemList: [{ ...good.ItemList[0], HsnCd: '12' }] }),
    ).toBe(false);
    expect(Object.keys(schema.properties.DocDtls.properties!)).toEqual([
      'Typ',
      'No',
      'Dt',
    ]);
    // The NIC sample document (placeholder GSTINs aside) has the shape too.
    const sample = JSON.parse(
      readFileSync(
        join(__dirname, 'schema', 'nic-sample-invoice-v1.1.json'),
        'utf8',
      ),
    ) as IrpDocument;
    expect(sample.Version).toBe(EINVOICE_SCHEMA_VERSION);
  });
});

import Ajv from 'ajv';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gstinCheckCharacter } from '@ocopus/domain';
import { priceOrder } from '../utils/order-pricing';
import { buildGstReturn } from '../utils/gst-return';
import {
  creditNoteFor,
  summariseCreditNotes,
  type CreditNoteRow,
} from '../utils/credit-notes';
import type { BuyerForReturn } from '../utils/gst-return';
import {
  GSTR1_FILE_VERSION,
  buildGstr1,
  gstr1Date,
  gstr1Period,
  type Gstr1CreditNote,
  type Gstr1Input,
  type Gstr1Invoice,
  type Gstr1Outlet,
} from './gstr1-builder';
import { buildDocIssue } from './gstr1-doc-issue';

/**
 * RX-26: GSTR-1 per GSTIN. Shape: the file validates against the vendored
 * GSTN save schema v4.1 (the offline tool 3.2.4's). Money: every section
 * adds up to the GST summary to the paisa, two outlets merge into one
 * return, a credit note lands in the month it was issued, and Table 13
 * counts every number (cancelled and gaps included).
 */

const SCHEMA_FILE = join(
  __dirname,
  'schema',
  'gstn-gstr1-save-v4.1-schema.json',
);
const schema = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as object;
const validate = new Ajv({
  strict: false,
  allErrors: true,
  unicodeRegExp: false,
  // `multipleOf: 0.01` over binary floats: 1180.95 / 0.01 is not an exact
  // integer in IEEE 754, so compare the quotient to 9 places (the values
  // are paisa-rounded decimals, as the portal reads them).
  multipleOfPrecision: 9,
}).compile(schema);
const expectValid = (file: unknown) => {
  const ok = validate(file);
  if (!ok) throw new Error(JSON.stringify(validate.errors?.slice(0, 5)));
  expect(ok).toBe(true);
};

const gstin = (first14: string) => `${first14}${gstinCheckCharacter(first14)}`;
const SELLER = gstin('27AAPFU0939F1Z');
const BUYER_MH = gstin('27AABCK1234M1Z');
const BUYER_KA = gstin('29AABCK1234M1Z');
const TZ = 'Asia/Kolkata';

const INTRA = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '27',
  placeOfSupply: '27',
};
const INTER = { ...INTRA, placeOfSupply: '29' };

const shirtAndJacket = (tax = INTRA) =>
  priceOrder({
    lines: [
      { id: 'l1', name: 'Shirt', amount: 999, taxRate: 5, taxCode: '62052000' },
      {
        id: 'l2',
        name: 'Jacket',
        amount: 2501.5,
        taxRate: 18,
        taxCode: '62019300',
      },
    ],
    tax,
  });

let seq = 0;
function invoice(
  pricing: unknown,
  extra: Partial<Gstr1Invoice> = {},
): Gstr1Invoice {
  seq += 1;
  return {
    id: `o-${seq}`,
    orderNumber: `ORD-${seq}`,
    invoiceNumber: `INV2627/${String(seq).padStart(6, '0')}`,
    invoicedAt: new Date('2026-10-10T06:00:00Z'),
    customerId: null,
    pricing,
    items: [
      { id: 'l1', quantity: 1 },
      { id: 'l2', quantity: 1 },
    ],
    ...extra,
  };
}

function creditNote(
  inv: Gstr1Invoice,
  amount: number,
  refundedAt: string,
  number: string,
): Gstr1CreditNote {
  const note = creditNoteFor(
    {
      id: `r-${number}`,
      amount,
      creditNoteNumber: number,
      refundedAt: new Date(refundedAt),
      payment: {
        order: {
          id: inv.id,
          orderNumber: inv.orderNumber,
          invoiceNumber: inv.invoiceNumber,
          pricing: inv.pricing,
        },
      },
    },
    TZ,
  ) as CreditNoteRow;
  return {
    note,
    order: {
      customerId: inv.customerId,
      pricing: inv.pricing,
      items: inv.items,
    },
    returned: null,
  };
}

function outlet(over: Partial<Gstr1Outlet> = {}): Gstr1Outlet {
  return {
    outletId: 'b1',
    timeZone: TZ,
    defaultHsn: null,
    invoices: [],
    creditNotes: [],
    buyers: new Map(),
    operatorGstins: new Map(),
    ecoSupplies: [],
    documents: [],
    ...over,
  };
}

const input = (outlets: Gstr1Outlet[], over: Partial<Gstr1Input> = {}) => ({
  gstin: SELLER,
  period: '2026-10',
  aatoBand: '10cr_plus' as const,
  outlets,
  ...over,
});

/** The GST summary's fold of one outlet's rows (the reconciliation target). */
function summaryOf(o: Gstr1Outlet) {
  return buildGstReturn({
    invoices: o.invoices,
    creditNotes: summariseCreditNotes(
      o.creditNotes.map((c) => ({
        id: c.note.refundId,
        amount: c.note.value,
        creditNoteNumber: c.note.creditNoteNumber,
        refundedAt: new Date(c.note.refundedAt),
        payment: {
          order: {
            id: c.note.orderId,
            orderNumber: c.note.invoiceNumber,
            invoiceNumber: c.note.invoiceNumber,
            pricing: c.order.pricing,
          },
        },
      })),
      TZ,
    ),
    buyers: o.buyers,
    timeZone: TZ,
    placeOfSupply: '27',
  });
}

const buyers = new Map<string, BuyerForReturn>([
  ['c-mh', { name: 'Kumar Traders', gstin: BUYER_MH }],
  ['c-ka', { name: 'Kumar Traders KA', gstin: BUYER_KA }],
]);

describe('RX-26 schema: the vendored GSTN file is the published one', () => {
  it('is GSTR1 Save v4.1 (sha256 of the published CRLF bytes, LF in the repo)', () => {
    const lf = readFileSync(SCHEMA_FILE, 'utf8').replace(/\r\n/g, '\n');
    const crlf = lf.replace(/\n/g, '\r\n');
    expect(createHash('sha256').update(crlf, 'utf8').digest('hex')).toBe(
      'db2c0313b8596a1fe88832202374cf2889595ad8dceb5f4730d3ab2b03543457',
    );
  });
});

describe('RX-26 helpers', () => {
  it('formats the date and the return period as GSTR-1 wants', () => {
    expect(gstr1Date('2026-10-05')).toBe('05-10-2026');
    expect(gstr1Period('2026-04')).toBe('042026');
  });
});

describe('RX-26: a month with B2B, B2CS, B2CL and a credit note', () => {
  const b2bInv = invoice(shirtAndJacket(), { customerId: 'c-mh' });
  const b2bInter = invoice(shirtAndJacket(INTER), { customerId: 'c-ka' });
  const b2cs1 = invoice(shirtAndJacket());
  const b2cs2 = invoice(
    priceOrder({
      lines: [
        {
          id: 'l1',
          name: 'Socks',
          amount: 199.99,
          taxRate: 5,
          taxCode: '61159500',
        },
      ],
      discount: { type: 'fixed', value: 20 },
      tax: INTRA,
    }),
    { items: [{ id: 'l1', quantity: 3 }] },
  );
  const big = invoice(
    priceOrder({
      lines: [
        {
          id: 'l1',
          name: 'Sherwani',
          amount: 150000,
          taxRate: 18,
          taxCode: '62031100',
        },
      ],
      tax: INTER,
    }),
    { items: [{ id: 'l1', quantity: 1 }] },
  );
  const o = outlet({
    invoices: [b2bInv, b2bInter, b2cs1, b2cs2, big],
    creditNotes: [
      creditNote(b2bInv, 500, '2026-10-20T08:00:00Z', 'INV2627/C000001'),
      creditNote(b2cs1, 1000, '2026-10-21T08:00:00Z', 'INV2627/C000002'),
    ],
    buyers,
    documents: [
      { series: 'invoice', number: 'INV2627/000001', cancelled: false },
      { series: 'invoice', number: 'INV2627/000002', cancelled: false },
      { series: 'credit_note', number: 'INV2627/C000001', cancelled: false },
    ],
  });
  const r = buildGstr1(input([o]));

  it('validates against the GSTN save schema v4.1', () => {
    expectValid(r.file);
    // Buyer GSTINs only: never a buyer's name; none outside the file.
    expect(JSON.stringify(r.file)).not.toContain('Kumar Traders');
    const { file: _file, ...rest } = r;
    expect(JSON.stringify(rest)).not.toContain(BUYER_MH);
    expect(JSON.stringify(rest)).not.toContain(BUYER_KA);
    expect(r.file).toMatchObject({
      gstin: SELLER,
      fp: '102026',
      version: GSTR1_FILE_VERSION,
      hash: 'hash',
    });
  });

  it('B2B: per buyer GSTIN, items per rate, intra CGST/SGST and inter IGST with the buyer state as POS', () => {
    const b2b = r.file.b2b!;
    expect(b2b.map((e) => e.ctin)).toEqual([BUYER_MH, BUYER_KA].sort());
    const mh = b2b.find((e) => e.ctin === BUYER_MH)!.inv[0];
    expect(mh).toMatchObject({
      pos: '27',
      rchrg: 'N',
      inv_typ: 'R',
      idt: '10-10-2026',
    });
    expect(
      (mh.itms as Array<{ itm_det: { rt: number } }>).map((i) => i.itm_det.rt),
    ).toEqual([5, 18]);
    const ka = b2b.find((e) => e.ctin === BUYER_KA)!.inv[0];
    expect(ka.pos).toBe('29');
    expect((ka.itms as Array<{ itm_det: object }>)[0].itm_det).toHaveProperty(
      'iamt',
    );
  });

  it('B2CL: an inter-state B2C invoice above ₹1 lakh, with its POS flagged as unknown', () => {
    expect(r.file.b2cl).toHaveLength(1);
    expect(
      r.problems.find((p) => p.code === 'place_of_supply_unknown'),
    ).toMatchObject({
      blocking: true,
      examples: [big.invoiceNumber],
    });
  });

  it('CDNR for the B2B note; the B2CS note reduces its B2CS rows in its own month', () => {
    expect(r.file.cdnr![0].ctin).toBe(BUYER_MH);
    expect(r.file.cdnr![0].nt[0]).toMatchObject({
      ntty: 'C',
      nt_num: 'INV2627/C000001',
      nt_dt: '20-10-2026',
      val: 500,
    });
    const b2cs = r.sections.find((s) => s.section === 'b2cs')!;
    const gross = summaryOf(o).supplies.b2cSmall.taxableValue;
    const cnB2cs = o.creditNotes[1].note.taxableValue;
    expect(b2cs.taxableValue).toBeCloseTo(gross - cnB2cs, 2);
  });

  it('reconciles with the GST summary to the paisa (invoices, credit notes, net)', () => {
    const s = summaryOf(o);
    expect(r.invoices).toMatchObject({
      count: s.invoices.invoiceCount,
      taxableValue: s.invoices.taxableValue,
      igst: s.invoices.igst,
      cgst: s.invoices.cgst,
      sgst: s.invoices.sgst,
      totalTax: s.invoices.totalTax,
    });
    expect(r.creditNotes.taxableValue).toBe(s.creditNotes.taxableValue);
    expect(r.creditNotes.totalTax).toBe(s.creditNotes.totalTax);
    expect(r.net).toMatchObject({
      taxableValue: s.net.taxableValue,
      igst: s.net.igst,
      cgst: s.net.cgst,
      totalTax: s.net.totalTax,
    });
    // Section sums from the file itself.
    const sum = (rows: Array<{ itms: unknown }>, key: 'txval') =>
      rows.reduce(
        (t, inv) =>
          t +
          (inv.itms as Array<{ itm_det: Record<string, number> }>).reduce(
            (u, i) => u + i.itm_det[key],
            0,
          ),
        0,
      );
    const b2bTx = sum(r.file.b2b!.flatMap((e) => e.inv) as never, 'txval');
    expect(b2bTx).toBeCloseTo(s.supplies.b2b.taxableValue, 2);
  });

  it('Table 12: B2B and B2C tabs net of credit notes, together equal the net', () => {
    const hb = r.sections.find((s) => s.section === 'hsn_b2b')!;
    const hc = r.sections.find((s) => s.section === 'hsn_b2c')!;
    expect(hb.taxableValue + hc.taxableValue).toBeCloseTo(
      r.net.taxableValue,
      2,
    );
    expect(hb.totalTax + hc.totalTax).toBeCloseTo(r.net.totalTax, 2);
    // A pro-rata credit note returns value, not units.
    const socks = r.file.hsn!.hsn_b2c!.find((h) => h.hsn_sc === '61159500')!;
    expect(socks).toMatchObject({ uqc: 'NOS', qty: 3, rt: 5 });
  });
});

describe('RX-26: two outlets on one GSTIN make one return', () => {
  const a = invoice(shirtAndJacket(), { customerId: 'c-mh' });
  const b = invoice(shirtAndJacket(), { customerId: 'c-mh' });
  const c = invoice(shirtAndJacket());
  const outletA = outlet({
    outletId: 'a',
    invoices: [a],
    buyers,
    documents: [
      { series: 'invoice', number: 'AND2627/000001', cancelled: false },
    ],
  });
  const outletB = outlet({
    outletId: 'b',
    invoices: [b, c],
    buyers,
    documents: [
      { series: 'invoice', number: 'PUN2627/000001', cancelled: false },
      { series: 'invoice', number: 'PUN2627/000002', cancelled: false },
    ],
  });
  const r = buildGstr1(input([outletA, outletB]));

  it('merges both outlets’ invoices to one buyer under one ctin', () => {
    expectValid(r.file);
    expect(r.file.b2b).toHaveLength(1);
    expect(r.file.b2b![0].inv).toHaveLength(2);
    expect(r.invoices.count).toBe(3);
  });

  it('equals the sum of the two outlets’ GST summaries', () => {
    const sa = summaryOf(outletA);
    const sb = summaryOf(outletB);
    expect(r.net.taxableValue).toBeCloseTo(
      sa.net.taxableValue + sb.net.taxableValue,
      2,
    );
    expect(r.net.totalTax).toBeCloseTo(sa.net.totalTax + sb.net.totalTax, 2);
  });

  it('Table 13 has one row per outlet prefix', () => {
    expect(r.file.doc_issue!.doc_det).toEqual([
      {
        doc_num: 1,
        doc_typ: 'Invoices for outward supply',
        docs: [
          {
            num: 1,
            from: 'AND2627/000001',
            to: 'AND2627/000001',
            totnum: 1,
            cancel: 0,
            net_issue: 1,
          },
          {
            num: 2,
            from: 'PUN2627/000001',
            to: 'PUN2627/000002',
            totnum: 2,
            cancel: 0,
            net_issue: 2,
          },
        ],
      },
    ]);
  });
});

describe('RX-26: a credit note is reported in the month it is issued', () => {
  const sept = invoice(shirtAndJacket(), {
    customerId: 'c-mh',
    invoicedAt: new Date('2026-09-28T06:00:00Z'),
  });
  // The service loads October's notes by refund date; September's invoice
  // is not in October's invoices.
  const o = outlet({
    invoices: [],
    creditNotes: [
      creditNote(sept, 300, '2026-10-02T06:00:00Z', 'INV2627/C000009'),
    ],
    buyers,
  });
  const r = buildGstr1(input([o]));

  it('October has the CDNR note and no invoice; net is negative', () => {
    expectValid(r.file);
    expect(r.file.b2b).toBeUndefined();
    expect(r.file.cdnr![0].nt[0]).toMatchObject({
      nt_dt: '02-10-2026',
      val: 300,
    });
    expect(r.net.taxableValue).toBeLessThan(0);
    expect(r.net.taxableValue).toBe(summaryOf(o).net.taxableValue);
  });
});

describe('RX-26: Table 13 ranges (cancelled and gaps counted)', () => {
  it('counts a cancelled number and a missing one as cancelled; net = standing', () => {
    const { docDet, rows } = buildDocIssue([
      { series: 'invoice', number: 'INV2627/000010', cancelled: false },
      { series: 'invoice', number: 'INV2627/000011', cancelled: true },
      { series: 'invoice', number: 'INV2627/000013', cancelled: false },
      { series: 'credit_note', number: 'INV2627/C000001', cancelled: false },
      {
        series: 'delivery_challan',
        number: 'INV2627/T000004',
        cancelled: false,
      },
    ]);
    expect(docDet[0].docs[0]).toEqual({
      num: 1,
      from: 'INV2627/000010',
      to: 'INV2627/000013',
      totnum: 4,
      cancel: 2,
      net_issue: 2,
    });
    expect(rows[0]).toMatchObject({ missing: 1, cancelled: 2, netIssued: 2 });
    expect(docDet.map((d) => d.doc_num)).toEqual([1, 5, 12]);
  });

  it('keeps a prefix changed mid-month as its own row and a number without a serial alone', () => {
    const { rows } = buildDocIssue([
      { series: 'invoice', number: 'INV2627/000001', cancelled: false },
      { series: 'invoice', number: 'SHP2627/000001', cancelled: false },
      { series: 'invoice', number: 'MANUAL-A', cancelled: true },
    ]);
    expect(rows.map((r) => [r.from, r.total, r.cancelled])).toEqual([
      ['INV2627/000001', 1, 0],
      ['MANUAL-A', 1, 1],
      ['SHP2627/000001', 1, 0],
    ]);
  });

  it('validates in the file', () => {
    const r = buildGstr1(
      input([
        outlet({
          documents: [
            { series: 'invoice', number: 'INV2627/000010', cancelled: true },
            {
              series: 'credit_note',
              number: 'INV2627/C000001',
              cancelled: false,
            },
          ],
        }),
      ]),
    );
    expectValid(r.file);
  });
});

describe('RX-26: HSN digits by AATO, SAC, problems', () => {
  const food = priceOrder({
    lines: [{ id: 'l1', name: 'Thali', amount: 400, taxRate: 5 }],
    tax: INTRA,
  });
  const shortHsn = priceOrder({
    lines: [
      { id: 'l1', name: 'Kurta', amount: 1200, taxRate: 5, taxCode: '6211' },
    ],
    tax: INTRA,
  });

  it('a SAC line is uqc NA with quantity 0 (food service default 996331)', () => {
    const r = buildGstr1(
      input([
        outlet({
          defaultHsn: '996331',
          invoices: [invoice(food, { items: [{ id: 'l1', quantity: 2 }] })],
        }),
      ]),
    );
    expectValid(r.file);
    expect(r.file.hsn!.hsn_b2c![0]).toMatchObject({
      hsn_sc: '996331',
      uqc: 'NA',
      qty: 0,
    });
  });

  it('4 digits are enough under ₹5 cr AATO; above, they are a blocking problem', () => {
    const o = outlet({
      invoices: [invoice(shortHsn, { items: [{ id: 'l1', quantity: 1 }] })],
    });
    expect(buildGstr1(input([o], { aatoBand: 'under_5cr' })).problems).toEqual(
      [],
    );
    const r = buildGstr1(input([o], { aatoBand: '10cr_plus' }));
    expect(r.hsnMinDigits).toBe(6);
    expect(r.problems).toEqual([
      expect.objectContaining({
        code: 'hsn_too_short',
        blocking: true,
        examples: ['6211'],
      }),
    ]);
  });

  it('a line with no HSN is left out of Table 12 and flagged', () => {
    const r = buildGstr1(
      input([
        outlet({
          invoices: [invoice(food, { items: [{ id: 'l1', quantity: 1 }] })],
        }),
      ]),
    );
    expect(r.file.hsn).toBeUndefined();
    expect(r.problems[0]).toMatchObject({
      code: 'hsn_missing',
      examples: ['Thali'],
    });
  });
});

describe('RX-26: Table 14(b) app orders under s.9(5)', () => {
  it('reports the operator GSTIN and net value, never as an invoice', () => {
    const op = gstin('27AAICS1234M1C');
    const r = buildGstr1(
      input([
        outlet({
          operatorGstins: new Map([['swiggy', op]]),
          ecoSupplies: [
            { channel: 'swiggy', value: new Prisma.Decimal(1000) },
            { channel: 'swiggy', value: new Prisma.Decimal(-200.5) },
          ],
        }),
      ]),
    );
    expectValid(r.file);
    expect(r.file.supeco!.paytx).toEqual([
      {
        etin: op,
        suppval: 799.5,
        igst: 0,
        cgst: 0,
        sgst: 0,
        cess: 0,
        flag: 'N',
      },
    ]);
    expect(r.invoices.count).toBe(0);
  });

  it('flags an app with no operator GSTIN', () => {
    const r = buildGstr1(
      input([
        outlet({
          ecoSupplies: [{ channel: 'zomato', value: new Prisma.Decimal(10) }],
        }),
      ]),
    );
    expect(r.file.supeco).toBeUndefined();
    expect(r.problems[0]).toMatchObject({
      code: 'operator_gstin_missing',
      blocking: true,
    });
  });
});

describe('RX-26: the schema check bites', () => {
  it('refuses a B2B invoice without a place of supply or with a 17-character number', () => {
    const r = buildGstr1(
      input([
        outlet({
          invoices: [invoice(shirtAndJacket(), { customerId: 'c-mh' })],
          buyers,
        }),
      ]),
    );
    const bad = JSON.parse(JSON.stringify(r.file));
    delete bad.b2b[0].inv[0].pos;
    expect(validate(bad)).toBe(false);
    const long = JSON.parse(JSON.stringify(r.file));
    long.b2b[0].inv[0].inum = 'INV2627/000000001';
    expect(validate(long)).toBe(false);
  });
});

describe('RX-26: an ORD-4 line return credits only the returned line', () => {
  const inv = invoice(shirtAndJacket(), { customerId: 'c-mh' });
  // Returned the jacket (18 %): the note carries the line's own figures.
  const jacketTaxable = 2501.5;
  const jacketTax = 450.27;
  const note = creditNoteFor(
    {
      id: 'r-lr',
      amount: jacketTaxable + jacketTax,
      creditNoteNumber: 'INV2627/C000020',
      creditNoteTaxable: jacketTaxable,
      creditNoteTax: jacketTax,
      refundedAt: new Date('2026-10-15T06:00:00Z'),
      payment: {
        order: {
          id: inv.id,
          orderNumber: inv.orderNumber,
          invoiceNumber: inv.invoiceNumber,
          pricing: inv.pricing,
        },
      },
    },
    TZ,
  ) as CreditNoteRow;
  const r = buildGstr1(
    input([
      outlet({
        invoices: [inv],
        buyers,
        creditNotes: [
          {
            note,
            order: {
              customerId: 'c-mh',
              pricing: inv.pricing,
              items: inv.items,
            },
            returned: [{ orderLineId: 'l2', quantity: 1, lineQuantity: 1 }],
          },
        ],
      }),
    ]),
  );

  it('the CDNR note is one 18 % item, and Table 12 nets the jacket to zero units', () => {
    expectValid(r.file);
    const itms = r.file.cdnr![0].nt[0].itms as Array<{
      itm_det: { rt: number; txval: number };
    }>;
    expect(itms.map((i) => [i.itm_det.rt, i.itm_det.txval])).toEqual([
      [18, 2501.5],
    ]);
    const jacket = r.file.hsn!.hsn_b2b!.find((h) => h.hsn_sc === '62019300')!;
    expect(jacket).toMatchObject({ qty: 0, txval: 0 });
  });
});

describe('RX-26 review cases', () => {
  const legacy = {
    subtotal: 1000,
    taxRate: 5,
    taxAmount: 50.05,
    total: 1050.05,
  };

  it('a legacy invoice with tax but no split is split CGST/SGST, flagged, and its credit note too', () => {
    const inv = invoice(legacy, { items: [] });
    const o = outlet({
      defaultHsn: '996331',
      invoices: [inv],
      creditNotes: [
        creditNote(inv, 525.03, '2026-10-12T06:00:00Z', 'INV2627/C000030'),
      ],
    });
    const r = buildGstr1(input([o]));
    expectValid(r.file);
    const s = summaryOf(o);
    expect(r.invoices.totalTax).toBe(50.05);
    expect(r.invoices).toMatchObject({ cgst: 25.02, sgst: 25.03 });
    expect(r.net.totalTax).toBe(s.net.totalTax);
    expect(r.net.taxableValue).toBe(s.net.taxableValue);
    expect(r.problems).toEqual([
      expect.objectContaining({
        code: 'tax_split_derived',
        blocking: false,
        count: 2,
      }),
    ]);
  });

  it('a line-return note whose lines aren’t on the invoice falls back to pro-rata, never dropped', () => {
    const inv = invoice(shirtAndJacket(), { customerId: 'c-mh' });
    const note = creditNoteFor(
      {
        id: 'r-orphan',
        amount: 472,
        creditNoteNumber: 'INV2627/C000031',
        creditNoteTaxable: 400,
        creditNoteTax: 72,
        refundedAt: new Date('2026-10-13T06:00:00Z'),
        payment: {
          order: {
            id: inv.id,
            orderNumber: inv.orderNumber,
            invoiceNumber: inv.invoiceNumber,
            pricing: inv.pricing,
          },
        },
      },
      TZ,
    ) as CreditNoteRow;
    const o = outlet({
      invoices: [inv],
      buyers,
      creditNotes: [
        {
          note,
          order: { customerId: 'c-mh', pricing: inv.pricing, items: inv.items },
          returned: [],
        },
      ],
    });
    const r = buildGstr1(input([o]));
    expect(r.creditNotes).toMatchObject({
      count: 1,
      taxableValue: 400,
      totalTax: 72,
    });
    // The note's own figures, as the GST summary counts a line return.
    expect(r.net.taxableValue).toBeCloseTo(r.invoices.taxableValue - 400, 2);
  });

  it('a split-tender return counts its units once in Table 12', () => {
    const inv = invoice(shirtAndJacket(), { customerId: 'c-mh' });
    const mk = (id: string, taxable: number, tax: number) =>
      creditNoteFor(
        {
          id,
          amount: taxable + tax,
          creditNoteNumber: `INV2627/C${id}`,
          creditNoteTaxable: taxable,
          creditNoteTax: tax,
          refundedAt: new Date('2026-10-14T06:00:00Z'),
          payment: {
            order: {
              id: inv.id,
              orderNumber: inv.orderNumber,
              invoiceNumber: inv.invoiceNumber,
              pricing: inv.pricing,
            },
          },
        },
        TZ,
      ) as CreditNoteRow;
    const returned = [{ orderLineId: 'l2', quantity: 1, lineQuantity: 1 }];
    const order = {
      customerId: 'c-mh',
      pricing: inv.pricing,
      items: inv.items,
    };
    const r = buildGstr1(
      input([
        outlet({
          invoices: [inv],
          buyers,
          creditNotes: [
            { note: mk('000041', 1500, 270), order, returned },
            {
              note: mk('000042', 1001.5, 180.27),
              order,
              returned,
              countsQuantity: false,
            },
          ],
        }),
      ]),
    );
    const jacket = r.file.hsn!.hsn_b2b!.find((h) => h.hsn_sc === '62019300');
    // 1 sold − 1 returned (not − 2); the value nets out (a paisa of head
    // rounding between the two notes' CGST/SGST may remain).
    expect(jacket).toMatchObject({ qty: 0, txval: 0 });
  });

  it('CDNUR for a note against a B2CL invoice; an inter-state B2CS note nets the INTER row', () => {
    const big = invoice(
      priceOrder({
        lines: [
          {
            id: 'l1',
            name: 'Sherwani',
            amount: 150000,
            taxRate: 18,
            taxCode: '62031100',
          },
        ],
        tax: INTER,
      }),
      { items: [{ id: 'l1', quantity: 1 }] },
    );
    const small = invoice(shirtAndJacket(INTER));
    const o = outlet({
      invoices: [big, small],
      creditNotes: [
        creditNote(big, 17700, '2026-10-15T06:00:00Z', 'INV2627/C000050'),
        creditNote(small, 100, '2026-10-15T06:00:00Z', 'INV2627/C000051'),
      ],
    });
    const r = buildGstr1(input([o]));
    expectValid(r.file);
    expect(r.file.cdnur).toEqual([
      expect.objectContaining({ typ: 'B2CL', ntty: 'C', val: 17700 }),
    ]);
    const inter = r.file.b2cs!.filter((x) => x.sply_ty === 'INTER');
    expect(inter.length).toBeGreaterThan(0);
    expect(r.net.taxableValue).toBe(summaryOf(o).net.taxableValue);
    expect(r.net.igst).toBe(summaryOf(o).net.igst);
  });

  it('UTGST is reported as samt; total tax reconciles', () => {
    const utgst = {
      subtotal: 1000,
      taxAmount: 50,
      total: 1050,
      taxBreakdown: {
        regime: 'gst_india',
        componentTotals: { CGST: 25, UTGST: 25 },
        totalTax: 50,
        rateSummary: [],
        items: [
          {
            itemId: 'l1',
            itemName: 'Shirt',
            taxCode: '620520',
            taxableValue: 1000,
            taxRate: 5,
            components: [
              { name: 'CGST', rate: 2.5, amount: 25 },
              { name: 'UTGST', rate: 2.5, amount: 25 },
            ],
            totalTax: 50,
          },
        ],
      },
    };
    const o = outlet({
      invoices: [invoice(utgst, { items: [{ id: 'l1', quantity: 1 }] })],
    });
    const r = buildGstr1(input([o]));
    expectValid(r.file);
    expect(r.file.b2cs![0]).toMatchObject({ camt: 25, samt: 25 });
    expect(r.net.totalTax).toBe(summaryOf(o).net.totalTax);
  });

  it('flags a B2B invoice dated after the period (offline sale invoiced at sync) and a number two outlets share', () => {
    const late = invoice(shirtAndJacket(), {
      customerId: 'c-mh',
      invoicedAt: new Date('2026-11-01T04:00:00Z'),
    });
    const dupA = invoice(shirtAndJacket(), { invoiceNumber: 'INV2627/000777' });
    const dupB = invoice(shirtAndJacket(), { invoiceNumber: 'INV2627/000777' });
    const r = buildGstr1(
      input([
        outlet({ outletId: 'a', invoices: [late, dupA], buyers }),
        outlet({ outletId: 'b', invoices: [dupB] }),
      ]),
    );
    const codes = r.problems.map((x) => [x.code, x.blocking]);
    expect(codes).toEqual(
      expect.arrayContaining([
        ['invoice_date_outside_period', true],
        ['number_duplicate', true],
      ]),
    );
  });

  it('a B2B invoice and note with an IRN carry irn / irngendate / srctyp and still validate', () => {
    const ack = new Date('2026-10-10T09:00:00Z');
    const irn = 'a'.repeat(64);
    const inv = invoice(shirtAndJacket(), {
      customerId: 'c-mh',
      einvoice: { irn, ackDate: ack },
    });
    const cn = creditNote(inv, 200, '2026-10-16T06:00:00Z', 'INV2627/C000060');
    cn.einvoice = {
      irn: 'b'.repeat(64),
      ackDate: new Date('2026-10-16T07:00:00Z'),
    };
    const r = buildGstr1(
      input([outlet({ invoices: [inv], creditNotes: [cn], buyers })]),
    );
    expectValid(r.file);
    expect(r.file.b2b![0].inv[0]).toMatchObject({
      irn,
      irngendate: '10-10-2026',
      srctyp: 'e-Invoice',
    });
    expect(r.file.cdnr![0].nt[0]).toMatchObject({ irngendate: '16-10-2026' });
  });
});

describe('RX-11: transfer invoices to the entity’s other GSTIN', () => {
  const OWN_GJ = gstin('24AAPFU0939F1Z');
  const D = (v: string) => new Prisma.Decimal(v);
  const line = (taxable: string, igst: string, qty: number) => ({
    itemId: `t-${taxable}`,
    name: 'Kurta',
    hsn: '62044200',
    quantity: qty,
    taxableValue: D(taxable),
    rate: 5,
    cgst: D('0'),
    sgst: D('0'),
    igst: D(igst),
    cess: D('0'),
  });
  const result = buildGstr1(
    input([
      outlet({
        transferDocs: [
          {
            kind: 'invoice',
            number: 'INV2627/B000001',
            date: '2026-10-12',
            ctin: OWN_GJ,
            inter: true,
            value: D('2520.00'),
            lines: [line('2400.00', '120.00', 6)],
          },
          {
            kind: 'credit_note',
            number: 'INV2627/C000004',
            date: '2026-10-20',
            ctin: OWN_GJ,
            inter: true,
            value: D('840.00'),
            lines: [line('800.00', '40.00', 2)],
          },
        ],
        documents: [
          {
            series: 'transfer_invoice',
            number: 'INV2627/B000001',
            cancelled: false,
          },
          {
            series: 'credit_note',
            number: 'INV2627/C000004',
            cancelled: false,
          },
        ],
      }),
    ]),
  );

  it('is schema-valid: B2B 4A with the GJ GSTIN as ctin and POS 24, CDNR for the note', () => {
    expectValid(result.file);
    expect(result.file.b2b).toEqual([
      {
        ctin: OWN_GJ,
        inv: [
          expect.objectContaining({
            inum: 'INV2627/B000001',
            idt: '12-10-2026',
            val: 2520,
            pos: '24',
            itms: [
              { num: 1, itm_det: { rt: 5, txval: 2400, iamt: 120, csamt: 0 } },
            ],
          }),
        ],
      },
    ]);
    expect(result.file.cdnr?.[0]).toMatchObject({
      ctin: OWN_GJ,
      nt: [
        expect.objectContaining({
          nt_num: 'INV2627/C000004',
          ntty: 'C',
          val: 840,
        }),
      ],
    });
  });

  it('nets in HSN B2B and the totals; Table 13 has its own transfer-invoice row', () => {
    expect(result.file.hsn?.hsn_b2b?.[0]).toMatchObject({
      hsn_sc: '62044200',
      qty: 4,
      txval: 1600,
      iamt: 80,
    });
    expect(result.net).toMatchObject({ taxableValue: 1600, igst: 80 });
    expect(result.documents.map((d) => [d.docNum, d.from])).toEqual(
      expect.arrayContaining([
        [1, 'INV2627/B000001'],
        [5, 'INV2627/C000004'],
      ]),
    );
  });
});

import { Prisma } from '@prisma/client';
import { gstinCheckCharacter } from '@ocopus/domain';
import { priceOrder } from '../utils/order-pricing';
import { creditNoteFor } from '../utils/credit-notes';
import type { BuyerForReturn } from '../utils/gst-return';
import {
  buildGstr1,
  type Gstr1CreditNote,
  type Gstr1Invoice,
  type Gstr1Outlet,
} from '../gstr1/gstr1-builder';
import {
  buildGstr3b,
  gstr3bReferenceJson,
  itcTreatmentOf,
  outwardFromGstr1,
  setOffTax,
  zeroTax,
  type ItcDoc,
  type TaxD,
} from './gstr3b-builder';
import { billParts, itcRegisterCsv } from './gstr3b.service';

/**
 * RX-27: GSTR-3B. Outward equals GSTR-1 to the paisa (it is summed from the
 * GSTR-1 file the way the portal auto-populates 3.1); ITC comes from bills
 * (blocked s.17(5) reported then reversed, s.16(4) in 4D only), debit notes
 * reverse in 4B(2), transfer invoices received add to 4A(5); the set-off
 * follows s.49(5) / s.49A / Rule 88A.
 */

const D = (v: number | string) => new Prisma.Decimal(v);
const tax = (igst: number, cgst: number, sgst: number, cess = 0): TaxD => ({
  igst: D(igst),
  cgst: D(cgst),
  sgst: D(sgst),
  cess: D(cess),
});
const num = (t: TaxD) => ({
  igst: t.igst.toNumber(),
  cgst: t.cgst.toNumber(),
  sgst: t.sgst.toNumber(),
  cess: t.cess.toNumber(),
});

const gstin = (first14: string) => `${first14}${gstinCheckCharacter(first14)}`;
const SELLER = gstin('27AAPFU0939F1Z');
const BUYER_KA = gstin('29AABCK1234M1Z');
const TZ = 'Asia/Kolkata';
const INTRA = {
  mode: 'regime' as const,
  regime: 'gst_india' as const,
  regionCode: '27',
  placeOfSupply: '27',
};
const INTER = { ...INTRA, placeOfSupply: '29' };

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
      { id: 'l3', quantity: 1 },
    ],
    ...extra,
  };
}

const priced = (t = INTRA, amounts = [999, 2501.5, 120]) =>
  priceOrder({
    lines: [
      {
        id: 'l1',
        name: 'Shirt',
        amount: amounts[0],
        taxRate: 5,
        taxCode: '62052000',
      },
      {
        id: 'l2',
        name: 'Jacket',
        amount: amounts[1],
        taxRate: 18,
        taxCode: '62019300',
      },
      // Nil-rated (fresh produce): 3.1(c), not 3.1(a).
      {
        id: 'l3',
        name: 'Milk',
        amount: amounts[2],
        taxRate: 0,
        taxCode: '0401',
      },
    ],
    tax: t,
  });

function creditNote(
  inv: Gstr1Invoice,
  amount: number,
  number: string,
): Gstr1CreditNote {
  const note = creditNoteFor(
    {
      id: `r-${number}`,
      amount,
      creditNoteNumber: number,
      refundedAt: new Date('2026-10-20T06:00:00Z'),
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
  );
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

const buyers = new Map<string, BuyerForReturn>([
  ['c-ka', { name: 'Kumar Traders KA', gstin: BUYER_KA }],
]);

function gstr1Of(outlets: Gstr1Outlet[]) {
  const r = buildGstr1({
    gstin: SELLER,
    period: '2026-10',
    aatoBand: '10cr_plus',
    outlets,
  });
  return {
    file: r.file,
    net: r.net,
    ecoNetValue: r.ecoNetValue,
    blocking: r.problems
      .filter((p) => p.blocking)
      .map((p) => ({ code: p.code, count: p.count })),
  };
}

function doc(over: Partial<ItcDoc> = {}): ItcDoc {
  return {
    kind: 'bill',
    outletId: 'b1',
    outletName: 'Pune',
    reference: 'PB-0001',
    documentNo: 'SUP/1',
    documentDate: '2026-10-05',
    claimDate: '2026-10-05',
    supplierName: 'Pune Textiles',
    supplierGstin: gstin('27AAPFU0939F2Z'),
    supplierState: '27',
    supplyType: 'intra',
    against: null,
    taxable: D(0),
    tax: zeroTax(),
    parts: [],
    reversal: zeroTax(),
    nilInward: D(0),
    ...over,
  };
}

describe('RX-27 outward: 3.1 / 3.2 equal GSTR-1', () => {
  it('3.1(a) + 3.1(c) = GSTR-1 net to the paisa over B2B, B2CS, B2CL and credit notes; rate 0 → 3.1(c)', () => {
    const b2cs = invoice(priced());
    const b2b = invoice(priced(INTER), { customerId: 'c-ka' });
    const b2cl = invoice(priced(INTER, [60_000, 50_000, 500]));
    const b2csInter = invoice(priced(INTER, [400, 300, 0.5]));
    const g1 = gstr1Of([
      outlet({
        invoices: [b2cs, b2b, b2cl, b2csInter],
        buyers,
        creditNotes: [
          creditNote(b2cs, 500, 'CN/1'),
          creditNote(b2b, 1000.33, 'CN/2'),
          creditNote(b2cl, 7000, 'CN/3'),
        ],
      }),
    ]);
    const r = buildGstr3b({ gstin: SELLER, gstr1: g1, itcDocs: [] });
    expect(r.reconciliation.matches).toBe(true);
    expect(r.reconciliation.gstr3b).toEqual(r.reconciliation.gstr1);
    const a = r.table31.a;
    expect(D(a.taxableValue).plus(D(r.table31.c.taxableValue)).toNumber()).toBe(
      g1.net.taxableValue,
    );
    expect(a.igst).toBe(g1.net.igst);
    expect(a.cgst).toBe(g1.net.cgst);
    expect(a.sgst).toBe(g1.net.sgst);
    expect(r.table31.c.taxableValue).toBeGreaterThan(0);
    expect(r.problems.map((p) => p.code)).toContain('nil_rated_outward');
  });

  it('3.2 = B2CL + inter-state B2CS − CDNUR by place of supply (IGST only); the unknown guest state is flagged', () => {
    const b2cl = invoice(priced(INTER, [60_000, 50_000, 0]));
    const g1 = gstr1Of([
      outlet({
        invoices: [b2cl, invoice(priced(INTER, [400, 300, 0]))],
        creditNotes: [creditNote(b2cl, 7000, 'CN/9')],
      }),
    ]);
    const out = outwardFromGstr1(g1.file);
    const rows = [...out.unregisteredInter.values()];
    const total = rows.reduce((s, x) => s.plus(x.igst), D(0));
    // Every inter-state unregistered rupee of IGST in GSTR-1 is in 3.2.
    expect(total.toNumber()).toBe(g1.net.igst);
    const r = buildGstr3b({ gstin: SELLER, gstr1: g1, itcDocs: [] });
    // Luna doesn't record a guest's state: GSTR-1 falls back to ours.
    expect(r.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'place_of_supply_unknown',
          blocking: true,
        }),
        expect.objectContaining({ code: 'gstr1_blocking', blocking: true }),
      ]),
    );
  });

  it('a tampered file (or a drifted builder) breaks the reconciliation, blocking', () => {
    const g1 = gstr1Of([outlet({ invoices: [invoice(priced())] })]);
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: { ...g1, net: { ...g1.net, cgst: g1.net.cgst + 0.01 } },
      itcDocs: [],
    });
    expect(r.reconciliation.matches).toBe(false);
    expect(r.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'reconciliation_mismatch',
          blocking: true,
        }),
      ]),
    );
  });

  it('s.9(5) app orders go to 3.1.1(ii), value only', () => {
    const g1 = gstr1Of([
      outlet({
        ecoSupplies: [{ channel: 'zomato', value: D('1234.50') }],
        operatorGstins: new Map([['zomato', gstin('29AABCZ1234M1Z')]]),
      }),
    ]);
    const r = buildGstr3b({ gstin: SELLER, gstr1: g1, itcDocs: [] });
    expect(r.table311.throughEco.taxableValue).toBe(1234.5);
    expect(r.table31.a.taxableValue).toBe(0);
  });
});

describe('RX-27 Table 4: ITC from bills, debit notes and transfer invoices', () => {
  const empty = gstr1Of([outlet()]);

  it('maps block reasons: s.17(5) → 4A + 4B(1); other → 4A + 4B(2); s.16(4) → 4D(2) only; unregistered → not ITC', () => {
    expect(itcTreatmentOf(null)).toBe('eligible');
    expect(itcTreatmentOf('s17_5_food_beverage')).toBe('blocked_17_5');
    expect(itcTreatmentOf('s17_5_personal_use')).toBe('blocked_17_5');
    expect(itcTreatmentOf('other')).toBe('blocked_other');
    expect(itcTreatmentOf('time_barred')).toBe('lapsed_16_4');
    expect(itcTreatmentOf('no_supplier_gstin')).toBe('not_itc');
    expect(itcTreatmentOf('not_on_gst')).toBe('not_itc');
    // A 5 % restaurant (or composition) never takes the credit: not ITC.
    expect(itcTreatmentOf('no_itc_scheme')).toBe('not_itc');
  });

  it('a bill: eligible + blocked reported in 4A(5), blocked reversed in 4B(1), lapsed only in 4D(2), rate 0 in Table 5', () => {
    const { parts, nilInward } = billParts([
      {
        gstRate: D(5),
        taxableValue: D('13990'),
        cgstAmount: D('349.75'),
        sgstAmount: D('349.75'),
        igstAmount: D(0),
        itcEligible: true,
        itcBlockReason: null,
      },
      {
        gstRate: D(18),
        taxableValue: D('1000'),
        cgstAmount: D('90'),
        sgstAmount: D('90'),
        igstAmount: D(0),
        itcEligible: false,
        itcBlockReason: 's17_5_food_beverage',
      },
      {
        gstRate: D(12),
        taxableValue: D('500'),
        cgstAmount: D('30'),
        sgstAmount: D('30'),
        igstAmount: D(0),
        itcEligible: false,
        itcBlockReason: 'time_barred',
      },
      {
        gstRate: D(0),
        taxableValue: D('250.40'),
        cgstAmount: D(0),
        sgstAmount: D(0),
        igstAmount: D(0),
        itcEligible: true,
        itcBlockReason: null,
      },
    ]);
    expect(nilInward.toFixed(2)).toBe('250.40');
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: empty,
      itcDocs: [doc({ parts, nilInward })],
    });
    const t4 = r.table4;
    expect(t4.available.allOther).toEqual({
      igst: 0,
      cgst: 439.75,
      sgst: 439.75,
      cess: 0,
    });
    expect(t4.reversed.rules).toEqual({ igst: 0, cgst: 90, sgst: 90, cess: 0 });
    expect(t4.reversed.others).toEqual({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
    expect(t4.net).toEqual({ igst: 0, cgst: 349.75, sgst: 349.75, cess: 0 });
    expect(t4.ineligible.section16_4).toEqual({
      igst: 0,
      cgst: 30,
      sgst: 30,
      cess: 0,
    });
    expect(r.table5.exemptNil).toEqual({ inter: 0, intra: 250.4 });
    expect(r.problems.map((p) => p.code)).toContain('itc_lapsed');
  });

  it('ITC reversal on a purchase return: the debit note reverses its claimed heads in 4B(2); 4C nets it', () => {
    const bill = doc({
      parts: [
        { treatment: 'eligible', reason: null, tax: tax(0, 699.5, 699.5) },
      ],
    });
    const note = doc({
      kind: 'debit_note',
      reference: 'INV2627/D000001',
      tax: tax(0, 68.25, 68.25),
      reversal: tax(0, 68.25, 68.25),
    });
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: empty,
      itcDocs: [bill, note],
    });
    expect(r.table4.available.allOther.cgst).toBe(699.5);
    expect(r.table4.reversed.others).toEqual({
      igst: 0,
      cgst: 68.25,
      sgst: 68.25,
      cess: 0,
    });
    expect(r.table4.net).toEqual({
      igst: 0,
      cgst: 631.25,
      sgst: 631.25,
      cess: 0,
    });
  });

  it('a debit note on a blocked line (no ITC claimed) reverses nothing', () => {
    const note = doc({
      kind: 'debit_note',
      tax: tax(0, 9, 9),
      reversal: zeroTax(),
    });
    const r = buildGstr3b({ gstin: SELLER, gstr1: empty, itcDocs: [note] });
    expect(r.table4.reversed.others).toEqual({
      igst: 0,
      cgst: 0,
      sgst: 0,
      cess: 0,
    });
  });

  it('a transfer invoice received adds its booked ITC (net of the short credit) to 4A(5)', () => {
    const t = doc({
      kind: 'transfer_invoice',
      supplyType: 'inter',
      parts: [{ treatment: 'eligible', reason: null, tax: tax(2900, 0, 0) }],
    });
    const r = buildGstr3b({ gstin: SELLER, gstr1: empty, itcDocs: [t] });
    expect(r.table4.available.allOther.igst).toBe(2900);
    expect(r.table4.net.igst).toBe(2900);
    expect(r.table61.creditLeft.igst).toBe(2900);
  });

  it('more reversed than available: the excess is payable, never a negative credit', () => {
    const note = doc({ kind: 'debit_note', reversal: tax(0, 50, 50) });
    const r = buildGstr3b({ gstin: SELLER, gstr1: empty, itcDocs: [note] });
    expect(r.table4.net.cgst).toBe(-50);
    const cg = r.table61.rows.find((x) => x.head === 'cgst');
    expect(cg).toMatchObject({ payable: 50, paidInCash: 50 });
    expect(r.problems.map((p) => p.code)).toContain('net_itc_negative');
  });
});

describe('RX-27 Table 6.1 set-off order (s.49(5), s.49A, Rule 88A)', () => {
  it('IGST credit pays IGST first', () => {
    const s = setOffTax(tax(100, 50, 50), tax(150, 0, 0));
    expect(num(s.paid.igst)).toEqual({ igst: 100, cgst: 0, sgst: 0, cess: 0 });
    // The rest of IGST credit goes to CGST/SGST before anything else.
    expect(num(s.paid.cgst).igst + num(s.paid.sgst).igst).toBe(50);
    // Any split is lawful; the total in cash is what's left of 200 − 150.
    expect(s.cash.cgst.plus(s.cash.sgst).toNumber()).toBe(50);
    expect(s.cash.igst.toNumber()).toBe(0);
  });

  it('IGST credit left covers the CGST/SGST shortfalls first (least cash), and is used up before own credit', () => {
    // CGST has its own credit; SGST has none: IGST goes to SGST first.
    const s = setOffTax(tax(0, 100, 100), tax(100, 100, 0));
    expect(num(s.paid.sgst)).toEqual({ igst: 100, cgst: 0, sgst: 0, cess: 0 });
    expect(num(s.paid.cgst)).toEqual({ igst: 0, cgst: 100, sgst: 0, cess: 0 });
    expect(num(s.cash)).toEqual({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
    expect(num(s.creditLeft)).toEqual({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
  });

  it('IGST credit beyond the shortfalls is still used before CGST/SGST credit (s.49A); own credit carries forward', () => {
    const s = setOffTax(tax(0, 100, 100), tax(150, 100, 100));
    expect(num(s.paid.cgst).igst + num(s.paid.sgst).igst).toBe(150);
    expect(s.creditLeft.igst.toNumber()).toBe(0);
    expect(s.creditLeft.cgst.plus(s.creditLeft.sgst).toNumber()).toBe(150);
    expect(num(s.cash)).toEqual({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
  });

  it('CGST credit never pays SGST, nor SGST credit CGST', () => {
    const s = setOffTax(tax(0, 0, 100), tax(0, 500, 0));
    expect(num(s.paid.sgst)).toEqual({ igst: 0, cgst: 0, sgst: 0, cess: 0 });
    expect(s.cash.sgst.toNumber()).toBe(100);
    expect(s.creditLeft.cgst.toNumber()).toBe(500);
  });

  it('IGST still owed: CGST credit first, SGST credit only once no CGST credit is left', () => {
    const s = setOffTax(tax(300, 0, 0), tax(100, 120, 200));
    expect(num(s.paid.igst)).toEqual({
      igst: 100,
      cgst: 120,
      sgst: 80,
      cess: 0,
    });
    expect(s.cash.igst.toNumber()).toBe(0);
    expect(s.creditLeft.sgst.toNumber()).toBe(120);
  });

  it('own head first: CGST credit pays CGST before IGST', () => {
    const s = setOffTax(tax(50, 80, 0), tax(0, 100, 0));
    expect(s.paid.cgst.cgst.toNumber()).toBe(80);
    expect(s.paid.igst.cgst.toNumber()).toBe(20);
    expect(s.cash.igst.toNumber()).toBe(30);
  });

  it('cess credit pays cess only', () => {
    const s = setOffTax(tax(10, 0, 0, 40), tax(0, 0, 0, 100));
    expect(s.paid.cess.cess.toNumber()).toBe(40);
    expect(s.cash.igst.toNumber()).toBe(10);
    expect(s.creditLeft.cess.toNumber()).toBe(60);
  });

  it('property: paid + cash = liability per head, credit used + left = credit per head, exact Decimal', () => {
    let state = 7;
    const rnd = () => {
      state = (state * 1103515245 + 12345) % 2 ** 31;
      return D(state % 100_000).dividedBy(100);
    };
    for (let i = 0; i < 400; i += 1) {
      const L = { igst: rnd(), cgst: rnd(), sgst: rnd(), cess: rnd() };
      const C = { igst: rnd(), cgst: rnd(), sgst: rnd(), cess: rnd() };
      const s = setOffTax(L, C);
      for (const h of ['igst', 'cgst', 'sgst', 'cess'] as const) {
        const paid = Object.values(s.paid[h]).reduce((a, b) => a.plus(b), D(0));
        expect(paid.plus(s.cash[h]).equals(L[h])).toBe(true);
        const used = (['igst', 'cgst', 'sgst', 'cess'] as const).reduce(
          (a, to) => a.plus(s.paid[to][h]),
          D(0),
        );
        expect(used.plus(s.creditLeft[h]).equals(C[h])).toBe(true);
        expect(s.cash[h].isNegative()).toBe(false);
      }
      // Never CGST ↔ SGST; cess only with cess.
      expect(s.paid.sgst.cgst.isZero() && s.paid.cgst.sgst.isZero()).toBe(true);
      expect(s.paid.cess.igst.plus(s.paid.igst.cess).isZero()).toBe(true);
      // IGST credit fully used before CGST/SGST credit pays CGST/SGST.
      if (!s.creditLeft.igst.isZero()) {
        expect(s.paid.cgst.cgst.plus(s.paid.sgst.sgst).isZero()).toBe(true);
      }
      // Cash for CGST/SGST only when no credit that could pay it is left.
      if (s.cash.cgst.gt(0)) {
        expect(s.creditLeft.igst.plus(s.creditLeft.cgst).isZero()).toBe(true);
      }
      if (s.cash.sgst.gt(0)) {
        expect(s.creditLeft.igst.plus(s.creditLeft.sgst).isZero()).toBe(true);
      }
    }
  });

  it('6.1 rows: liability from 3.1(a), credit from 4C', () => {
    const g1 = gstr1Of([outlet({ invoices: [invoice(priced())] })]);
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: g1,
      itcDocs: [
        doc({
          parts: [
            { treatment: 'eligible', reason: null, tax: tax(1000, 10, 10) },
          ],
        }),
      ],
    });
    const rows = Object.fromEntries(r.table61.rows.map((x) => [x.head, x]));
    expect(rows.cgst.payable).toBe(g1.net.cgst);
    expect(rows.sgst.payable).toBe(g1.net.sgst);
    // IGST credit covers both heads first (s.49A): nothing in cash, and
    // the own CGST/SGST credit carries forward.
    expect(rows.cgst.paidInCash + rows.sgst.paidInCash).toBe(0);
    expect(rows.cgst.paidByItc.cgst).toBe(0);
    expect(r.table61.creditLeft.cgst).toBe(10);
  });
});

describe('RX-27 outputs', () => {
  it('reference JSON uses the GSTN key names and carries no supplier', () => {
    const g1 = gstr1Of([outlet({ invoices: [invoice(priced())] })]);
    const supplier = gstin('27AAPFU0939F2Z');
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: g1,
      itcDocs: [
        doc({
          supplierGstin: supplier,
          parts: [{ treatment: 'eligible', reason: null, tax: tax(0, 5, 5) }],
        }),
      ],
    });
    const json = gstr3bReferenceJson(SELLER, '102026', r);
    expect(Object.keys(json)).toEqual([
      'gstin',
      'ret_period',
      'sup_details',
      'eco_dtls',
      'inter_sup',
      'itc_elg',
      'inward_sup',
    ]);
    expect(
      (json.itc_elg as { itc_avl: Array<{ ty: string }> }).itc_avl.map(
        (x) => x.ty,
      ),
    ).toEqual(['IMPG', 'IMPS', 'ISRC', 'ISD', 'OTH']);
    expect(JSON.stringify(json)).not.toContain(supplier);
  });

  it('the register: one row per document with its 3B table; formula-looking text is neutralised', () => {
    const csv = itcRegisterCsv([
      doc({
        supplierName: '=HYPERLINK("x")',
        taxable: D(1000),
        tax: tax(0, 90, 90),
        parts: [
          { treatment: 'eligible', reason: null, tax: tax(0, 50, 50) },
          {
            treatment: 'blocked_17_5',
            reason: 's17_5_food_beverage',
            tax: tax(0, 40, 40),
          },
        ],
      }),
      doc({
        kind: 'debit_note',
        reference: 'INV2627/D000001',
        against: { number: 'SUP/1', date: '2026-10-05' },
        reversal: tax(0, 5, 5),
      }),
    ]);
    const lines = csv.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('4A(5); 4A(5) + 4B(1)');
    expect(lines[1]).toContain('s17_5_food_beverage');
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[2]).toContain('4B(2)');
    expect(lines[2]).toContain('SUP/1');
  });
});

describe('RX-27 review edges', () => {
  const G1_NET = (over: object) => ({
    taxableValue: 0,
    igst: 0,
    cgst: 0,
    sgst: 0,
    cess: 0,
    totalTax: 0,
    ...over,
  });
  const fileOf = (over: object) => ({
    gstin: SELLER,
    fp: '102026',
    version: 'GST3.2.4',
    hash: 'hash',
    ...over,
  });

  it('an inter-state B2CS row with a real other-state place of supply is in 3.2 with no flag', () => {
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: {
        file: fileOf({
          b2cs: [
            {
              sply_ty: 'INTER',
              pos: '29',
              rt: 5,
              typ: 'OE',
              txval: 100,
              iamt: 5,
              csamt: 0,
            },
          ],
        }),
        net: G1_NET({ taxableValue: 100, igst: 5, totalTax: 5 }),
        ecoNetValue: 0,
        blocking: [],
      },
      itcDocs: [],
    });
    expect(r.table32.unregistered).toEqual([
      { pos: '29', taxableValue: 100, igst: 5 },
    ]);
    expect(r.problems.map((p) => p.code)).not.toContain(
      'place_of_supply_unknown',
    );
    expect(r.reconciliation.matches).toBe(true);
  });

  it('credit notes above the month sales on a head: blocking, nothing payable on it', () => {
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: {
        file: fileOf({
          b2b: [
            {
              ctin: BUYER_KA,
              inv: [
                {
                  itms: [
                    { num: 1, itm_det: { rt: 5, txval: 4000, iamt: 200 } },
                  ],
                },
              ],
            },
          ],
          cdnr: [
            {
              ctin: BUYER_KA,
              nt: [
                {
                  itms: [
                    { num: 1, itm_det: { rt: 5, txval: 10000, iamt: 500 } },
                  ],
                },
              ],
            },
          ],
        }),
        net: G1_NET({ taxableValue: -6000, igst: -300, totalTax: -300 }),
        ecoNetValue: 0,
        blocking: [],
      },
      itcDocs: [],
    });
    expect(r.table31.a.igst).toBe(-300);
    expect(r.reconciliation.matches).toBe(true);
    const ig = r.table61.rows.find((x) => x.head === 'igst');
    expect(ig).toMatchObject({ payable: 0, paidInCash: 0 });
    expect(r.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'outward_negative', blocking: true }),
      ]),
    );
  });

  it('a blocked line with no reason is "other" (4A(5) + 4B(2))', () => {
    const { parts } = billParts([
      {
        gstRate: D(18),
        taxableValue: D(100),
        cgstAmount: D(9),
        sgstAmount: D(9),
        igstAmount: D(0),
        itcEligible: false,
        itcBlockReason: null,
      },
    ]);
    expect(parts).toEqual([
      expect.objectContaining({ treatment: 'blocked_other', reason: 'other' }),
    ]);
  });

  it('flags a debit-note reversal (double-count risk with GSTR-2B); no block/lapse flag for zero tax', () => {
    const r = buildGstr3b({
      gstin: SELLER,
      gstr1: {
        file: fileOf({}),
        net: G1_NET({}),
        ecoNetValue: 0,
        blocking: [],
      },
      itcDocs: [
        doc({
          parts: [
            { treatment: 'blocked_other', reason: 'other', tax: zeroTax() },
            { treatment: 'lapsed_16_4', reason: 'time_barred', tax: zeroTax() },
          ],
        }),
        doc({ kind: 'debit_note', reference: 'D1', reversal: tax(0, 1, 1) }),
      ],
    });
    const codes = r.problems.map((p) => p.code);
    expect(codes).toContain('debit_note_reversal');
    expect(codes).not.toContain('itc_blocked_other');
    expect(codes).not.toContain('itc_lapsed');
  });

  it('register: eligible + blocked + lapsed + not-ITC columns add up to the bill tax', () => {
    const parts = [
      { treatment: 'eligible' as const, reason: null, tax: tax(0, 10, 10) },
      {
        treatment: 'blocked_17_5' as const,
        reason: 's17_5_csr',
        tax: tax(0, 3, 3),
      },
      {
        treatment: 'lapsed_16_4' as const,
        reason: 'time_barred',
        tax: tax(0, 2, 2),
      },
    ];
    const csv = itcRegisterCsv([doc({ tax: tax(0, 15, 15), parts })]);
    const [head, row] = csv.split('\n').map((l) => l.split(','));
    const col = (name: string) => Number(row[head.indexOf(name)]);
    const total = col('CGST') + col('SGST/UTGST') + col('IGST');
    expect(
      col('ITC IGST') +
        col('ITC CGST') +
        col('ITC SGST/UTGST') +
        col('Blocked s.17(5)') +
        col('Blocked other') +
        col('Lapsed s.16(4)') +
        col('Not ITC (unregistered)'),
    ).toBe(total);
  });
});

import { ZERO, dec, money, type Dec } from '../utils/tax-value';
import type { Gstr1File, Gstr1Heads } from '../gstr1/gstr1-builder';

/**
 * RX-27: GSTR-3B for one GSTIN and one month (docs/tax/gstr3b.md). Pure:
 * the service passes the month's GSTR-1 (RX-26, already built for the same
 * outlets) and the month's input-tax documents; nothing here reads a clock,
 * the database or the network, and nothing here logs (the ITC register
 * carries suppliers' GSTINs).
 *
 * **Outward (Tables 3.1, 3.1.1, 3.2)** come from the GSTR-1 file itself,
 * row by row, the way the portal auto-populates GSTR-3B from a filed
 * GSTR-1 (B2B, B2CL, B2CS, CDNR, CDNUR). Rate-0 rows go to 3.1(c); the rest
 * to 3.1(a). The sum is checked against GSTR-1's own net to the paisa
 * (`reconciliation`). 3.1(b) zero-rated, 3.1(d) inward reverse charge and
 * 3.1(e) non-GST are 0: Luna records no exports, no RCM purchases and no
 * non-GST supplies (flagged `rcm_not_tracked`).
 *
 * **ITC (Table 4)**, per CBIC Circular 170/02/2022-GST (the format after
 * Notification 14/2022-CT):
 *  - 4A(5) "all other ITC": the eligible ITC of purchase bills (RX-05) and
 *    of transfer invoices received (RX-11, net of the short credit), plus
 *    the tax of bill lines blocked under s.17(5) or for another reason, as
 *    the circular asks (report the whole ITC, then reverse it in 4B);
 *  - 4B(1) "rules 38, 42, 43 and s.17(5)": the s.17(5)-blocked lines;
 *  - 4B(2) "others": ITC reversed by debit notes on purchase returns (RX-06)
 *    and lines blocked for another reason;
 *  - 4C = 4A − 4B, per head;
 *  - 4D(2) "ineligible under s.16(4)": lines entered after the s.16(4)
 *    deadline (`time_barred`). Not in 4A.
 *  - Unregistered suppliers' lines (`no_supplier_gstin`) are not ITC at
 *    all and stay out of Table 4 (the register lists them), and so are the
 *    lines of a business that claims no ITC (`no_itc_scheme`: composition,
 *    or restaurant service at 5 % without ITC, whose condition is that the
 *    credit is never taken).
 *
 * **Table 5** (nil/exempt inward): bill lines at rate 0, inter- or
 * intra-state by the bill's supply type.
 *
 * **Table 6.1**: liability per head (3.1(a) + 3.1(b)) set off with 4C in
 * the order s.49(5), s.49A and Rule 88A fix ({@link setOffTax}); the rest is
 * paid in cash. Interest and late fee (5.1) are not computed.
 *
 * Money: Decimal throughout, per head; rounded to the paisa (half up) only
 * when written out.
 */

export const GSTR3B_FORMAT = 'luna-gstr3b-reference-v1';

export type TaxHead = 'igst' | 'cgst' | 'sgst' | 'cess';
export const TAX_HEADS: readonly TaxHead[] = ['igst', 'cgst', 'sgst', 'cess'];

export type TaxD = Record<TaxHead, Dec>;
export type TaxN = Record<TaxHead, number>;

export const zeroTax = (): TaxD => ({
  igst: ZERO(),
  cgst: ZERO(),
  sgst: ZERO(),
  cess: ZERO(),
});

function addTax(into: TaxD, from: Partial<TaxD>, sign = 1): void {
  for (const h of TAX_HEADS) {
    if (from[h]) into[h] = into[h].plus(from[h].times(sign));
  }
}

const outTax = (t: TaxD): TaxN => ({
  igst: money(t.igst),
  cgst: money(t.cgst),
  sgst: money(t.sgst),
  cess: money(t.cess),
});

// ── ITC documents ─────────────────────────────────────────────────────

/** Where a bill line's input tax goes in GSTR-3B. */
export type ItcTreatment =
  'eligible' | 'blocked_17_5' | 'blocked_other' | 'lapsed_16_4' | 'not_itc';

/** Block reasons whose tax is not ITC at all (outside Table 4). */
const NOT_ITC_REASONS: ReadonlySet<string> = new Set([
  'no_supplier_gstin',
  'not_on_gst',
  'no_itc_scheme',
]);

/** A bill line's block reason (RX-05) → its GSTR-3B treatment. */
/** `reason` is an `ItcBlockReason` (`@ocopus/domain`) or null. */
export function itcTreatmentOf(reason: string | null): ItcTreatment {
  if (!reason) return 'eligible';
  if (reason.startsWith('s17_5_')) return 'blocked_17_5';
  if (reason === 'time_barred') return 'lapsed_16_4';
  if (NOT_ITC_REASONS.has(reason)) return 'not_itc';
  return 'blocked_other';
}

export type ItcDocKind = 'bill' | 'debit_note' | 'transfer_invoice';

export interface ItcDocPart {
  treatment: ItcTreatment;
  /** The block reason (null when eligible). */
  reason: string | null;
  tax: TaxD;
}

/**
 * One input-tax document in the month: a posted purchase bill, a debit
 * note (purchase return) or a transfer invoice received.
 */
export interface ItcDoc {
  kind: ItcDocKind;
  outletId: string;
  outletName: string;
  /** Luna's own reference (`PB-0001`, the debit note or transfer invoice number). */
  reference: string;
  /** The supplier's invoice number (bills); the document number otherwise. */
  documentNo: string;
  /** `YYYY-MM-DD`. */
  documentDate: string;
  /** `YYYY-MM-DD`: the day the document counts in this return. */
  claimDate: string;
  supplierName: string;
  supplierGstin: string | null;
  supplierState: string | null;
  supplyType: 'intra' | 'inter' | null;
  /** The invoice a debit note is against. */
  against: { number: string; date: string } | null;
  taxable: Dec;
  /** The document's own tax, per head. */
  tax: TaxD;
  /** Bills and transfer invoices: the tax split by treatment. */
  parts: ItcDocPart[];
  /** Debit notes: the ITC the note reverses (claimed lines only). */
  reversal: TaxD;
  /** Taxable value of rate-0 lines (Table 5). */
  nilInward: Dec;
}

// ── Outward from the GSTR-1 file ──────────────────────────────────────

export interface OutwardFromGstr1 {
  /** 3.1(a): rate > 0. */
  taxable: { taxable: Dec; tax: TaxD };
  /** 3.1(c): rate-0 rows. */
  nil: Dec;
  /** 3.2: inter-state supplies to unregistered persons, by place of supply. */
  unregisteredInter: Map<string, { taxable: Dec; igst: Dec }>;
}

type ItmDet = {
  rt?: unknown;
  txval?: unknown;
  iamt?: unknown;
  camt?: unknown;
  samt?: unknown;
  csamt?: unknown;
};

/** Sum a GSTR-1 file the way the portal auto-populates 3.1 and 3.2. */
export function outwardFromGstr1(file: Gstr1File): OutwardFromGstr1 {
  const out: OutwardFromGstr1 = {
    taxable: { taxable: ZERO(), tax: zeroTax() },
    nil: ZERO(),
    unregisteredInter: new Map(),
  };
  const add = (d: ItmDet, sign: 1 | -1) => {
    const txval = dec(d.txval).times(sign);
    if (Number(d.rt) === 0) {
      out.nil = out.nil.plus(txval);
      return;
    }
    out.taxable.taxable = out.taxable.taxable.plus(txval);
    addTax(
      out.taxable.tax,
      {
        igst: dec(d.iamt),
        cgst: dec(d.camt),
        sgst: dec(d.samt),
        cess: dec(d.csamt),
      },
      sign,
    );
  };
  const inter = (pos: string, d: ItmDet, sign: 1 | -1) => {
    const row = out.unregisteredInter.get(pos) ?? {
      taxable: ZERO(),
      igst: ZERO(),
    };
    row.taxable = row.taxable.plus(dec(d.txval).times(sign));
    row.igst = row.igst.plus(dec(d.iamt).times(sign));
    out.unregisteredInter.set(pos, row);
  };
  const items = (doc: Record<string, unknown>): ItmDet[] =>
    Array.isArray(doc.itms)
      ? (doc.itms as Array<{ itm_det?: ItmDet }>).map((i) => i.itm_det ?? {})
      : [];

  for (const g of file.b2b ?? []) {
    for (const inv of g.inv) for (const d of items(inv)) add(d, 1);
  }
  for (const g of file.b2cl ?? []) {
    for (const inv of g.inv) {
      for (const d of items(inv)) {
        add(d, 1);
        inter(g.pos, d, 1);
      }
    }
  }
  for (const r of file.b2cs ?? []) {
    const d = r as ItmDet & { sply_ty?: string; pos?: string };
    add(d, 1);
    if (d.sply_ty === 'INTER') inter(String(d.pos ?? ''), d, 1);
  }
  for (const g of file.cdnr ?? []) {
    for (const nt of g.nt) for (const d of items(nt)) add(d, -1);
  }
  for (const nt of file.cdnur ?? []) {
    for (const d of items(nt)) {
      add(d, -1);
      if (nt.typ === 'B2CL') {
        inter(typeof nt.pos === 'string' ? nt.pos : '', d, -1);
      }
    }
  }
  return out;
}

// ── Set-off (Table 6.1) ───────────────────────────────────────────────

export interface SetOffResult {
  /** `paid[liabilityHead][creditHead]`: tax paid through that credit. */
  paid: Record<TaxHead, TaxD>;
  cash: TaxD;
  creditLeft: TaxD;
}

/**
 * Pays each head's liability from input tax credit in the order the law
 * fixes, the rest in cash:
 *
 *  1. IGST credit against IGST (CGST Act s.49(5)(a)).
 *  2. The IGST credit left against CGST and SGST "in any order and in any
 *     proportion" (s.49A, Rule 88A, Notification 16/2019-CT; Circular
 *     98/17/2019-GST), and it must be used up before any CGST or SGST
 *     credit is (s.49A). Luna covers the CGST and SGST shortfalls (liability
 *     beyond that head's own credit) first, so the cash outgo is the least,
 *     then CGST, then SGST.
 *  3. CGST credit against CGST, SGST/UTGST credit against SGST
 *     (s.49(5)(b), (c)/(d)); never CGST against SGST or back (s.49(5)(e),
 *     (f)).
 *  4. IGST still owed: CGST credit, then SGST credit only once no CGST
 *     credit is left (s.49(5)(b), proviso to s.49(5)(c)).
 *  5. Cess credit against cess only (Compensation Cess Act s.11(2)).
 *
 * Inputs are not negative (the caller moves a negative net ITC into the
 * liability first).
 */
export function setOffTax(liability: TaxD, credit: TaxD): SetOffResult {
  const L = { ...liability };
  const C = { ...credit };
  const paid = {
    igst: zeroTax(),
    cgst: zeroTax(),
    sgst: zeroTax(),
    cess: zeroTax(),
  } as Record<TaxHead, TaxD>;
  const use = (from: TaxHead, to: TaxHead, cap?: Dec) => {
    let amt = Dec_min(C[from], L[to]);
    if (cap) amt = Dec_min(amt, cap);
    if (amt.lte(0)) return;
    C[from] = C[from].minus(amt);
    L[to] = L[to].minus(amt);
    paid[to][from] = paid[to][from].plus(amt);
  };
  use('igst', 'igst');
  if (C.igst.gt(0)) {
    use('igst', 'cgst', Dec_max(ZERO(), L.cgst.minus(C.cgst)));
    use('igst', 'sgst', Dec_max(ZERO(), L.sgst.minus(C.sgst)));
    use('igst', 'cgst');
    use('igst', 'sgst');
  }
  use('cgst', 'cgst');
  use('sgst', 'sgst');
  use('cgst', 'igst');
  use('sgst', 'igst');
  use('cess', 'cess');
  return { paid, cash: L, creditLeft: C };
}

const taxZero = (t: TaxD): boolean => TAX_HEADS.every((h) => t[h].isZero());

const Dec_min = (a: Dec, b: Dec): Dec => (a.lt(b) ? a : b);
const Dec_max = (a: Dec, b: Dec): Dec => (a.gt(b) ? a : b);

// ── Build ─────────────────────────────────────────────────────────────

export type Gstr3bProblemCode =
  | 'gstr1_blocking'
  | 'reconciliation_mismatch'
  | 'place_of_supply_unknown'
  | 'nil_rated_outward'
  | 'outward_negative'
  | 'net_itc_negative'
  | 'itc_blocked_other'
  | 'itc_lapsed'
  | 'rcm_not_tracked'
  | 'debit_note_reversal';

/** Problems to fix before the CA files. */
export const GSTR3B_BLOCKING_PROBLEMS: readonly Gstr3bProblemCode[] = [
  'gstr1_blocking',
  'reconciliation_mismatch',
  'place_of_supply_unknown',
  // A negative outward head can't go on the portal and nothing carries it.
  'outward_negative',
];

export interface Gstr3bProblem {
  code: Gstr3bProblemCode;
  blocking: boolean;
  count: number;
  /** Up to five document references (never a supplier or a buyer). */
  examples: string[];
}

export interface Gstr3bValueHeads extends TaxN {
  taxableValue: number;
}

export interface Gstr3bResult {
  table31: {
    a: Gstr3bValueHeads;
    b: Gstr3bValueHeads;
    c: { taxableValue: number };
    d: Gstr3bValueHeads;
    e: { taxableValue: number };
  };
  table311: {
    /** (i) supplies on which the operator pays tax as the supplier (we are not one). */
    ecoPays: Gstr3bValueHeads;
    /** (ii) our supplies through an operator under s.9(5): value only. */
    throughEco: { taxableValue: number };
  };
  table32: {
    unregistered: Array<{ pos: string; taxableValue: number; igst: number }>;
  };
  table4: {
    available: {
      importGoods: TaxN;
      importServices: TaxN;
      reverseCharge: TaxN;
      isd: TaxN;
      allOther: TaxN;
    };
    reversed: { rules: TaxN; others: TaxN };
    net: TaxN;
    ineligible: { reclaimed: TaxN; section16_4: TaxN };
  };
  table5: {
    exemptNil: { inter: number; intra: number };
    nonGst: { inter: number; intra: number };
  };
  table61: {
    rows: Array<{
      head: TaxHead;
      payable: number;
      paidByItc: TaxN;
      paidInCash: number;
    }>;
    /** Credit carried forward after the set-off. */
    creditLeft: TaxN;
    /** Tax under reverse charge, payable in cash only (3.1(d); none tracked). */
    reverseChargeCash: TaxN;
  };
  reconciliation: {
    gstr1: Gstr1Heads;
    gstr3b: Gstr1Heads;
    matches: boolean;
  };
  problems: Gstr3bProblem[];
}

export interface Gstr3bInput {
  gstin: string;
  /** The same month's GSTR-1 (RX-26), built for the same outlets. */
  gstr1: {
    file: Gstr1File;
    net: Gstr1Heads;
    ecoNetValue: number;
    /** GSTR-1's blocking problems, by code and count. */
    blocking: Array<{ code: string; count: number }>;
  };
  itcDocs: readonly ItcDoc[];
}

const STATE = /^(3[0-8]|[12][0-9]|0[1-9]|97)$/;

const valueHeads = (taxable: Dec, tax: TaxD): Gstr3bValueHeads => ({
  taxableValue: money(taxable),
  ...outTax(tax),
});

export function buildGstr3b(input: Gstr3bInput): Gstr3bResult {
  const ownState = input.gstin.slice(0, 2);
  const problems = new Map<
    Gstr3bProblemCode,
    { count: number; examples: string[] }
  >();
  const flag = (code: Gstr3bProblemCode, example?: string, count = 1) => {
    const p = problems.get(code) ?? { count: 0, examples: [] };
    p.count += count;
    if (example && p.examples.length < 5 && !p.examples.includes(example)) {
      p.examples.push(example);
    }
    problems.set(code, p);
  };

  // ── 3.1 / 3.2 from the GSTR-1 file ──
  const outward = outwardFromGstr1(input.gstr1.file);
  const a = outward.taxable;
  if (!outward.nil.isZero()) flag('nil_rated_outward');
  const unregistered = [...outward.unregisteredInter.entries()]
    .filter(([, r]) => !r.taxable.isZero() || !r.igst.isZero())
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([pos, r]) => {
      // An inter-state B2C row on our own state is GSTR-1's fallback for a
      // guest whose state Luna doesn't record (GSTR-1 flags it too).
      if (!STATE.test(pos) || pos === ownState) {
        flag('place_of_supply_unknown', pos || undefined);
      }
      return { pos, taxableValue: money(r.taxable), igst: money(r.igst) };
    });

  // Reconciliation: 3.1(a) + 3.1(c) equals GSTR-1's net to the paisa.
  const g = input.gstr1.net;
  const b3: Gstr1Heads = {
    taxableValue: money(a.taxable.plus(outward.nil)),
    igst: money(a.tax.igst),
    cgst: money(a.tax.cgst),
    sgst: money(a.tax.sgst),
    cess: money(a.tax.cess),
    totalTax: money(
      a.tax.igst.plus(a.tax.cgst).plus(a.tax.sgst).plus(a.tax.cess),
    ),
  };
  const matches = (
    ['taxableValue', 'igst', 'cgst', 'sgst', 'cess', 'totalTax'] as const
  ).every((k) => dec(g[k]).minus(dec(b3[k])).abs().lt('0.005'));
  if (!matches) flag('reconciliation_mismatch');
  for (const b of input.gstr1.blocking) {
    if (b.code === 'reconciliation_mismatch') continue;
    flag('gstr1_blocking', b.code, b.count);
  }

  // ── Table 4 ──
  const allOther = zeroTax();
  const revRules = zeroTax();
  const revOthers = zeroTax();
  const lapsed = zeroTax();
  const nilInter = { v: ZERO() };
  const nilIntra = { v: ZERO() };
  for (const d of input.itcDocs) {
    for (const p of d.parts) {
      switch (p.treatment) {
        case 'eligible':
          addTax(allOther, p.tax);
          break;
        case 'blocked_17_5':
          addTax(allOther, p.tax);
          addTax(revRules, p.tax);
          break;
        case 'blocked_other':
          addTax(allOther, p.tax);
          addTax(revOthers, p.tax);
          if (!taxZero(p.tax)) flag('itc_blocked_other', d.reference);
          break;
        case 'lapsed_16_4':
          addTax(lapsed, p.tax);
          if (!taxZero(p.tax)) flag('itc_lapsed', d.reference);
          break;
        case 'not_itc':
          break;
      }
    }
    addTax(revOthers, d.reversal);
    if (!taxZero(d.reversal)) flag('debit_note_reversal', d.reference);
    if (!d.nilInward.isZero()) {
      const inter =
        d.supplyType === 'inter' ||
        (d.supplyType === null &&
          !!d.supplierState &&
          d.supplierState !== ownState);
      const bucket = inter ? nilInter : nilIntra;
      bucket.v = bucket.v.plus(d.nilInward);
    }
  }
  const net = zeroTax();
  addTax(net, allOther);
  addTax(net, revRules, -1);
  addTax(net, revOthers, -1);

  // ── Table 6.1 ──
  const liability = zeroTax();
  addTax(liability, a.tax);
  for (const h of TAX_HEADS) {
    if (liability[h].isNegative()) {
      flag('outward_negative', h.toUpperCase());
      liability[h] = ZERO();
    }
  }
  const credit = zeroTax();
  for (const h of TAX_HEADS) {
    if (net[h].isNegative()) {
      // More reversed than available: the excess is paid like tax.
      flag('net_itc_negative', h.toUpperCase());
      liability[h] = liability[h].plus(net[h].negated());
    } else {
      credit[h] = net[h];
    }
  }
  const s = setOffTax(liability, credit);
  flag('rcm_not_tracked');

  const zeroN = outTax(zeroTax());
  return {
    table31: {
      a: valueHeads(a.taxable, a.tax),
      b: valueHeads(ZERO(), zeroTax()),
      c: { taxableValue: money(outward.nil) },
      d: valueHeads(ZERO(), zeroTax()),
      e: { taxableValue: 0 },
    },
    table311: {
      ecoPays: valueHeads(ZERO(), zeroTax()),
      throughEco: { taxableValue: input.gstr1.ecoNetValue },
    },
    table32: { unregistered },
    table4: {
      available: {
        importGoods: zeroN,
        importServices: zeroN,
        reverseCharge: zeroN,
        isd: zeroN,
        allOther: outTax(allOther),
      },
      reversed: { rules: outTax(revRules), others: outTax(revOthers) },
      net: outTax(net),
      ineligible: { reclaimed: zeroN, section16_4: outTax(lapsed) },
    },
    table5: {
      exemptNil: { inter: money(nilInter.v), intra: money(nilIntra.v) },
      nonGst: { inter: 0, intra: 0 },
    },
    table61: {
      rows: TAX_HEADS.map((h) => ({
        head: h,
        payable: money(liability[h]),
        paidByItc: outTax(s.paid[h]),
        paidInCash: money(s.cash[h]),
      })),
      creditLeft: outTax(s.creditLeft),
      reverseChargeCash: zeroN,
    },
    reconciliation: { gstr1: g, gstr3b: b3, matches },
    problems: [...problems.entries()].map(([code, p]) => ({
      code,
      blocking: GSTR3B_BLOCKING_PROBLEMS.includes(code),
      count: p.count,
      examples: p.examples,
    })),
  };
}

// ── Reference JSON ────────────────────────────────────────────────────

/**
 * The return in the GSTN GSTR-3B save-API key names (`sup_details`,
 * `inter_sup`, `itc_elg`, `inward_sup`, `eco_dtls`), for the CA to key in
 * or hand to a GSP. **Not schema-validated:** GSTN publishes no vendorable
 * schema for taxpayers and the portal has no GSTR-3B JSON upload, so this
 * is a reference document (`GSTR3B_FORMAT`), not a filing file. Table 6.1
 * (`tx_pmt`) is left out: the portal computes it from the ledgers.
 */
export function gstr3bReferenceJson(
  gstin: string,
  fp: string,
  r: Gstr3bResult,
): Record<string, unknown> {
  const v = (h: Gstr3bValueHeads) => ({
    txval: h.taxableValue,
    iamt: h.igst,
    camt: h.cgst,
    samt: h.sgst,
    csamt: h.cess,
  });
  const t = (ty: string, h: TaxN) => ({
    ty,
    iamt: h.igst,
    camt: h.cgst,
    samt: h.sgst,
    csamt: h.cess,
  });
  const t4 = r.table4;
  return {
    gstin,
    ret_period: fp,
    sup_details: {
      osup_det: v(r.table31.a),
      osup_zero: {
        txval: r.table31.b.taxableValue,
        iamt: r.table31.b.igst,
        csamt: r.table31.b.cess,
      },
      osup_nil_exmp: { txval: r.table31.c.taxableValue },
      isup_rev: v(r.table31.d),
      osup_nongst: { txval: r.table31.e.taxableValue },
    },
    eco_dtls: {
      eco_sup: v(r.table311.ecoPays),
      eco_reg_sup: { txval: r.table311.throughEco.taxableValue },
    },
    inter_sup: {
      unreg_details: r.table32.unregistered.map((u) => ({
        pos: u.pos,
        txval: u.taxableValue,
        iamt: u.igst,
      })),
      comp_details: [],
      uin_details: [],
    },
    itc_elg: {
      itc_avl: [
        t('IMPG', t4.available.importGoods),
        t('IMPS', t4.available.importServices),
        t('ISRC', t4.available.reverseCharge),
        t('ISD', t4.available.isd),
        t('OTH', t4.available.allOther),
      ],
      itc_rev: [t('RUL', t4.reversed.rules), t('OTH', t4.reversed.others)],
      itc_net: {
        iamt: t4.net.igst,
        camt: t4.net.cgst,
        samt: t4.net.sgst,
        csamt: t4.net.cess,
      },
      // 4D(1) reclaimed, 4D(2) s.16(4) / place-of-supply restricted.
      itc_inelg: [
        t('RUL', t4.ineligible.reclaimed),
        t('OTH', t4.ineligible.section16_4),
      ],
    },
    inward_sup: {
      isup_details: [
        {
          ty: 'GST',
          inter: r.table5.exemptNil.inter,
          intra: r.table5.exemptNil.intra,
        },
        {
          ty: 'NONGST',
          inter: r.table5.nonGst.inter,
          intra: r.table5.nonGst.intra,
        },
      ],
    },
  };
}

import { Prisma } from '@prisma/client';
import {
  DELIVERY_FEE_TAX_LINE_ID,
  GST_B2CL_INVOICE_THRESHOLD,
  type EinvoiceAatoBand,
} from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import {
  ZERO,
  breakdownItems,
  dec,
  money,
  orderTax,
  orderTaxableValue,
  pricingOf,
  type Dec,
} from '../utils/tax-value';
import { hsnDescription, type BuyerForReturn } from '../utils/gst-return';
import type { CreditNoteRow } from '../utils/credit-notes';
import {
  creditNoteLines,
  invoiceLines,
  type IrpLine,
  type ReturnedLine,
} from '../einvoice/irp/irp-payload';
import {
  buildDocIssue,
  type Gstr1DocDetail,
  type Gstr1DocRow,
  type IssuedDocument,
} from './gstr1-doc-issue';

/**
 * RX-26: GSTR-1 as the GST offline tool writes it, for one GSTIN and one
 * month, over every outlet on it (docs/tax/gstr1.md). Pure: the service
 * loads each outlet's invoices, credit notes and numbered documents and
 * passes them in; nothing here reads a clock, the database or the network,
 * and nothing here logs (the file carries buyers' GSTINs).
 *
 * **Schema (pinned):** GSTN "GSTR1 – Save GSTR1 data" **v4.1** (published
 * 04-02-2025), the shape the official GST Offline Tool **3.2.4** writes and
 * the portal's "Upload JSON" takes; vendored verbatim in
 * `./schema/gstn-gstr1-save-v4.1-schema.json` and validated in tests. The
 * header `version` is the tool's, {@link GSTR1_FILE_VERSION}.
 *
 * Money (to the paisa, and equal to the GST summary):
 *  - an invoice's items are its tax breakdown lines grouped by rate; each
 *    head is the invoice's own head total split over its lines
 *    (`creditNoteLines` with the whole invoice as the "note"), so every
 *    section adds up to exactly what the GST summary reports;
 *  - a credit note is the same note the summary counts (`creditNoteFor`),
 *    split over the invoice lines (pro-rata) or the returned lines (ORD-4);
 *  - classification is the summary's: a buyer with a GSTIN → B2B (4A) and
 *    its notes CDNR (9B); an inter-state invoice above the B2CL limit with
 *    no GSTIN → B2CL (5) and its notes CDNUR; the rest B2CS (7), whose
 *    credit notes reduce the B2CS row of their rate and place of supply in
 *    the month the note is issued (the portal takes negative B2CS values);
 *  - Table 12 is per HSN, rate and unit, split B2B / B2C (Phase III), net
 *    of credit notes; a code shorter than the AATO minimum (4 digits up to
 *    ₹5 cr, else 6) is a problem;
 *  - app orders under s.9(5) are Table 14(b) (`supeco.paytx`) per operator
 *    GSTIN, value only (**CA to confirm**, as AG-04);
 *  - Table 13 (`doc_issue`) from {@link buildDocIssue}.
 */

/** The `version` header the GST Offline Tool 3.2.4 writes. */
export const GSTR1_FILE_VERSION = 'GST3.2.4';
/** The GSTN save schema the file follows (vendored in `./schema`). */
export const GSTR1_SCHEMA_VERSION = 'v4.1';

export type Gstr1ProblemCode =
  | 'hsn_missing'
  | 'hsn_too_short'
  | 'number_missing'
  | 'number_too_long'
  | 'place_of_supply_unknown'
  | 'igst_same_state'
  | 'operator_gstin_missing'
  | 'number_duplicate'
  | 'invoice_date_outside_period'
  | 'tax_split_derived'
  | 'reconciliation_mismatch';

/** Problems that make the portal refuse the file (fix before filing). */
export const GSTR1_BLOCKING_PROBLEMS: readonly Gstr1ProblemCode[] = [
  'hsn_missing',
  'hsn_too_short',
  'number_missing',
  'number_too_long',
  'place_of_supply_unknown',
  'operator_gstin_missing',
  'number_duplicate',
  'invoice_date_outside_period',
  'reconciliation_mismatch',
];

export interface Gstr1Problem {
  code: Gstr1ProblemCode;
  blocking: boolean;
  count: number;
  /** Up to five document numbers or HSN codes (never a buyer). */
  examples: string[];
}

export interface Gstr1Invoice {
  id: string;
  orderNumber: string;
  invoiceNumber: string | null;
  /** The invoice date (the document's own; the summary's `invoiceDate`). */
  invoicedAt: Date;
  customerId: string | null;
  pricing: unknown;
  items: unknown;
  taxRegime?: string | null;
  channel?: string | null;
  /** RX-24: the IRP's IRN and acknowledgement date for a B2B invoice. */
  einvoice?: { irn: string; ackDate: Date } | null;
}

export interface Gstr1CreditNote {
  /** The note as the GST summary counts it (`creditNoteFor`). */
  note: CreditNoteRow;
  /** The invoice it is against. */
  order: {
    customerId: string | null;
    pricing: unknown;
    items: unknown;
  };
  /** ORD-4: the returned lines of a line return; null = an amount refund. */
  returned: ReturnedLine[] | null;
  /**
   * A return settled over several tenders issues one note per refund, each
   * with the whole return's lines: only one of them counts the units in
   * Table 12 (default true).
   */
  countsQuantity?: boolean;
  einvoice?: { irn: string; ackDate: Date } | null;
}

export interface Gstr1EcoSupply {
  channel: string;
  /** Taxable value (positive for an order, negative for a refund). */
  value: Dec;
}

/**
 * RX-11: a transfer invoice (B2B to the entity's other GSTIN) or its credit
 * note (CDNR), with its own lines and heads (already per line, per head).
 */
export interface Gstr1TransferDoc {
  kind: 'invoice' | 'credit_note';
  number: string;
  /** `YYYY-MM-DD`. */
  date: string;
  ctin: string;
  inter: boolean;
  value: Dec;
  lines: IrpLine[];
  einvoice?: { irn: string; ackDate: Date } | null;
}

export interface Gstr1Outlet {
  outletId: string;
  timeZone: string;
  /** SAC 996331 for food service (`defaultHsnFor`); null = none. */
  defaultHsn: string | null;
  invoices: readonly Gstr1Invoice[];
  creditNotes: readonly Gstr1CreditNote[];
  buyers: ReadonlyMap<string, BuyerForReturn>;
  /** AG-04: each app's operator GSTIN (Settings › Online apps). */
  operatorGstins: ReadonlyMap<string, string | null>;
  /** AG-04: 9(5) app orders and their refunds in the period. */
  ecoSupplies: readonly Gstr1EcoSupply[];
  /** Numbered documents issued in the period (Table 13). */
  documents: readonly IssuedDocument[];
  /** RX-11: transfer invoices and credit notes issued in the period. */
  transferDocs?: readonly Gstr1TransferDoc[];
}

export interface Gstr1Input {
  gstin: string;
  /** `YYYY-MM`. */
  period: string;
  aatoBand: EinvoiceAatoBand | null;
  outlets: readonly Gstr1Outlet[];
  b2clThreshold?: number;
}

type ItmDet = {
  rt: number;
  txval: number;
  iamt?: number;
  camt?: number;
  samt?: number;
  csamt?: number;
};
type Itm = { num: number; itm_det: ItmDet };

export interface Gstr1File {
  gstin: string;
  fp: string;
  version: string;
  hash: string;
  b2b?: Array<{ ctin: string; inv: Array<Record<string, unknown>> }>;
  b2cl?: Array<{ pos: string; inv: Array<Record<string, unknown>> }>;
  b2cs?: Array<Record<string, unknown>>;
  cdnr?: Array<{ ctin: string; nt: Array<Record<string, unknown>> }>;
  cdnur?: Array<Record<string, unknown>>;
  supeco?: { paytx: Array<Record<string, unknown>> };
  hsn?: {
    hsn_b2b?: Array<Record<string, unknown>>;
    hsn_b2c?: Array<Record<string, unknown>>;
  };
  doc_issue?: { doc_det: Gstr1DocDetail[] };
}

export interface Gstr1Heads {
  taxableValue: number;
  igst: number;
  cgst: number;
  /** SGST or UTGST. */
  sgst: number;
  cess: number;
  totalTax: number;
}

export interface Gstr1SectionTotal extends Gstr1Heads {
  section: 'b2b' | 'b2cl' | 'b2cs' | 'cdnr' | 'cdnur' | 'hsn_b2b' | 'hsn_b2c';
  /** Invoices or notes (B2CS: rows; HSN: rows). */
  count: number;
}

export interface Gstr1Result {
  file: Gstr1File;
  sections: Gstr1SectionTotal[];
  /** Invoices in the period (B2B + B2CL + B2CS before credit notes). */
  invoices: Gstr1Heads & { count: number };
  /** Credit notes in the period (CDNR + CDNUR + B2CS adjustments). */
  creditNotes: Gstr1Heads & { count: number };
  /** Invoices − credit notes: equals the GST summary's `net`. */
  net: Gstr1Heads;
  /** AG-04: Table 14(b) net value. */
  ecoNetValue: number;
  documents: Gstr1DocRow[];
  problems: Gstr1Problem[];
  /** Minimum HSN digits applied (4 up to ₹5 cr AATO, else 6). */
  hsnMinDigits: 4 | 6;
}

// ── Heads ──────────────────────────────────────────────────────────────

class Heads {
  taxable = ZERO();
  igst = ZERO();
  cgst = ZERO();
  sgst = ZERO();
  cess = ZERO();

  addLine(l: IrpLine, sign = 1) {
    this.taxable = this.taxable.plus(l.taxableValue.times(sign));
    this.igst = this.igst.plus(l.igst.times(sign));
    this.cgst = this.cgst.plus(l.cgst.times(sign));
    this.sgst = this.sgst.plus(l.sgst.times(sign));
    this.cess = this.cess.plus(l.cess.times(sign));
  }

  addHeads(h: Heads, sign = 1) {
    this.taxable = this.taxable.plus(h.taxable.times(sign));
    this.igst = this.igst.plus(h.igst.times(sign));
    this.cgst = this.cgst.plus(h.cgst.times(sign));
    this.sgst = this.sgst.plus(h.sgst.times(sign));
    this.cess = this.cess.plus(h.cess.times(sign));
  }

  get tax(): Dec {
    return this.igst.plus(this.cgst).plus(this.sgst).plus(this.cess);
  }

  out(): Gstr1Heads {
    return {
      taxableValue: money(this.taxable),
      igst: money(this.igst),
      cgst: money(this.cgst),
      sgst: money(this.sgst),
      cess: money(this.cess),
      totalTax: money(this.tax),
    };
  }
}

const n2 = (d: Dec) => money(d);

/** `2026-10-25` → `25-10-2026` (the GSTR-1 date). */
export function gstr1Date(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}-${m}-${y}`;
}

/** `2026-10` → `102026` (the GSTR-1 return period). */
export function gstr1Period(period: string): string {
  const [y, m] = period.split('-');
  return `${m}${y}`;
}

/** The GSTR-1 invoice number rule: 1–16 characters of `A-Z 0-9 / -`. */
const INUM = /^(?=.{1,16}$)([/\-0]*[a-zA-Z0-9/-]*[a-zA-Z1-9]+[a-zA-Z0-9/-]*)$/;

/**
 * An invoice's lines whose heads add up to the invoice's own head totals
 * exactly (the GST summary's figures): the breakdown lines, each head
 * re-split over them in proportion; a legacy invoice without a breakdown
 * is one line at its rate.
 */
export function invoiceItems(
  pricing: unknown,
  items: unknown,
  defaultHsn: string | null,
): IrpLine[] {
  const p = pricingOf(pricing);
  const taxable = orderTaxableValue(pricing);
  const tax = orderTax(pricing);
  const components = componentsOrHalves(
    tax.total,
    Object.fromEntries(
      Object.entries(tax.components).map(([k, v]) => [k, v.toNumber()]),
    ),
  );
  let lines = invoiceLines(pricing, items, defaultHsn);
  if (breakdownItems(p).length === 0) {
    lines = [
      {
        name: 'Item',
        hsn: defaultHsn,
        quantity: 0,
        taxableValue: taxable,
        rate: Number(p.taxRate) || 0,
        cgst: ZERO(),
        sgst: ZERO(),
        igst: ZERO(),
        cess: ZERO(),
      },
    ];
  }
  return creditNoteLines(lines, {
    taxableValue: taxable.toNumber(),
    components,
  });
}

/**
 * A document's heads. A legacy row with tax but no component split (before
 * TAX-1 stored `componentTotals`) is split CGST/SGST in halves (the odd
 * paisa on SGST): Luna's pre-breakdown rows were all intra-state. The
 * builder flags it (`tax_split_derived`).
 */
export function componentsOrHalves(
  total: Dec,
  components: Record<string, number>,
): Record<string, number> {
  const sum = Object.values(components).reduce(
    (t, v) => t.plus(dec(v)),
    ZERO(),
  );
  if (!sum.isZero() || !total.greaterThan(0)) return components;
  const cgst = total.dividedBy(2).toDecimalPlaces(2, Prisma.Decimal.ROUND_DOWN);
  return { CGST: cgst.toNumber(), SGST: total.minus(cgst).toNumber() };
}

const hasNoSplit = (total: Dec, components: Record<string, unknown>) =>
  total.greaterThan(0) &&
  Object.values(components).every((v) => dec(v).isZero());

/** Lines grouped by rate as GSTR-1 items (`num` 1…n, rate ascending). */
function itemsByRate(
  lines: readonly IrpLine[],
  inter: boolean,
  b2cl = false,
): Itm[] {
  const byRate = new Map<number, Heads>();
  for (const l of lines) {
    const h = byRate.get(l.rate) ?? new Heads();
    h.addLine(l);
    byRate.set(l.rate, h);
  }
  return [...byRate.entries()]
    .sort(([a], [b]) => a - b)
    .map(([rt, h], i) => ({
      num: i + 1,
      itm_det: b2cl
        ? { rt, txval: n2(h.taxable), iamt: n2(h.igst), csamt: n2(h.cess) }
        : inter
          ? { rt, txval: n2(h.taxable), iamt: n2(h.igst), csamt: n2(h.cess) }
          : {
              rt,
              txval: n2(h.taxable),
              camt: n2(h.cgst),
              samt: n2(h.sgst),
              csamt: n2(h.cess),
            },
    }));
}

class Problems {
  private map = new Map<Gstr1ProblemCode, Set<string>>();
  private counts = new Map<Gstr1ProblemCode, number>();

  add(code: Gstr1ProblemCode, example?: string) {
    const set = this.map.get(code) ?? new Set<string>();
    if (example && !set.has(example)) {
      set.add(example);
      this.counts.set(code, (this.counts.get(code) ?? 0) + 1);
    } else if (!example) {
      this.counts.set(code, (this.counts.get(code) ?? 0) + 1);
    }
    this.map.set(code, set);
  }

  list(): Gstr1Problem[] {
    return [...this.map.entries()].map(([code, ex]) => ({
      code,
      blocking: GSTR1_BLOCKING_PROBLEMS.includes(code),
      count: this.counts.get(code) ?? ex.size,
      examples: [...ex].slice(0, 5),
    }));
  }
}

const STATE = /^(3[0-8]|[12][0-9]|0[1-9]|97)$/;

interface HsnAcc {
  code: string;
  rate: number;
  uqc: string;
  qty: Dec;
  names: Set<string>;
  heads: Heads;
}

export function buildGstr1(input: Gstr1Input): Gstr1Result {
  const threshold = dec(input.b2clThreshold ?? GST_B2CL_INVOICE_THRESHOLD);
  const supplierState = input.gstin.slice(0, 2);
  const minDigits: 4 | 6 = input.aatoBand === 'under_5cr' ? 4 : 6;
  const problems = new Problems();

  const b2b = new Map<string, Array<Record<string, unknown>>>();
  const b2cl = new Map<string, Array<Record<string, unknown>>>();
  const b2cs = new Map<
    string,
    { sply: 'INTRA' | 'INTER'; pos: string; rt: number; heads: Heads }
  >();
  const cdnr = new Map<string, Array<Record<string, unknown>>>();
  const cdnur: Array<Record<string, unknown>> = [];
  const hsnB2b = new Map<string, HsnAcc>();
  const hsnB2c = new Map<string, HsnAcc>();
  const sec = {
    b2b: new Heads(),
    b2cl: new Heads(),
    b2cs: new Heads(),
    cdnr: new Heads(),
    cdnur: new Heads(),
    b2csCn: new Heads(),
  };
  const counts = { b2b: 0, b2cl: 0, b2cs: 0, cdnr: 0, cdnur: 0, b2csCn: 0 };
  const eco = new Map<string, Dec>();
  const docs: IssuedDocument[] = [];

  const seen = new Set<string>();
  const docNumber = (
    kind: 'inv' | 'note',
    raw: string | null,
    fallback: string,
  ): string => {
    const num = raw?.trim() || '';
    if (!num) problems.add('number_missing', fallback);
    const out = num || fallback;
    if (!INUM.test(out)) problems.add('number_too_long', out);
    // Two outlets on one GSTIN printing one number (a shared prefix).
    const key = `${kind}|${out.toUpperCase()}`;
    if (seen.has(key)) problems.add('number_duplicate', out);
    seen.add(key);
    return out;
  };

  const addHsn = (
    tab: Map<string, HsnAcc>,
    lines: readonly IrpLine[],
    sign: 1 | -1,
    qtyOf: (l: IrpLine) => number,
  ) => {
    for (const l of lines) {
      const code = (l.hsn ?? '').replace(/\s+/g, '');
      if (!/^\d{2,8}$/.test(code)) {
        problems.add('hsn_missing', l.name);
        continue;
      }
      if (code.length < minDigits) problems.add('hsn_too_short', code);
      const service = code.startsWith('99');
      const uqc = service ? 'NA' : 'NOS';
      const key = `${code}|${l.rate}|${uqc}`;
      const acc = tab.get(key) ?? {
        code,
        rate: l.rate,
        uqc,
        qty: ZERO(),
        names: new Set<string>(),
        heads: new Heads(),
      };
      if (l.name) acc.names.add(l.name);
      if (!service) acc.qty = acc.qty.plus(dec(qtyOf(l)).times(sign));
      acc.heads.addLine(l, sign);
      tab.set(key, acc);
    }
  };

  /** Classify an invoice the way the GST summary does. */
  const classify = (
    outlet: Gstr1Outlet,
    customerId: string | null,
    pricing: unknown,
  ):
    | { kind: 'b2b'; ctin: string; pos: string; inter: boolean }
    | { kind: 'b2cl'; pos: string }
    | { kind: 'b2cs'; pos: string; inter: boolean } => {
    const buyer = customerId ? outlet.buyers.get(customerId) : undefined;
    const tax = orderTax(pricing);
    const inter = (tax.components.IGST ?? ZERO()).greaterThan(0);
    const value = dec(pricingOf(pricing).total);
    if (buyer?.gstin) {
      const buyerState = buyer.gstin.slice(0, 2);
      return {
        kind: 'b2b',
        ctin: buyer.gstin,
        pos: inter ? buyerState : supplierState,
        inter,
      };
    }
    // B2C inter-state: Luna doesn't record the guest's state, so the
    // place of supply is unknown (a problem the CA fixes in the tool).
    if (inter && value.greaterThan(threshold)) {
      return { kind: 'b2cl', pos: '' };
    }
    return { kind: 'b2cs', pos: inter ? '' : supplierState, inter };
  };

  const posOrProblem = (pos: string, number: string): string => {
    if (STATE.test(pos)) return pos;
    problems.add('place_of_supply_unknown', number);
    return supplierState;
  };

  const b2csRow = (sply: 'INTRA' | 'INTER', pos: string, rt: number) => {
    const key = `${sply}|${pos}|${rt}`;
    const row = b2cs.get(key) ?? { sply, pos, rt, heads: new Heads() };
    b2cs.set(key, row);
    return row;
  };

  const irnFields = (
    e: { irn: string; ackDate: Date } | null | undefined,
    tz: string,
  ) =>
    e?.irn && e.ackDate
      ? {
          irn: e.irn,
          irngendate: gstr1Date(formatDateOnlyInTz(e.ackDate, tz)),
          srctyp: 'e-Invoice',
        }
      : {};

  for (const outlet of input.outlets) {
    const tz = outlet.timeZone;
    docs.push(...outlet.documents);
    for (const e of outlet.ecoSupplies) {
      eco.set(e.channel, (eco.get(e.channel) ?? ZERO()).plus(e.value));
    }

    for (const inv of outlet.invoices) {
      if (inv.taxRegime === 'ecom_9_5') continue; // the service passes them as eco
      const number = docNumber('inv', inv.invoiceNumber, inv.orderNumber);
      const day = formatDateOnlyInTz(inv.invoicedAt, tz);
      const date = gstr1Date(day);
      if (
        hasNoSplit(
          orderTax(inv.pricing).total,
          orderTax(inv.pricing).components,
        )
      ) {
        problems.add('tax_split_derived', number);
      }
      const lines = invoiceItems(inv.pricing, inv.items, outlet.defaultHsn);
      const value = n2(dec(pricingOf(inv.pricing).total));
      const c = classify(outlet, inv.customerId, inv.pricing);
      const qty = (l: IrpLine) =>
        l.itemId === DELIVERY_FEE_TAX_LINE_ID ? 0 : l.quantity;
      // OFF-05a: an offline sale supplied in the period but invoiced after
      // it is in this return (tax point) with a later invoice date, which
      // the portal refuses in B2B / B2CL.
      if (c.kind !== 'b2cs' && day.slice(0, 7) !== input.period) {
        problems.add('invoice_date_outside_period', number);
      }
      if (c.kind === 'b2b') {
        if (c.inter && c.pos === supplierState) {
          problems.add('igst_same_state', number);
        }
        const list = b2b.get(c.ctin) ?? [];
        list.push({
          inum: number,
          idt: date,
          val: value,
          pos: posOrProblem(c.pos, number),
          rchrg: 'N',
          inv_typ: 'R',
          ...irnFields(inv.einvoice, tz),
          itms: itemsByRate(lines, c.inter),
        });
        b2b.set(c.ctin, list);
        for (const l of lines) sec.b2b.addLine(l);
        counts.b2b += 1;
        addHsn(hsnB2b, lines, 1, qty);
      } else if (c.kind === 'b2cl') {
        const pos = posOrProblem(c.pos, number);
        const list = b2cl.get(pos) ?? [];
        list.push({
          inum: number,
          idt: date,
          val: value,
          itms: itemsByRate(lines, true, true),
        });
        b2cl.set(pos, list);
        for (const l of lines) sec.b2cl.addLine(l);
        counts.b2cl += 1;
        addHsn(hsnB2c, lines, 1, qty);
      } else {
        const pos = posOrProblem(c.pos, number);
        for (const l of lines) {
          b2csRow(c.inter ? 'INTER' : 'INTRA', pos, l.rate).heads.addLine(l);
          sec.b2cs.addLine(l);
        }
        counts.b2cs += 1;
        addHsn(hsnB2c, lines, 1, qty);
      }
    }

    for (const cn of outlet.creditNotes) {
      const number = docNumber(
        'note',
        cn.note.creditNoteNumber,
        `CN-${cn.note.refundId.slice(0, 8)}`,
      );
      const date = gstr1Date(cn.note.refundDate);
      const noSplit = hasNoSplit(dec(cn.note.totalTax), cn.note.components);
      if (noSplit) problems.add('tax_split_derived', number);
      const n = noSplit
        ? {
            ...cn.note,
            components: componentsOrHalves(dec(cn.note.totalTax), {}),
          }
        : cn.note;
      const base = invoiceItems(
        cn.order.pricing,
        cn.order.items,
        outlet.defaultHsn,
      );
      // A line return whose lines aren't found on the invoice (no return
      // row) is split pro-rata instead of being dropped.
      let returned = cn.returned;
      let lines = creditNoteLines(base, n, returned);
      if (returned && lines.length === 0) {
        returned = null;
        lines = creditNoteLines(base, n, null);
      }
      // A pro-rata note returned no units; a line return its own (once).
      const countsQty = !!returned && cn.countsQuantity !== false;
      const qty = (l: IrpLine) =>
        countsQty && l.itemId !== DELIVERY_FEE_TAX_LINE_ID ? l.quantity : 0;
      const c = classify(outlet, cn.order.customerId, cn.order.pricing);
      if (c.kind === 'b2b') {
        const list = cdnr.get(c.ctin) ?? [];
        list.push({
          ntty: 'C',
          nt_num: number,
          nt_dt: date,
          val: n.value,
          pos: posOrProblem(c.pos, number),
          rchrg: 'N',
          inv_typ: 'R',
          ...irnFields(cn.einvoice, tz),
          itms: itemsByRate(lines, c.inter),
        });
        cdnr.set(c.ctin, list);
        for (const l of lines) sec.cdnr.addLine(l);
        counts.cdnr += 1;
        addHsn(hsnB2b, lines, -1, qty);
      } else if (c.kind === 'b2cl') {
        cdnur.push({
          typ: 'B2CL',
          ntty: 'C',
          nt_num: number,
          nt_dt: date,
          val: n.value,
          pos: posOrProblem(c.pos, number),
          itms: itemsByRate(lines, true),
        });
        for (const l of lines) sec.cdnur.addLine(l);
        counts.cdnur += 1;
        addHsn(hsnB2c, lines, -1, qty);
      } else {
        const pos = posOrProblem(c.pos, number);
        for (const l of lines) {
          b2csRow(c.inter ? 'INTER' : 'INTRA', pos, l.rate).heads.addLine(
            l,
            -1,
          );
          sec.b2csCn.addLine(l);
        }
        counts.b2csCn += 1;
        addHsn(hsnB2c, lines, -1, qty);
      }
    }

    // RX-11: transfer invoices are B2B supplies to the entity's other
    // GSTIN (Table 4A), their credit notes CDNR (9B); both in HSN B2B.
    for (const t of outlet.transferDocs ?? []) {
      const invoice = t.kind === 'invoice';
      const number = docNumber(invoice ? 'inv' : 'note', t.number, t.number);
      const pos = posOrProblem(
        t.inter ? t.ctin.slice(0, 2) : supplierState,
        number,
      );
      if (t.date.slice(0, 7) !== input.period) {
        problems.add('invoice_date_outside_period', number);
      }
      const entry = {
        ...(invoice
          ? { inum: number, idt: gstr1Date(t.date) }
          : { ntty: 'C', nt_num: number, nt_dt: gstr1Date(t.date) }),
        val: n2(t.value),
        pos,
        rchrg: 'N',
        inv_typ: 'R',
        ...irnFields(t.einvoice, tz),
        itms: itemsByRate(t.lines, t.inter),
      };
      const tab = invoice ? b2b : cdnr;
      const list = tab.get(t.ctin) ?? [];
      list.push(entry);
      tab.set(t.ctin, list);
      for (const l of t.lines) (invoice ? sec.b2b : sec.cdnr).addLine(l);
      if (invoice) counts.b2b += 1;
      else counts.cdnr += 1;
      addHsn(hsnB2b, t.lines, invoice ? 1 : -1, (l) => l.quantity);
    }

    for (const e of outlet.ecoSupplies) {
      if (!outlet.operatorGstins.get(e.channel)) {
        problems.add('operator_gstin_missing', e.channel);
      }
    }
  }

  // ── Table 14(b) ──
  const operatorGstin = new Map<string, string>();
  for (const o of input.outlets) {
    for (const [ch, g] of o.operatorGstins) {
      if (g && !operatorGstin.has(ch)) operatorGstin.set(ch, g);
    }
  }
  const paytxByEtin = new Map<string, Dec>();
  let ecoNet = ZERO();
  for (const [channel, value] of eco) {
    ecoNet = ecoNet.plus(value);
    const etin = operatorGstin.get(channel);
    if (!etin) continue;
    paytxByEtin.set(etin, (paytxByEtin.get(etin) ?? ZERO()).plus(value));
  }

  // ── File ──
  const file: Gstr1File = {
    gstin: input.gstin,
    fp: gstr1Period(input.period),
    version: GSTR1_FILE_VERSION,
    hash: 'hash',
  };
  if (b2b.size) {
    file.b2b = [...b2b.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ctin, inv]) => ({ ctin, inv }));
  }
  if (b2cl.size) {
    file.b2cl = [...b2cl.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([pos, inv]) => ({ pos, inv }));
  }
  const b2csRows = [...b2cs.values()]
    .filter((r) => !r.heads.taxable.isZero() || !r.heads.tax.isZero())
    .sort(
      (a, b) =>
        a.sply.localeCompare(b.sply) ||
        a.pos.localeCompare(b.pos) ||
        a.rt - b.rt,
    );
  if (b2csRows.length) {
    file.b2cs = b2csRows.map((r) => ({
      sply_ty: r.sply,
      rt: r.rt,
      typ: 'OE',
      pos: r.pos,
      txval: n2(r.heads.taxable),
      ...(r.sply === 'INTER'
        ? { iamt: n2(r.heads.igst) }
        : { camt: n2(r.heads.cgst), samt: n2(r.heads.sgst) }),
      csamt: n2(r.heads.cess),
    }));
  }
  if (cdnr.size) {
    file.cdnr = [...cdnr.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ctin, nt]) => ({ ctin, nt }));
  }
  if (cdnur.length) file.cdnur = cdnur;
  if (paytxByEtin.size) {
    file.supeco = {
      paytx: [...paytxByEtin.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([etin, value]) => ({
          etin,
          suppval: n2(value),
          igst: 0,
          cgst: 0,
          sgst: 0,
          cess: 0,
          flag: 'N',
        })),
    };
  }
  const hsnRows = (tab: Map<string, HsnAcc>) =>
    [...tab.values()]
      // A row a credit note cancelled out entirely says nothing.
      .filter(
        (h) =>
          !h.qty.isZero() || !h.heads.taxable.isZero() || !h.heads.tax.isZero(),
      )
      .sort((a, b) => a.code.localeCompare(b.code) || a.rate - b.rate)
      .map((h, i) => ({
        num: i + 1,
        hsn_sc: h.code,
        desc: hsnDesc(h.code, h.names),
        uqc: h.uqc,
        qty: n2(h.qty),
        rt: h.rate,
        txval: n2(h.heads.taxable),
        iamt: n2(h.heads.igst),
        camt: n2(h.heads.cgst),
        samt: n2(h.heads.sgst),
        csamt: n2(h.heads.cess),
      }));
  const hb2b = hsnRows(hsnB2b);
  const hb2c = hsnRows(hsnB2c);
  if (hb2b.length || hb2c.length) {
    file.hsn = {
      ...(hb2b.length ? { hsn_b2b: hb2b } : {}),
      ...(hb2c.length ? { hsn_b2c: hb2c } : {}),
    };
  }
  const issue = buildDocIssue(docs);
  for (const r of issue.rows) {
    for (const n of [r.from, r.to]) {
      if (!INUM.test(n)) problems.add('number_too_long', n);
    }
  }
  if (issue.docDet.length) file.doc_issue = { doc_det: issue.docDet };

  // ── Totals ──
  const invoices = new Heads();
  invoices.addHeads(sec.b2b);
  invoices.addHeads(sec.b2cl);
  invoices.addHeads(sec.b2cs);
  const notes = new Heads();
  notes.addHeads(sec.cdnr);
  notes.addHeads(sec.cdnur);
  notes.addHeads(sec.b2csCn);
  const net = new Heads();
  net.addHeads(invoices);
  net.addHeads(notes, -1);
  const b2csNet = new Heads();
  b2csNet.addHeads(sec.b2cs);
  b2csNet.addHeads(sec.b2csCn, -1);
  const hsnTotal = (tab: Map<string, HsnAcc>) => {
    const h = new Heads();
    for (const r of tab.values()) h.addHeads(r.heads);
    return h;
  };

  return {
    file,
    sections: [
      { section: 'b2b', count: counts.b2b, ...sec.b2b.out() },
      { section: 'b2cl', count: counts.b2cl, ...sec.b2cl.out() },
      { section: 'b2cs', count: b2csRows.length, ...b2csNet.out() },
      { section: 'cdnr', count: counts.cdnr, ...sec.cdnr.out() },
      { section: 'cdnur', count: counts.cdnur, ...sec.cdnur.out() },
      { section: 'hsn_b2b', count: hb2b.length, ...hsnTotal(hsnB2b).out() },
      { section: 'hsn_b2c', count: hb2c.length, ...hsnTotal(hsnB2c).out() },
    ],
    invoices: {
      count: counts.b2b + counts.b2cl + counts.b2cs,
      ...invoices.out(),
    },
    creditNotes: {
      count: counts.cdnr + counts.cdnur + counts.b2csCn,
      ...notes.out(),
    },
    net: net.out(),
    ecoNetValue: n2(ecoNet),
    documents: issue.rows,
    problems: problems.list(),
    hsnMinDigits: minDigits,
  };
}

/**
 * The HSN row description: at most 30 characters of letters, digits,
 * spaces and `, . -` (the offline tool refuses other characters there).
 */
function hsnDesc(code: string, names: ReadonlySet<string>): string {
  return hsnDescription(code, names)
    .replace(/[^A-Za-z0-9 ,.-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 30)
    .trim();
}

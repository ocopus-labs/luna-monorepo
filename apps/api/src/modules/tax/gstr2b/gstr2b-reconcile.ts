import { Prisma } from '@prisma/client';
import {
  gstr2bInvoiceKey,
  indianFinancialYearOf,
  type Gstr2bDiffField,
  type Gstr2bDocType,
  type Gstr2bItcReason,
  type Gstr2bReconStatus,
  type Gstr2bSection,
} from '@ocopus/domain';

/**
 * RX-50: GSTR-2B against Luna's books, for one GSTIN and month
 * (docs/tax/gstr2b.md). Pure: the service loads both sides.
 *
 * **Keys.** A statement invoice matches a Luna document of the same supplier
 * GSTIN, the same April–March year of its date, and the same invoice number
 * under `gstr2bInvoiceKey` (letters and digits, leading zeros dropped). An
 * amendment (b2ba/cdnra) also matches on the number it amends. Luna's
 * documents are:
 *  - a posted purchase bill (RX-05) ↔ an invoice (b2b/b2ba/ecom/ecoma);
 *  - a transfer invoice received from the entity's other GSTIN (RX-11) ↔ an
 *    invoice, and its short credit note ↔ a credit note (cdnr), both by the
 *    sender's own number;
 *  - a debit note on a purchase return (RX-06) ↔ the supplier's credit note.
 *    Luna doesn't know the supplier's credit note number, so it matches on
 *    the supplier, the year and the amounts (each within the tolerance),
 *    oldest first, and says so (`matchedBy: 'amount'`).
 * Each document is matched once.
 *
 * **Verdicts** (`GSTR2B_RECON_STATUSES`): an amount (taxable value, each
 * head, cess) more than the tolerance apart, or another date, is a
 * `mismatch`; IGST where Luna has CGST+SGST shows as both heads differing.
 * A statement document with no ITC (`itcavl` N, or rejected on IMS) is
 * `itc_not_available` whether or not Luna has it. ISD documents and bills of
 * entry are `not_tracked` (Luna records neither). A Luna document that
 * counts in this month's GSTR-3B (RX-27's month rule) and isn't in the
 * statement is `missing_in_2b`, with the month of another imported
 * statement that has it (`otherPeriod`), so a timing difference reads as one.
 */

export type Dec = Prisma.Decimal;
const D = (v: Prisma.Decimal.Value) => new Prisma.Decimal(v);

export interface ReconHeads {
  taxable: Dec;
  igst: Dec;
  cgst: Dec;
  sgst: Dec;
  cess: Dec;
}

/** A statement document (a stored `gstr2b_rows` row). */
export interface StatementDoc {
  id: string;
  section: Gstr2bSection;
  rejected: boolean;
  supplierGstin: string | null;
  supplierName: string | null;
  supplierPeriod: string | null;
  supplierFiledOn: string | null;
  docType: Gstr2bDocType;
  docNumber: string;
  docKey: string;
  docDate: string;
  originalDocNumber: string | null;
  originalDocKey: string | null;
  originalDocDate: string | null;
  heads: ReconHeads;
  itcAvailable: boolean;
  itcReason: Gstr2bItcReason | null;
}

export type BooksDocKind =
  'bill' | 'debit_note' | 'transfer_invoice' | 'transfer_credit_note';

/** A Luna input-tax document on this GSTIN. */
export interface BooksDoc {
  kind: BooksDocKind;
  /** The bill, purchase return or stock transfer id. */
  id: string;
  outletId: string;
  outletName: string;
  /** Luna's own reference: `PB-0007`, the debit note or transfer number. */
  reference: string;
  supplierGstin: string;
  supplierName: string;
  /** The supplier's number (a bill), the sender's (a transfer), Luna's (a debit note). */
  docNumber: string;
  docDate: string;
  /** `YYYY-MM` the document counts in on GSTR-3B (RX-27), or null. */
  claimPeriod: string | null;
  heads: ReconHeads;
}

export interface ReconDocumentRef {
  kind: BooksDocKind;
  id: string;
  outletId: string;
  outletName: string;
  reference: string;
  docNumber: string;
  docDate: string;
  claimPeriod: string | null;
}

export interface ReconRow {
  status: Gstr2bReconStatus;
  /** Which side the row starts from. */
  source: 'gstr2b' | 'books';
  section: Gstr2bSection | null;
  supplierGstin: string | null;
  supplierName: string | null;
  docType: Gstr2bDocType | null;
  docNumber: string;
  docDate: string;
  originalDocNumber: string | null;
  supplierPeriod: string | null;
  supplierFiledOn: string | null;
  gstr2b: ReconHeads | null;
  books: ReconHeads | null;
  /** gstr2b − books, per amount (when both sides exist). */
  difference: ReconHeads | null;
  differences: Gstr2bDiffField[];
  itcAvailable: boolean | null;
  itcReason: Gstr2bItcReason | null;
  matchedBy: 'number' | 'amended_number' | 'amount' | null;
  document: ReconDocumentRef | null;
  /** `missing_in_2b`: another imported month's statement has it. */
  otherPeriod: string | null;
}

export interface ReconInput {
  period: string;
  /** Per amount, rupees (≥ 0). */
  tolerance: number;
  statement: readonly StatementDoc[];
  books: readonly BooksDoc[];
  /**
   * Keys (`docKeyOf`) found in the GSTIN's other imported months → that
   * month, for `otherPeriod`.
   */
  otherPeriods?: ReadonlyMap<string, string>;
}

export const zeroHeads = (): ReconHeads => ({
  taxable: D(0),
  igst: D(0),
  cgst: D(0),
  sgst: D(0),
  cess: D(0),
});

export function minusHeads(a: ReconHeads, b: ReconHeads): ReconHeads {
  return {
    taxable: a.taxable.minus(b.taxable),
    igst: a.igst.minus(b.igst),
    cgst: a.cgst.minus(b.cgst),
    sgst: a.sgst.minus(b.sgst),
    cess: a.cess.minus(b.cess),
  };
}

export function plusHeads(a: ReconHeads, b: ReconHeads): ReconHeads {
  return {
    taxable: a.taxable.plus(b.taxable),
    igst: a.igst.plus(b.igst),
    cgst: a.cgst.plus(b.cgst),
    sgst: a.sgst.plus(b.sgst),
    cess: a.cess.plus(b.cess),
  };
}

/**
 * What is compared. Not cess: Luna's bills, debit notes and transfers record
 * none (RX-05), so a supplier's cess would be a mismatch no one can fix in
 * Luna. Cess is still shown and totalled.
 */
const COMPARED_FIELDS = ['taxable', 'igst', 'cgst', 'sgst'] as const;

/** The compared amounts more than `tolerance` apart. */
export function headDiffs(
  a: ReconHeads,
  b: ReconHeads,
  tolerance: number,
): Gstr2bDiffField[] {
  const t = D(tolerance);
  return COMPARED_FIELDS.filter((f) => a[f].minus(b[f]).abs().greaterThan(t));
}

/** The matching key of a document: supplier · type family · FY · number. */
export function docKeyOf(
  supplierGstin: string,
  family: 'INV' | 'CN',
  date: string,
  key: string,
): string {
  return `${supplierGstin}|${family}|${indianFinancialYearOf(date)}|${key}`;
}

const familyOfBooks = (k: BooksDocKind): 'INV' | 'CN' | null =>
  k === 'bill' || k === 'transfer_invoice'
    ? 'INV'
    : k === 'transfer_credit_note'
      ? 'CN'
      : null;

const refOf = (b: BooksDoc): ReconDocumentRef => ({
  kind: b.kind,
  id: b.id,
  outletId: b.outletId,
  outletName: b.outletName,
  reference: b.reference,
  docNumber: b.docNumber,
  docDate: b.docDate,
  claimPeriod: b.claimPeriod,
});

const AMENDMENTS: ReadonlySet<Gstr2bSection> = new Set([
  'b2ba',
  'cdnra',
  'ecoma',
  'isda',
]);

const NOT_TRACKED: ReadonlySet<Gstr2bSection> = new Set([
  'isd',
  'isda',
  'impg',
  'impgsez',
]);

export function reconcileGstr2b(input: ReconInput): ReconRow[] {
  const tolerance = Math.max(0, input.tolerance);
  const byKey = new Map<string, BooksDoc[]>();
  const debitNotes: BooksDoc[] = [];
  for (const b of input.books) {
    const family = familyOfBooks(b.kind);
    if (!family) {
      debitNotes.push(b);
      continue;
    }
    const k = docKeyOf(
      b.supplierGstin,
      family,
      b.docDate,
      gstr2bInvoiceKey(b.docNumber),
    );
    byKey.set(k, [...(byKey.get(k) ?? []), b]);
  }
  debitNotes.sort((a, b) =>
    a.docDate === b.docDate
      ? a.reference.localeCompare(b.reference)
      : a.docDate.localeCompare(b.docDate),
  );
  const used = new Set<BooksDoc>();
  const take = (k: string): BooksDoc | null => {
    const hit = (byKey.get(k) ?? []).find((b) => !used.has(b));
    if (hit) used.add(hit);
    return hit ?? null;
  };

  const out: ReconRow[] = [];
  const matches = new Map<
    StatementDoc,
    { doc: BooksDoc; by: ReconRow['matchedBy'] }
  >();
  const tracked = input.statement.filter(
    (s) => !NOT_TRACKED.has(s.section) && s.supplierGstin,
  );

  // 1. By number (the document's own, then, for an amendment, the original).
  for (const pass of ['number', 'amended_number'] as const) {
    for (const s of tracked) {
      if (matches.has(s) || s.docType === 'DN') continue;
      const family = s.docType === 'CN' ? 'CN' : 'INV';
      const key = pass === 'number' ? s.docKey : s.originalDocKey;
      const date = pass === 'number' ? s.docDate : s.originalDocDate;
      if (!key || !date) continue;
      const hit = take(docKeyOf(s.supplierGstin, family, date, key));
      if (hit) matches.set(s, { doc: hit, by: pass });
    }
  }
  // 2. The supplier's credit notes against Luna's debit notes, by amount.
  //    Best fit first: every (credit note, debit note) pair of one supplier
  //    within the tolerance, the closest amounts, then the closest dates,
  //    taken greedily, so the order of the statement never decides. The
  //    debit note may be in the credit note's year or the year before (a
  //    March return credited in April).
  const pairs: Array<{ s: StatementDoc; d: BooksDoc; gap: Dec; days: number }> =
    [];
  for (const s of tracked) {
    if (matches.has(s) || s.docType !== 'CN') continue;
    const fy = indianFinancialYearOf(s.docDate);
    const prevFy = indianFinancialYearOf(
      `${Number(s.docDate.slice(0, 4)) - 1}${s.docDate.slice(4)}`,
    );
    for (const d of debitNotes) {
      const dFy = indianFinancialYearOf(d.docDate);
      if (
        used.has(d) ||
        d.supplierGstin !== s.supplierGstin ||
        (dFy !== fy && dFy !== prevFy) ||
        headDiffs(s.heads, d.heads, tolerance).length > 0
      ) {
        continue;
      }
      const diff = minusHeads(s.heads, d.heads);
      pairs.push({
        s,
        d,
        gap: COMPARED_FIELDS.reduce((g, f) => g.plus(diff[f].abs()), D(0)),
        days: Math.abs(
          Date.parse(`${s.docDate}T00:00:00Z`) -
            Date.parse(`${d.docDate}T00:00:00Z`),
        ),
      });
    }
  }
  pairs.sort((a, b) => a.gap.comparedTo(b.gap) || a.days - b.days);
  for (const pr of pairs) {
    if (matches.has(pr.s) || used.has(pr.d)) continue;
    used.add(pr.d);
    matches.set(pr.s, { doc: pr.d, by: 'amount' });
  }

  for (const s of input.statement) {
    const m = matches.get(s) ?? null;
    // A debit note's date is Luna's, not the supplier's: never compared. An
    // amended invoice may carry either its new or its original date.
    const dateOk =
      !m ||
      m.by === 'amount' ||
      m.doc.docDate === s.docDate ||
      (m.by === 'amended_number' && m.doc.docDate === s.originalDocDate);
    const differences: Gstr2bDiffField[] = m
      ? [
          ...headDiffs(s.heads, m.doc.heads, tolerance),
          ...(dateOk ? [] : (['date'] as const)),
        ]
      : [];
    const status: Gstr2bReconStatus = NOT_TRACKED.has(s.section)
      ? 'not_tracked'
      : !s.itcAvailable
        ? 'itc_not_available'
        : !m
          ? 'missing_in_books'
          : differences.length
            ? 'mismatch'
            : 'matched';
    out.push({
      status,
      source: 'gstr2b',
      section: s.section,
      supplierGstin: s.supplierGstin,
      supplierName: s.supplierName,
      docType: s.docType,
      docNumber: s.docNumber,
      docDate: s.docDate,
      originalDocNumber: s.originalDocNumber,
      supplierPeriod: s.supplierPeriod,
      supplierFiledOn: s.supplierFiledOn,
      gstr2b: s.heads,
      books: m ? m.doc.heads : null,
      difference: m ? minusHeads(s.heads, m.doc.heads) : null,
      differences,
      itcAvailable: s.itcAvailable,
      itcReason: s.itcReason,
      matchedBy: m ? m.by : null,
      document: m ? refOf(m.doc) : null,
      otherPeriod: null,
    });
  }

  // 3. Luna's documents claimed this month that the statement doesn't have.
  for (const b of input.books) {
    if (used.has(b) || b.claimPeriod !== input.period) continue;
    const family = familyOfBooks(b.kind);
    const other = family
      ? (input.otherPeriods?.get(
          docKeyOf(
            b.supplierGstin,
            family,
            b.docDate,
            gstr2bInvoiceKey(b.docNumber),
          ),
        ) ?? null)
      : null;
    out.push({
      status: 'missing_in_2b',
      source: 'books',
      section: null,
      supplierGstin: b.supplierGstin,
      supplierName: b.supplierName,
      docType: family === 'CN' || b.kind === 'debit_note' ? 'CN' : 'INV',
      docNumber: b.docNumber,
      docDate: b.docDate,
      originalDocNumber: null,
      supplierPeriod: null,
      supplierFiledOn: null,
      gstr2b: null,
      books: b.heads,
      difference: null,
      differences: [],
      itcAvailable: null,
      itcReason: null,
      matchedBy: null,
      document: refOf(b),
      otherPeriod: other,
    });
  }
  return out;
}

export interface ReconStatusTotal {
  status: Gstr2bReconStatus;
  count: number;
  /** Statement side (rows from the statement). */
  gstr2b: ReconHeads;
  /** Luna side (matched or Luna-only documents). */
  books: ReconHeads;
}

/**
 * Per verdict: how many and how much on each side. Credit notes count
 * negative (they lower the supplier's invoices and the ITC).
 */
export function reconTotals(rows: readonly ReconRow[]): ReconStatusTotal[] {
  const order: Gstr2bReconStatus[] = [
    'matched',
    'mismatch',
    'missing_in_books',
    'missing_in_2b',
    'itc_not_available',
    'not_tracked',
  ];
  const sign = (r: ReconRow, h: ReconHeads): ReconHeads => {
    const neg = r.docType === 'CN' || r.docType === 'ISDC';
    return neg ? minusHeads(zeroHeads(), h) : h;
  };
  return order.map((status) => {
    const mine = rows.filter((r) => r.status === status);
    return {
      status,
      count: mine.length,
      gstr2b: mine.reduce(
        (s, r) => (r.gstr2b ? plusHeads(s, sign(r, r.gstr2b)) : s),
        zeroHeads(),
      ),
      books: mine.reduce(
        (s, r) => (r.books ? plusHeads(s, sign(r, r.books)) : s),
        zeroHeads(),
      ),
    };
  });
}

/**
 * ITC the statement makes available this month: invoices and debit notes
 * with `itcavl` Y less credit notes, by head (not the taxable value).
 * Amendments (b2ba, cdnra, ecoma, isda) are left out: their figures are the
 * amended document's full amounts, while the portal counts only the change
 * from the original (counted in an earlier month), and the original isn't
 * here to subtract. The portal's own `itcsumm` is the authority; this is the
 * original documents' sum.
 */
export function statementItc(rows: readonly ReconRow[]): ReconHeads {
  return rows
    .filter(
      (r) =>
        r.source === 'gstr2b' &&
        r.itcAvailable &&
        r.gstr2b &&
        !(r.section && AMENDMENTS.has(r.section)),
    )
    .reduce((s, r) => {
      const h = { ...r.gstr2b, taxable: D(0) };
      return r.docType === 'CN' || r.docType === 'ISDC'
        ? minusHeads(s, h)
        : plusHeads(s, h);
    }, zeroHeads());
}

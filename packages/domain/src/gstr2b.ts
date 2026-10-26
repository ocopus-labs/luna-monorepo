/**
 * RX-50: GSTR-2B JSON import and ITC reconciliation (retail-erp-plan §6 M2
 * row 50, lane D; docs/tax/gstr2b.md).
 *
 * The owner downloads the month's GSTR-2B JSON from the GST portal
 * (Returns › GSTR-2B › Download › Generate JSON file) for one GSTIN and
 * imports it; Luna stores the statement's documents and compares them with
 * its purchase bills, debit notes and the transfer invoices received on that
 * GSTIN. Shared names: the API parses and reconciles, the web shows them.
 *
 * Pinned format: the GSTR-2B "Get All Details" response that the portal's
 * JSON download carries (`data.docdata`, keys as published by GSTN), API
 * versions 1.0–3.0 (item-wise tax, up to Sept 2024 returns) and 4.0/4.1
 * (document-level tax, IMS `imsStatus`, the `docRejdata` "ITC Rejected"
 * section; GSTN release notes, Aug 2025). Both shapes are read.
 */

/** Largest single GSTR-2B JSON file accepted (the portal splits big months). */
export const GSTR2B_IMPORT_MAX_BYTES = 20 * 1024 * 1024;

/** Files per import: a large month comes as several JSON parts. */
export const GSTR2B_IMPORT_MAX_FILES = 10;

/** Documents per import (all files together). */
export const GSTR2B_IMPORT_MAX_ROWS = 50_000;

/**
 * The statement sections Luna reads (`docdata.<key>`), with ECO documents
 * (`ecom`/`ecoma`, s.9(5) supplies through an operator, from 2025).
 */
export const GSTR2B_SECTIONS = [
  'b2b',
  'b2ba',
  'cdnr',
  'cdnra',
  'ecom',
  'ecoma',
  'isd',
  'isda',
  'impg',
  'impgsez',
] as const;
export type Gstr2bSection = (typeof GSTR2B_SECTIONS)[number];

/**
 * Document types: invoice, the supplier's credit / debit note, the ISD's
 * invoice / credit note, a bill of entry (imports).
 */
export const GSTR2B_DOC_TYPES = ['INV', 'CN', 'DN', 'ISDI', 'ISDC', 'BOE'] as const;
export type Gstr2bDocType = (typeof GSTR2B_DOC_TYPES)[number];

/**
 * A reconciliation row's verdict:
 *  - `matched`: in the statement and in Luna, amounts within the tolerance;
 *  - `mismatch`: in both, but an amount, the date or the tax heads differ;
 *  - `missing_in_books`: in the statement, not in Luna;
 *  - `missing_in_2b`: Luna counts it in this month's GSTR-3B, the statement
 *    doesn't have it (the supplier hasn't reported it yet);
 *  - `itc_not_available`: the statement says no ITC (`itcavl` N, or rejected
 *    on IMS), whether or not Luna has the document;
 *  - `not_tracked`: ISD and import documents, which Luna doesn't record.
 */
export const GSTR2B_RECON_STATUSES = [
  'matched',
  'mismatch',
  'missing_in_books',
  'missing_in_2b',
  'itc_not_available',
  'not_tracked',
] as const;
export type Gstr2bReconStatus = (typeof GSTR2B_RECON_STATUSES)[number];

/** What differs on a `mismatch`. */
export const GSTR2B_DIFF_FIELDS = [
  'taxable',
  'igst',
  'cgst',
  'sgst',
  'cess',
  'date',
] as const;
export type Gstr2bDiffField = (typeof GSTR2B_DIFF_FIELDS)[number];

/**
 * Why the statement gives no ITC. GSTN's `rsn` codes: `P` = the place of
 * supply is in the supplier's state but not the recipient's (s.16 / POS
 * rule), `C` = the supplier reported it after the s.16(4) annual cut-off.
 * `ims_rejected` = the recipient rejected it on IMS (`docRejdata`). Any
 * other code is kept as `other`.
 */
export const GSTR2B_ITC_REASONS = ['place_of_supply', 'time_limit', 'ims_rejected', 'other'] as const;
export type Gstr2bItcReason = (typeof GSTR2B_ITC_REASONS)[number];

export function gstr2bItcReasonOf(rsn: unknown): Gstr2bItcReason | null {
  if (typeof rsn !== 'string' || !rsn.trim()) return null;
  const r = rsn.trim().toUpperCase();
  if (r === 'P') return 'place_of_supply';
  if (r === 'C') return 'time_limit';
  return 'other';
}

/** Default and largest per-amount tolerance, in rupees. */
export const GSTR2B_DEFAULT_TOLERANCE = 1;
export const GSTR2B_MAX_TOLERANCE = 100;

/**
 * An invoice number as matched against GSTR-2B: upper case, only letters and
 * digits, leading zeros dropped from each run of digits. `inv/0118`,
 * `INV-118` and `INV 118` are the same; `INV/2026/001` = `INV-2026-1`.
 * Looser than `supplierInvoiceKey` (duplicate check on entry) because
 * suppliers and their software format numbers differently in GSTR-1.
 */
export function gstr2bInvoiceKey(invoiceNo: string): string {
  const tokens = invoiceNo.toUpperCase().match(/[A-Z]+|[0-9]+/g) ?? [];
  return tokens.map((t) => (/^[0-9]/.test(t) ? t.replace(/^0+(?=\d)/, '') : t)).join('');
}

/** `MMYYYY` (GSTN return period) → `YYYY-MM`, or null. */
export function gstr2bPeriodOf(rtnprd: unknown): string | null {
  if (typeof rtnprd !== 'string' && typeof rtnprd !== 'number') return null;
  const s = String(rtnprd).trim();
  const m = /^(0[1-9]|1[0-2])(\d{4})$/.exec(s);
  return m ? `${m[2]}-${m[1]}` : null;
}

/** GSTN dates are `DD-MM-YYYY`; → `YYYY-MM-DD`, or null when not a real day. */
export function gstr2bDateOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(value.trim());
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

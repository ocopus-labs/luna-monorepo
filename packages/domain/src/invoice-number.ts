/**
 * GST document numbers (OFF-00). CGST Rule 46(b): a tax invoice carries "a
 * consecutive serial number not exceeding sixteen characters, in one or
 * multiple series, containing alphabets or numerals or special characters
 * hyphen or dash and slash ... unique for a financial year". Rule 53 asks the
 * same of credit and debit notes.
 *
 * Two shapes exist:
 *
 * - **legacy** `{prefix}/{fy}/{seq4}`, e.g. `INV/2026-27/0001` (16). What the
 *   API issued until now. A prefix over 3 characters, or the 10,000th invoice
 *   of a year, made it longer than 16.
 * - **compact** `{prefix4}{fy4}/{mark}{seq6}`, e.g. `INV2627/000123` (14).
 *   Prefix 1–4 letters or digits, the FY as 4 digits, the sequence padded to
 *   6 (it may grow to 7 digits while the whole still fits). Credit and debit
 *   notes put a letter (`C`, `D`) in front of the sequence, so a note can never
 *   equal an invoice of the same year: `INV2627/C000012`.
 *
 * Transition (D9, decided 2026-10-16, offline-write-brief §18.2a item 7):
 * we are pre-launch with no production invoices, so **every number is
 * compact from launch** (`COMPACT_INVOICE_FORMAT_FROM = null`). Rule 46(b)
 * allows one or several series as long as each stays unique within the FY.
 * The legacy shape is kept only for a cut-over date passed explicitly (an
 * existing tenant would switch at the next FY start): a FY starting before
 * that date keeps the legacy shape for every number that still fits 16
 * characters. Numbers already issued never change. One counter per business
 * per FY feeds both shapes, so a sequence value is never issued twice in a
 * year, and the two shapes can't produce the same string (legacy has two or
 * more `/`, compact exactly one).
 *
 * Pure and dependency-free: the API allocates with it and the web settings
 * page previews with it, so they can't disagree.
 */

/** Rule 46(b): at most 16 characters. */
export const INVOICE_NUMBER_MAX_LENGTH = 16;

/**
 * Rule 46(b): letters, digits, `-` and `/`, 1–16 characters. Also starts with
 * a letter or 1–9, as the e-invoice schema (`DocDtls.No`) requires, so a
 * number we issue can always be reported to the IRP unchanged.
 */
export const INVOICE_NUMBER_PATTERN = /^[A-Za-z1-9][A-Za-z0-9/-]{0,15}$/;

/** A new invoice prefix: 1–4 letters or digits, not starting with 0. */
export const INVOICE_PREFIX_MAX_LENGTH = 4;
export const INVOICE_PREFIX_PATTERN = /^[A-Za-z1-9][A-Za-z0-9]{0,3}$/;

/** Used when a business has no usable prefix. */
export const DEFAULT_INVOICE_PREFIX = 'INV';

/** Compact sequence width: 999 999 numbers per series per FY at full prefix. */
export const COMPACT_SEQUENCE_WIDTH = 6;

/** A month (1-based) from which every FY is compact. */
export interface InvoiceFormatCutover {
  readonly year: number;
  readonly month: number;
}

/**
 * Financial years that start on or after this month (in the business time
 * zone) use the compact shape for every number; `null` = every FY is compact.
 * D9 (offline-write-brief §18.2a item 7): compact from launch.
 */
export const COMPACT_INVOICE_FORMAT_FROM: InvoiceFormatCutover | null = null;

/**
 * The note series a business numbers per FY in `gst_note_counters.kind`
 * (every series but the invoice's own counter). `debit_note` is lane A's
 * (RX-06, purchase returns); `delivery_challan` is lane S's (RX-09, Rule 55
 * challans for same-GSTIN transfers), reserved by RX-01; `transfer_invoice`
 * is RX-11's (tax invoices of inter-GSTIN transfers).
 */
export const GST_NOTE_SERIES_KINDS = [
  'credit_note',
  'debit_note',
  'delivery_challan',
  'transfer_invoice',
] as const;
export type GstNoteSeriesKind = (typeof GST_NOTE_SERIES_KINDS)[number];
export type GstDocumentSeries = 'invoice' | GstNoteSeriesKind;
export type InvoiceNumberFormat = 'legacy' | 'compact';

/**
 * The character in front of a note's sequence. Invoices have none, so their
 * sequence segment is all digits and can't match a note's.
 */
export const GST_SERIES_MARK: Readonly<Record<GstDocumentSeries, string>> = {
  invoice: '',
  credit_note: 'C',
  debit_note: 'D',
  // A challan is not a tax invoice, but Rule 55(1)(b) still wants a
  // consecutive serial unique per FY: `INV2627/T000004`.
  delivery_challan: 'T',
  // RX-11: tax invoices of inter-GSTIN branch transfers, their own series
  // (Rule 46(b) allows several): `INV2627/B000004`.
  transfer_invoice: 'B',
};

/** Whether `prefix` may be saved as a new invoice prefix. */
export function isValidInvoicePrefix(prefix: string): boolean {
  return INVOICE_PREFIX_PATTERN.test(prefix);
}

/** Whether `value` is a Rule 46(b) document number (length and charset). */
export function isCompliantInvoiceNumber(value: string): boolean {
  return INVOICE_NUMBER_PATTERN.test(value);
}

/**
 * The prefix the compact shape prints for a stored prefix. A valid one is used
 * as is. An older, longer one (up to 20 characters, possibly with `/`, `-` or
 * anything else) keeps its letters and digits, in order, drops leading
 * zeros, and the first 4 are used: `INV-KOL` → `INVK`, `RESTO/2026` →
 * `REST`, `0INV` → `INV`. Nothing usable →
 * `INV`. The stored setting is never rewritten; Settings › Tax shows the
 * derived prefix and asks the owner to choose one of up to 4 characters.
 */
export function compactInvoicePrefix(stored: string | null | undefined): string {
  const cleaned = (stored ?? '').replace(/[^A-Za-z0-9]/g, '').replace(/^0+/, '');
  return cleaned.slice(0, INVOICE_PREFIX_MAX_LENGTH) || DEFAULT_INVOICE_PREFIX;
}

/** Whether the compact prefix differs from what the business has stored. */
export function invoicePrefixNeedsChange(stored: string | null | undefined): boolean {
  const value = stored || DEFAULT_INVOICE_PREFIX;
  return !isValidInvoicePrefix(value);
}

/**
 * The FY label for a calendar date already read in the business time zone:
 * `2026-27` for a year starting in April (or any month but January), `2026`
 * for a calendar year. `month` is 1-based.
 */
export function financialYearLabel(startMonth: number, year: number, month: number): string {
  const start = clampMonth(startMonth);
  if (start === 1) return String(year);
  const first = month >= start ? year : year - 1;
  return `${first}-${String(first + 1).slice(-2)}`;
}

/**
 * The FY of `at` in `timeZone` (the business zone): 00:10 IST on 1 April is the
 * new year even though UTC still says 31 March.
 */
export function financialYearAt(startMonth: number, at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(at);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  return financialYearLabel(startMonth, year, month);
}

/** `2026-27` → `2627`, `2026` → `2026`. Throws on anything else. */
export function compactFinancialYear(financialYear: string): string {
  const split = /^(\d{4})-(\d{2})$/.exec(financialYear);
  if (split) return `${split[1]!.slice(2)}${split[2]}`;
  if (/^\d{4}$/.test(financialYear)) return financialYear;
  throw new RangeError(`Not a financial year label: ${financialYear}`);
}

/** The first year of a FY label: `2026-27` → 2026, `2026` → 2026. */
function financialYearFirstYear(financialYear: string): number {
  const m = /^(\d{4})(?:-\d{2})?$/.exec(financialYear);
  if (!m) throw new RangeError(`Not a financial year label: ${financialYear}`);
  return Number(m[1]);
}

/**
 * Whether every number of this FY is compact: always with no cut-over (the
 * default, D9), else when the FY starts on or after `cut`. With a cut of
 * April 2027, a calendar-year (January) FY 2027 starts before it, so it
 * switches with FY 2028.
 */
export function compactFormatRequired(
  financialYear: string,
  financialYearStart: number,
  cut: InvoiceFormatCutover | null = COMPACT_INVOICE_FORMAT_FROM,
): boolean {
  const start = /^\d{4}$/.test(financialYear) ? 1 : clampMonth(financialYearStart);
  const first = financialYearFirstYear(financialYear);
  if (!cut) return true;
  return first * 12 + (start - 1) >= cut.year * 12 + (cut.month - 1);
}

function assertSequence(sequence: number): void {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new RangeError('Sequence must be a positive integer');
  }
}

/** `INV/2026-27/0001`. May exceed 16; callers check (see `invoiceNumberFor`). */
export function legacyInvoiceNumber(prefix: string, financialYear: string, sequence: number): string {
  assertSequence(sequence);
  return `${prefix}/${financialYear}/${String(sequence).padStart(4, '0')}`;
}

/**
 * `INV2627/000123`, `INV2627/C000012` for a credit note. `prefix` goes through
 * `compactInvoicePrefix`, so any stored value works. Throws a RangeError only
 * when the sequence outgrows 16 characters (more than 9 999 999 invoices in
 * a year at a 4-character prefix).
 */
export function compactInvoiceNumber(
  prefix: string | null | undefined,
  financialYear: string,
  sequence: number,
  series: GstDocumentSeries = 'invoice',
): string {
  assertSequence(sequence);
  const head = `${compactInvoicePrefix(prefix)}${compactFinancialYear(financialYear)}/${GST_SERIES_MARK[series]}`;
  const number = `${head}${String(sequence).padStart(COMPACT_SEQUENCE_WIDTH, '0')}`;
  if (!isCompliantInvoiceNumber(number)) {
    throw new RangeError(`Document number ${number} breaks the 16-character series rule`);
  }
  return number;
}

export interface InvoiceNumberInput {
  /** The stored `invoicePrefix`; empty → `INV`. */
  readonly prefix: string | null | undefined;
  /** FY label from `financialYearLabel`/`financialYearAt`, e.g. `2026-27`. */
  readonly financialYear: string;
  /** Month the business's FY starts (1–12). */
  readonly financialYearStart: number;
  /** The value the FY counter just returned (1-based). */
  readonly sequence: number;
  readonly series?: GstDocumentSeries;
  /** Legacy-shape cut-over; default `COMPACT_INVOICE_FORMAT_FROM` (none: compact). */
  readonly compactFrom?: InvoiceFormatCutover | null;
}

export interface InvoiceNumberResult {
  readonly number: string;
  readonly format: InvoiceNumberFormat;
}

/**
 * The number to print for `sequence`: compact (D9). With an explicit
 * `compactFrom` cut-over, legacy while the FY starts before it and the legacy
 * string is a valid Rule 46 number (≤ 16, allowed characters). Notes have no
 * legacy series, so they are always compact. Always returns a compliant
 * number or throws.
 */
export function invoiceNumberFor(input: InvoiceNumberInput): InvoiceNumberResult {
  const series = input.series ?? 'invoice';
  const prefix = input.prefix || DEFAULT_INVOICE_PREFIX;
  const cut = input.compactFrom === undefined ? COMPACT_INVOICE_FORMAT_FROM : input.compactFrom;
  if (series === 'invoice' && !compactFormatRequired(input.financialYear, input.financialYearStart, cut)) {
    const legacy = legacyInvoiceNumber(prefix, input.financialYear, input.sequence);
    if (isCompliantInvoiceNumber(legacy)) return { number: legacy, format: 'legacy' };
  }
  return {
    number: compactInvoiceNumber(prefix, input.financialYear, input.sequence, series),
    format: 'compact',
  };
}

function clampMonth(month: number): number {
  return Math.min(12, Math.max(1, Math.round(month || 1)));
}

/**
 * Estimates / quotations (RX-70, retail-erp-plan §6 M2b, §9 K4, lane T).
 *
 * A wholesaler, an electronics shop or a salon quotes a price before the
 * sale: an **estimate** with its own number series (`EST2627/000001`, per
 * business and financial year, never the invoice series), a validity date,
 * an optional customer (the per-business `Customer`, by id) or a walk-in
 * name, and lines from the catalog (variants included) or typed by hand,
 * with line and bill discounts.
 *
 * **Money.** Every amount is priced by the server with the shared engine
 * (`priceOrder`, the same tax and schemes the till uses). GST is shown on
 * the estimate but never posted: an estimate is not a supply, so no invoice
 * number, no tax point, no stock movement, no books and no loyalty. It
 * becomes a sale only when it is **converted** to an order, which is then
 * repriced from today's catalog (the differences shown first) and goes
 * through the normal order flow; the order is invoiced by the payment that
 * settles it, like any other.
 *
 * **Lifecycle.** `draft → sent → accepted | declined`; an open estimate past
 * its validity date reads as `expired` (worked out on read, never a job);
 * `converted` is final and points at its order. Lines typed by hand are not
 * on the catalog, so they can't become order lines: converting drops them
 * only when the manager says so.
 *
 * Pure and dependency-free: the API and the web both use it.
 */
import { compactFinancialYear } from './invoice-number';

/** A status as read from a row (Prisma types the column as a string). */
export type EstimateStatusText = string;
/** A business calendar date, `YYYY-MM-DD`. */
export type BusinessDateKey = string;
/** An estimate number prefix (1–4 letters or digits). */
export type EstimatePrefix = string;
/** A money amount: a decimal string or a number. */
export type MoneyValue = number | string;
/** A count of whole days. */
export type DayCount = number;
/** A FY label (`2026-27`, or `2026`). */
export type FinancialYearLabel = string;
/** A 1-based position in a number series. */
export type SequenceNumber = number;
/** A printed estimate number (`EST2627/000001`). */
export type EstimateNumberText = string;

/** The statuses stored on an estimate. `expired` is never stored. */
export const ESTIMATE_STORED_STATUSES = [
  'draft',
  'sent',
  'accepted',
  'declined',
  'converted',
] as const;
export type EstimateStoredStatus = (typeof ESTIMATE_STORED_STATUSES)[number];

/** Every status a reader sees: the stored ones plus `expired`. */
export const ESTIMATE_STATUSES = [
  'draft',
  'sent',
  'accepted',
  'declined',
  'expired',
  'converted',
] as const;
export type EstimateStatus = (typeof ESTIMATE_STATUSES)[number];

/** Stored statuses that are still open: they expire once their date passes. */
export const ESTIMATE_OPEN_STATUSES: readonly EstimateStoredStatus[] = [
  'draft',
  'sent',
  'accepted',
];

/**
 * Where a person may move an estimate by hand (`POST …/status`). Sharing a
 * draft sends it; `converted` comes only from converting. A declined
 * estimate may be reopened as sent (the customer came back).
 */
const MOVES: Readonly<
  Record<EstimateStoredStatus, readonly EstimateStoredStatus[]>
> = {
  draft: ['sent'],
  sent: ['accepted', 'declined'],
  accepted: ['sent', 'declined'],
  declined: ['sent'],
  converted: [],
};

/** The statuses a person may set by hand, for DTO validation. */
export const ESTIMATE_MANUAL_STATUSES = [
  'sent',
  'accepted',
  'declined',
] as const;
export type EstimateManualStatus = (typeof ESTIMATE_MANUAL_STATUSES)[number];

/** True when `from → to` is a move a person may make. */
export function canMoveEstimate(from: EstimateStatusText, to: EstimateStatusText): boolean {
  return (MOVES[from as EstimateStoredStatus] ?? []).includes(
    to as EstimateStoredStatus,
  );
}

/** True while the stored status is open (draft, sent or accepted). */
export function isOpenEstimate(status: EstimateStatusText): boolean {
  return (ESTIMATE_OPEN_STATUSES as readonly string[]).includes(status);
}

/**
 * What a reader sees: an open estimate whose validity date (a business-day
 * `YYYY-MM-DD`) is before `today` (the business's own today) is `expired`.
 * The estimate is valid through the whole of its last day.
 */
export function effectiveEstimateStatus(
  stored: EstimateStatusText,
  validUntil: BusinessDateKey,
  today: BusinessDateKey,
): EstimateStatus {
  if (isOpenEstimate(stored) && validUntil < today) return 'expired';
  return (ESTIMATE_STATUSES as readonly string[]).includes(stored)
    ? (stored as EstimateStatus)
    : 'draft';
}

/**
 * Lines and terms may be edited while the estimate is a draft or sent, and
 * once it has expired (moving its date on brings it back; an accepted one
 * goes back to `sent`, the customer accepted other terms). An accepted (in
 * date), declined or converted one is fixed.
 */
export function canEditEstimate(stored: EstimateStatusText, expired = false): boolean {
  if (stored === 'draft' || stored === 'sent') return true;
  return expired && isOpenEstimate(stored);
}

/**
 * May it be converted to an order? Any open estimate, expired included
 * (conversion reprices from today's catalog anyway). Never a declined or a
 * converted one.
 */
export function canConvertEstimate(stored: EstimateStatusText): boolean {
  return isOpenEstimate(stored);
}

/** May it be deleted? Anything not yet converted (its order keeps the link). */
export function canDeleteEstimate(stored: EstimateStatusText): boolean {
  return stored !== 'converted';
}

// ── Validity ─────────────────────────────────────────────────────────────

/** Default validity, in days from the estimate date (Settings › Estimates). */
export const ESTIMATE_DEFAULT_VALIDITY_DAYS = 15;
export const ESTIMATE_MIN_VALIDITY_DAYS = 1;
export const ESTIMATE_MAX_VALIDITY_DAYS = 365;

/** `YYYY-MM-DD` plus `days` calendar days (UTC arithmetic on a date only). */
export function addDaysToDate(date: BusinessDateKey, days: DayCount): BusinessDateKey {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new RangeError(`Not a date: ${date}`);
  const t =
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** The default validity date for an estimate dated `issuedOn`. */
export function defaultValidUntil(
  issuedOn: BusinessDateKey,
  validityDays: DayCount = ESTIMATE_DEFAULT_VALIDITY_DAYS,
): BusinessDateKey {
  const days = Math.min(
    ESTIMATE_MAX_VALIDITY_DAYS,
    Math.max(
      ESTIMATE_MIN_VALIDITY_DAYS,
      Math.round(validityDays || ESTIMATE_DEFAULT_VALIDITY_DAYS),
    ),
  );
  return addDaysToDate(issuedOn, days);
}

/** Whole days from `today` to `validUntil` (negative once expired). */
export function daysUntilExpiry(validUntil: BusinessDateKey, today: BusinessDateKey): DayCount {
  const a = Date.parse(`${today}T00:00:00Z`);
  const b = Date.parse(`${validUntil}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

/** The list's 'expiring soon' window: valid for at most this many more days. */
export const ESTIMATE_EXPIRING_SOON_DAYS = 3;

/** The list's expiry filter. */
export const ESTIMATE_EXPIRY_FILTERS = ['expiring', 'expired'] as const;
export type EstimateExpiryFilter = (typeof ESTIMATE_EXPIRY_FILTERS)[number];

// ── Number series ────────────────────────────────────────────────────────

/** Used when a business hasn't chosen its own estimate prefix. */
export const DEFAULT_ESTIMATE_PREFIX = 'EST';

/** An estimate prefix: 1–4 letters or digits, not starting with 0. */
export const ESTIMATE_PREFIX_PATTERN = /^[A-Za-z1-9][A-Za-z0-9]{0,3}$/;

export function isValidEstimatePrefix(prefix: EstimatePrefix): boolean {
  return ESTIMATE_PREFIX_PATTERN.test(prefix);
}

/**
 * Whether `prefix` would print like the business's invoice series (case
 * folded): an estimate number must never look like an invoice number, so
 * Settings refuses it. `invoicePrefix` is the compact invoice prefix.
 */
export function estimatePrefixClashes(
  prefix: EstimatePrefix,
  invoicePrefix: EstimatePrefix,
): boolean {
  return prefix.toUpperCase() === invoicePrefix.toUpperCase();
}

/** Sequence width, as the compact invoice shape. */
export const ESTIMATE_SEQUENCE_WIDTH = 6;

/**
 * `EST2627/000001`: the prefix (upper-cased), the FY as 4 digits, the
 * sequence padded to 6. Its own counter per business and FY
 * (`estimate_counters`), never `invoice_counters`.
 */
export function estimateNumber(
  prefix: EstimatePrefix | null | undefined,
  financialYear: FinancialYearLabel,
  sequence: SequenceNumber,
): EstimateNumberText {
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new RangeError('Sequence must be a positive integer');
  }
  const p =
    prefix && isValidEstimatePrefix(prefix)
      ? prefix.toUpperCase()
      : DEFAULT_ESTIMATE_PREFIX;
  return `${p}${compactFinancialYear(financialYear)}/${String(sequence).padStart(ESTIMATE_SEQUENCE_WIDTH, '0')}`;
}

// ── Lines ────────────────────────────────────────────────────────────────

/** Where a line comes from: the catalog (priced from it) or typed by hand. */
export const ESTIMATE_LINE_KINDS = ['catalog', 'manual'] as const;
export type EstimateLineKind = (typeof ESTIMATE_LINE_KINDS)[number];

/** At most this many lines on one estimate (as an order). */
export const ESTIMATE_MAX_LINES = 200;

/** A hand-typed line's description, at most. */
export const ESTIMATE_MANUAL_NAME_MAX = 120;

/** The notes / terms printed on an estimate, at most. */
export const ESTIMATE_NOTES_MAX = 2000;

/** A walk-in customer's name, at most. */
export const ESTIMATE_WALK_IN_NAME_MAX = 120;

/** GST slabs the editor offers for a hand-typed line (percent). */
export const ESTIMATE_MANUAL_TAX_RATES = [
  0, 0.25, 3, 5, 12, 18, 28, 40,
] as const;

/** How a converted line's price moved since the estimate (convert preview). */
export const ESTIMATE_LINE_CHANGES = [
  'same',
  'up',
  'down',
  'unavailable',
  'manual',
] as const;
export type EstimateLineChange = (typeof ESTIMATE_LINE_CHANGES)[number];

/** Compare two money strings/numbers to the paisa: `same`, `up` or `down`. */
export function priceChange(
  before: MoneyValue,
  after: MoneyValue,
): 'same' | 'up' | 'down' {
  const a = Math.round(Number(before) * 100);
  const b = Math.round(Number(after) * 100);
  if (a === b) return 'same';
  return b > a ? 'up' : 'down';
}

// ── Share ────────────────────────────────────────────────────────────────

/** A share link stays open this long after the estimate's validity date. */
export const ESTIMATE_LINK_GRACE_DAYS = 30;

/** Plain-text share message (WhatsApp, SMS, copy). No contact details. */
export function estimateShareText(p: {
  businessName: string;
  number: string;
  total: string;
  validUntil: string;
  url: string;
}): string {
  return `${p.businessName}: estimate ${p.number} for ${p.total}, valid until ${p.validUntil}. ${p.url}`;
}

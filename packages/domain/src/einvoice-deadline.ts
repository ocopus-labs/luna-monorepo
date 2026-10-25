/**
 * E-invoice IRN reporting deadline (TAX-3, docs/tax/einvoice-deadline.md).
 *
 * From 1 April 2025 a taxpayer with an aggregate annual turnover (AATO) of
 * ₹10 crore or more can't report an e-invoice (or a credit / debit note) to
 * the IRP once it is older than 30 days: the portal refuses it (GSTN
 * advisory of 5 Nov 2024; IRP release notes of 31 Mar 2025). The document
 * date is day 1: a document dated 1 April can be reported up to 30 April.
 * Between ₹5 crore and ₹10 crore e-invoicing is mandatory but the 30-day
 * block doesn't apply, so nothing here alerts them.
 *
 * Luna doesn't talk to an IRP/GSP yet (§9: alert only). These are the pure
 * rules the API job, the Finance › GST badge and the device outbox share:
 * which businesses the deadline applies to, how old a B2B invoice is in the
 * business's own calendar, and when an offline device must stop taking B2B
 * sales. Dates are business-calendar `YYYY-MM-DD` strings: the caller reads
 * the tax point in the business time zone.
 */

/** The owner's declared AATO band (Settings › Tax). Unset = unknown: no alerts. */
export const EINVOICE_AATO_BANDS = [
  "under_5cr",
  "5cr_to_10cr",
  "10cr_plus",
] as const;
export type EinvoiceAatoBand = (typeof EINVOICE_AATO_BANDS)[number];

/** Bands the 30-day IRP reporting limit applies to. */
export const EINVOICE_DEADLINE_BANDS: readonly EinvoiceAatoBand[] = [
  "10cr_plus",
];

export const EINVOICE_DEADLINE_DEFAULTS = {
  /** The IRP refuses a document older than this many days (day 1 = its date). */
  reportingDeadlineDays: 30,
  /** Alert the owner once an unreported B2B invoice is this many days old. */
  warnAfterDays: 20,
} as const;

/** What an owner may store (`tax.gstConfig.einvoice`). */
export const EINVOICE_DEADLINE_LIMITS = {
  minDeadlineDays: 2,
  maxDeadlineDays: 30,
} as const;

/**
 * `orders.einvoice_status` values. `pending` = a B2B invoice that needs an
 * IRN (stamped by the TAX-3 job); `generated` = the IRP issued its IRN
 * (RX-24: imported from the portal's response file or pasted by hand);
 * `registered` = the same, recorded by TAX-3 before RX-24 (kept for those
 * rows); `failed` = the portal refused it; `cancelled` = its IRN was
 * cancelled on the portal. `simulated` is a retired local test value
 * (RX-24 removed the generator); old rows keep it and are not flagged.
 */
export const EINVOICE_ORDER_STATUSES = [
  "pending",
  "simulated",
  "generated",
  "registered",
  "failed",
  "not_required",
  "cancelled",
] as const;
/** Statuses that need no alert: reported, or not an e-invoice at all. */
export const EINVOICE_DONE_STATUSES = [
  "generated",
  "registered",
  "not_required",
  "cancelled",
] as const;
/**
 * Statuses the deadline job flags (the plan's "pending, failed"). A
 * `simulated` value is a dev-only test (never produced in production) and
 * isn't flagged.
 */
export const EINVOICE_OPEN_STATUSES = ["pending", "failed"] as const;

/** The stored sub-section, read leniently. */
export interface EinvoiceDeadlineConfig {
  aatoBand?: EinvoiceAatoBand;
  reportingDeadlineDays?: number;
  warnAfterDays?: number;
}

export interface EinvoiceDeadlineSettings {
  /** E-invoicing switched on for a GST-registered business. */
  enabled: boolean;
  aatoBand: EinvoiceAatoBand | null;
  /** The 30-day limit applies: enabled and AATO ₹10 crore or more. */
  applies: boolean;
  reportingDeadlineDays: number;
  warnAfterDays: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

export function isEinvoiceAatoBand(v: unknown): v is EinvoiceAatoBand {
  return (
    typeof v === "string" &&
    (EINVOICE_AATO_BANDS as readonly string[]).includes(v)
  );
}

/**
 * The deadline settings from resolved tax settings (`TaxSettings`, or the
 * raw `settings.tax` JSON). Anything missing or malformed is the default;
 * the deadline is clamped to 2–30 days and the warning to 1 day before it.
 */
export function einvoiceDeadlineSettingsOf(
  tax: unknown,
): EinvoiceDeadlineSettings {
  const t = isRecord(tax) ? tax : {};
  const gst = isRecord(t.gstConfig) ? t.gstConfig : {};
  const cfg = isRecord(gst.einvoice) ? gst.einvoice : {};
  const enabled =
    t.enabled === true &&
    t.regime === "gst_india" &&
    gst.eInvoiceEnabled === true;
  const aatoBand = isEinvoiceAatoBand(cfg.aatoBand) ? cfg.aatoBand : null;
  const int = (v: unknown) =>
    typeof v === "number" && Number.isInteger(v) ? v : null;
  const deadline = Math.min(
    EINVOICE_DEADLINE_LIMITS.maxDeadlineDays,
    Math.max(
      EINVOICE_DEADLINE_LIMITS.minDeadlineDays,
      int(cfg.reportingDeadlineDays) ??
        EINVOICE_DEADLINE_DEFAULTS.reportingDeadlineDays,
    ),
  );
  const warn = Math.min(
    deadline - 1,
    Math.max(
      1,
      int(cfg.warnAfterDays) ?? EINVOICE_DEADLINE_DEFAULTS.warnAfterDays,
    ),
  );
  return {
    enabled,
    aatoBand,
    applies:
      enabled &&
      aatoBand !== null &&
      EINVOICE_DEADLINE_BANDS.includes(aatoBand),
    reportingDeadlineDays: deadline,
    warnAfterDays: warn,
  };
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function dayNumber(date: string): number {
  const m = DATE_ONLY.exec(date);
  if (!m) throw new RangeError(`Not a YYYY-MM-DD date: ${date}`);
  return Math.floor(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS,
  );
}

function dateOf(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** `ok` (time left), `warn` (inside the warning window), `expired` (the IRP refuses it). */
export type EinvoiceDeadlineStage = "ok" | "warn" | "expired";

export interface EinvoiceDeadline {
  /** The document's date (business calendar). */
  taxDate: string;
  /** Whole calendar days since it (0 on the day itself). */
  ageDays: number;
  /** The last day the IRP still takes it: `taxDate + deadline − 1`. */
  lastDay: string;
  /** Days left after today to report it (0 = today is the last day; negative = missed). */
  daysLeft: number;
  stage: EinvoiceDeadlineStage;
}

/**
 * Where one unreported document stands on `today`, both in the business
 * calendar. Day 1 is the document date, so with 30 days a document of
 * 1 April is reportable through 30 April (age 29) and refused from 1 May.
 */
export function einvoiceDeadlineOf(
  taxDate: string,
  today: string,
  settings: Pick<
    EinvoiceDeadlineSettings,
    "reportingDeadlineDays" | "warnAfterDays"
  >,
): EinvoiceDeadline {
  const start = dayNumber(taxDate);
  const now = dayNumber(today);
  const ageDays = now - start;
  const last = start + settings.reportingDeadlineDays - 1;
  const daysLeft = last - now;
  const stage: EinvoiceDeadlineStage =
    daysLeft < 0
      ? "expired"
      : ageDays >= settings.warnAfterDays
        ? "warn"
        : "ok";
  return { taxDate, ageDays, lastDay: dateOf(last), daysLeft, stage };
}

/**
 * The earliest document date still worth reporting on (`today − (lookback −
 * 1)`), for the job's window: expired documents stay on the list for
 * `expiredGraceDays` more, so the owner sees what was missed.
 */
export function einvoiceWindowStart(
  today: string,
  settings: Pick<EinvoiceDeadlineSettings, "reportingDeadlineDays">,
  expiredGraceDays = 30,
): string {
  return dateOf(
    dayNumber(today) - (settings.reportingDeadlineDays - 1) - expiredGraceDays,
  );
}

// ── Devices (offline B2B, §9 Q13) ───────────────────────────────────────

/**
 * Offline policy for B2B sales: the device warns once its oldest unsynced
 * B2B command is 3 days old and refuses new B2B commands at 20 days, so the
 * sale still reaches the server (and the owner's alert) inside the 30 days.
 */
export const EINVOICE_OFFLINE_POLICY = {
  warnAfterDays: 3,
  blockAfterDays: 20,
} as const;

export type EinvoiceOfflineStage = "ok" | "warn" | "block";

/** Stage for the oldest unsynced B2B command's capture time (ms), or `ok` when there is none. */
export function einvoiceOfflineStage(
  oldestAt: number | null,
  now: number,
  policy: {
    warnAfterDays: number;
    blockAfterDays: number;
  } = EINVOICE_OFFLINE_POLICY,
): EinvoiceOfflineStage {
  if (oldestAt === null || !Number.isFinite(oldestAt)) return "ok";
  const days = Math.floor((now - oldestAt) / DAY_MS);
  if (days >= policy.blockAfterDays) return "block";
  if (days >= policy.warnAfterDays) return "warn";
  return "ok";
}

/** Whole days since `oldestAt` (for the warning text), never negative. */
export function einvoiceOfflineAgeDays(
  oldestAt: number | null,
  now: number,
): number {
  if (oldestAt === null || !Number.isFinite(oldestAt)) return 0;
  return Math.max(0, Math.floor((now - oldestAt) / DAY_MS));
}

/**
 * A server order copy is a B2B e-invoice candidate when the server stamped
 * it (`einvoiceStatus` open) or says so (`b2b: true`). Never reads PII.
 */
export function isB2bServerOrder(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  if (raw.b2b === true) return true;
  const s = raw.einvoiceStatus;
  return (
    typeof s === "string" &&
    (EINVOICE_OPEN_STATUSES as readonly string[]).includes(s)
  );
}

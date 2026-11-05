/**
 * The retention policy (compliance PR-3): how long each kind of data is kept,
 * in one place.
 *
 * `RETENTION` holds the numbers. The API's retention sweeps read them
 * (`apps/api/src/modules/retention`), and `RETENTION_POLICY` turns them into
 * the rows the marketing privacy page renders, so the published table and
 * what the code deletes can't drift (`apps/marketing/test/legal.test.ts`
 * and `apps/api/src/modules/retention/retention-policy.spec.ts` fail if
 * they do).
 *
 * Values marked `pendingLegal` are the compliance plan's proposed defaults,
 * implemented as given and waiting on a lawyer's confirmation. Changing one
 * is a one-line edit here; the page and the sweep follow.
 */
import { ASSISTANT_RETENTION } from './assistant';

const YEAR_DAYS = 365;

export const RETENTION = {
  /** Staff sign-in sessions (IP, browser): deleted this long after expiry. */
  staffSessionDays: 30,
  /** `notification_logs` rows: deleted after this long. */
  notificationLogDays: 90,
  /** `receipt_deliveries.recipient` (the address a receipt went to): redacted after. */
  receiptRecipientDays: 90,
  /** `deliveries` contact (name, phone, address, map pin): redacted this long after delivery. */
  deliveryContactDays: 90,
  /** Reservation and waitlist contact: redacted this long after the booking or visit date. */
  bookingContactDays: 180,
  /** Guest contact copies on orders and payments: redacted after this long. [legal] */
  orderGuestContactDays: 3 * YEAR_DAYS,
  /**
   * Invoice and GST fields (and, on the invoices that legally need them, the
   * recipient's name and address): kept this many years. CGST Act s.36 keeps
   * accounts 72 months from the annual-return due date, about 8 years. [legal]
   */
  invoiceFieldYears: 8,
  /**
   * A B2C invoice at or above this value (INR, order total) keeps the
   * recipient's name and address for `invoiceFieldYears` (CGST Rule 46(f):
   * unregistered recipient, taxable supply ≥ ₹50,000). [legal]
   */
  largeB2cInvoiceInr: 50_000,
  /**
   * Inactive guests (`customers` with no order, booking or edit for N years):
   * off unless the restaurant turns it on (it is the guests' fiduciary).
   * When on, the owners get `noticeHours` of notice before the erase (DPDP
   * Rules 2025, Rule 8(2) pattern).
   */
  inactiveGuest: {
    defaultYears: null as number | null,
    allowedYears: [1, 2, 3, 5, 7] as const,
    noticeHours: 48,
    /** A notice older than this is stale (setting toggled): a new one is sent. */
    noticeStaleDays: 7,
  },
  /** Daily-summary recipients of a member who left: deleted this long after they leave. */
  departedRecipientDays: 30,
  /** Consent and notice records: kept while the account exists, then this many years. */
  consentProofYears: 3,
  /** Audit logs: never deleted inside this term (DPDP Rules 2025, Rule 8(3)). */
  auditMinDays: YEAR_DAYS,
  /** Audit logs: purged after this long unless the business is under legal hold. */
  auditPurgeDays: 2 * YEAR_DAYS,
  /** Payment webhook records. */
  webhookEventDays: 90,
  /** A deleted business stays "closing" this long: export open, owner can cancel. [legal] */
  businessClosingDays: 30,
  /** Platform (subscription) invoices we issue. [legal] */
  platformInvoiceYears: 8,
  /** A staff account deletion request is carried out this long after it is made. */
  accountDeletionDays: 30,
  /** A public privacy request never verified is deleted, with what was typed, after this long. */
  privacyIntakeUnverifiedHours: 48,
  /**
   * A closed privacy request keeps the requester's details this long as proof
   * of the answer; then the name, message and address are removed (the ledger
   * row, ids and codes only, stays).
   */
  privacyIntakeClosedDays: YEAR_DAYS,
  /** Product analytics events and error reports at PostHog. [legal] */
  productAnalyticsEventDays: YEAR_DAYS,
  /** Session recordings at PostHog. [legal] */
  sessionRecordingDays: 30,
  /**
   * Guest reviews (visit stars and text, dish ratings): deleted this long
   * after they were written or last edited (CX8). The author can delete one
   * sooner. [legal]
   */
  guestReviewYears: 3,
  /** Private delivery ratings (thumbs and quick reasons, no text): deleted after this long (CX8). */
  deliveryFeedbackYears: 2,
  /**
   * Guest web push subscriptions (CX10): an account's browser is deleted
   * this long after it was last reached or refreshed; one that only follows
   * an order by its link, this long after that order ended.
   */
  guestPushIdleDays: 180,
  guestPushOrderEndDays: 30,
  /**
   * Online booking tracker links (CX11): the link token and the requesting
   * device's hash are cleared this long after the booked date (the tracker
   * then answers 404). The booking's contact follows `bookingContactDays`.
   */
  bookingTrackerDays: 60,
  /**
   * `catalog_backfill_leftovers` (CAT-2): menu fields the move to the
   * relational catalog did not carry over (unknown keys, superseded fields,
   * duplicate copies). Audit only, no personal data. Deleted this long after
   * the old menu JSON column is dropped (CAT-7b, migration
   * `CATALOG_JSON_DROP_MIGRATION`): the `catalog-leftovers` sweep.
   */
  catalogBackfillLeftoverDays: 30,
  /**
   * Alteration tickets (RX-49): the measurements and notes (sealed) are
   * cleared this long after the garment was collected or the ticket
   * cancelled; the ticket itself (work, dates, ids) stays with the sale.
   */
  alterationDetailDays: YEAR_DAYS,
  /**
   * Customer statement links (RX-69): a link (its token hash and when it
   * was last opened) is deleted this long after it stopped working
   * (expired, replaced by a newer reminder, the balance cleared). The
   * reminder log keeps its row without the link.
   */
  statementLinkDays: 90,
  /**
   * Estimates (RX-70): a walk-in's name and the notes (sealed), and the
   * public link's token hash, are cleared this long after the estimate's
   * validity date; the estimate itself (number, lines, totals, the order it
   * became) stays as a business record.
   */
  estimateDetailDays: YEAR_DAYS,
} as const;

/** The retention sweeps the API runs (`RetentionService`), by id. */
export const RETENTION_SWEEPS = [
  'staff-sessions',
  'notification-logs',
  'receipt-recipients',
  'delivery-contacts',
  'booking-contacts',
  'order-guest-contacts',
  'inactive-guests',
  'departed-recipients',
  'consent-records',
  'audit-logs',
  'business-offboarding',
  'guest-reviews',
  'delivery-feedback',
  'guest-push',
  'booking-trackers',
  'catalog-leftovers',
  'alteration-details',
  'statement-links',
  'estimate-details',
] as const;
export type RetentionSweepId = (typeof RETENTION_SWEEPS)[number];

/**
 * The migration that dropped the old menu JSON column (CAT-7b). The
 * `catalog-leftovers` sweep counts `catalogBackfillLeftoverDays` from the
 * time it was recorded in `_prisma_migrations`.
 */
export const CATALOG_JSON_DROP_MIGRATION = '20261219100000_cat7b_drop_categories_retired';

/**
 * Who enforces a row: one of the sweeps above, a job that predates them
 * (named), a sub-processor's own retention setting (data we never store
 * ourselves; `processor` is a `SUBPROCESSORS` id, `setting` what to set
 * there), or `none` for a term that can't come due yet (said in the row).
 */
export type RetentionEnforcer =
  | { readonly kind: 'sweep'; readonly sweep: RetentionSweepId }
  | { readonly kind: 'job'; readonly job: string }
  | { readonly kind: 'processor'; readonly processor: string; readonly setting: string }
  | { readonly kind: 'none'; readonly why: string };

export interface RetentionPolicyRow {
  readonly id: string;
  /** What the data is, as the privacy page says it. */
  readonly data: string;
  /** How long, generated from `RETENTION`. */
  readonly rule: string;
  /** A proposed value still waiting on legal confirmation. */
  readonly pendingLegal?: boolean;
  readonly enforcedBy: RetentionEnforcer;
}

/** "30 days", "1 year", "3 years", "48 hours". */
export function retentionTerm(days: number): string {
  if (days >= YEAR_DAYS && days % YEAR_DAYS === 0) {
    const y = days / YEAR_DAYS;
    return `${y} year${y === 1 ? '' : 's'}`;
  }
  return `${days} day${days === 1 ? '' : 's'}`;
}

const years = (n: number): string => retentionTerm(n * YEAR_DAYS);
const R = RETENTION;
const sweep = (s: RetentionSweepId): RetentionEnforcer => ({ kind: 'sweep', sweep: s });

/**
 * The table the privacy page renders, in order. Every row's `rule` is built
 * from `RETENTION`, so editing a number edits the page.
 */
export const RETENTION_POLICY: readonly RetentionPolicyRow[] = [
  {
    id: 'staff-sessions',
    data: 'Staff sign-in sessions (IP address, device)',
    rule: `Deleted ${retentionTerm(R.staffSessionDays)} after the session expires`,
    enforcedBy: sweep('staff-sessions'),
  },
  {
    id: 'notification-logs',
    data: 'Notification delivery logs',
    rule: `Deleted after ${retentionTerm(R.notificationLogDays)}`,
    enforcedBy: sweep('notification-logs'),
  },
  {
    id: 'receipt-recipients',
    data: 'Receipt recipients (email or phone a receipt was sent to)',
    rule: `Removed after ${retentionTerm(R.receiptRecipientDays)}`,
    enforcedBy: sweep('receipt-recipients'),
  },
  {
    id: 'delivery-contacts',
    data: 'Delivery contact details (name, phone, address, map pin)',
    rule: `Removed ${retentionTerm(R.deliveryContactDays)} after delivery`,
    enforcedBy: sweep('delivery-contacts'),
  },
  {
    id: 'guest-reviews',
    data: 'Guest reviews (stars, the text and the name shown) and dish ratings',
    rule: `Deleted ${years(R.guestReviewYears)} after they were written or last edited; the author can delete one sooner`,
    pendingLegal: true,
    enforcedBy: sweep('guest-reviews'),
  },
  {
    id: 'delivery-feedback',
    data: 'Private delivery ratings (thumbs up or down and quick reasons)',
    rule: `Deleted after ${years(R.deliveryFeedbackYears)}`,
    enforcedBy: sweep('delivery-feedback'),
  },
  {
    id: 'guest-push',
    data: 'Browser notification addresses a guest turned on (sealed)',
    rule:
      `Deleted ${retentionTerm(R.guestPushIdleDays)} after last use; one that follows a single order, ` +
      `${retentionTerm(R.guestPushOrderEndDays)} after that order ends. Turning updates off deletes it at once`,
    enforcedBy: sweep('guest-push'),
  },
  {
    id: 'booking-contacts',
    data: 'Reservation and waitlist contact details',
    rule: `Removed ${retentionTerm(R.bookingContactDays)} after the booking or visit date`,
    enforcedBy: sweep('booking-contacts'),
  },
  {
    id: 'booking-trackers',
    data: 'Online booking tracker links and the requesting device (hashed)',
    rule: `Cleared ${retentionTerm(R.bookingTrackerDays)} after the booking date`,
    enforcedBy: sweep('booking-trackers'),
  },
  {
    id: 'order-guest-contacts',
    data: 'Guest contact details copied onto orders and payments',
    rule:
      `Removed after ${retentionTerm(R.orderGuestContactDays)}. Invoice and GST fields are kept ${years(R.invoiceFieldYears)}; ` +
      `on an invoice of ₹${R.largeB2cInvoiceInr.toLocaleString('en-IN')} or more to an unregistered buyer, ` +
      `so are the buyer’s name and address, as GST invoice rules require`,
    pendingLegal: true,
    enforcedBy: sweep('order-guest-contacts'),
  },
  {
    id: 'inactive-guests',
    data: 'A restaurant’s inactive guest records',
    rule:
      `Set by the restaurant (off unless it turns it on, after ${R.inactiveGuest.allowedYears.join(', ')} years without a visit); ` +
      `erased with ${R.inactiveGuest.noticeHours} hours’ notice to the owner`,
    enforcedBy: sweep('inactive-guests'),
  },
  {
    id: 'departed-recipients',
    data: 'Daily-summary recipients of people who left a business',
    rule: `Deleted ${retentionTerm(R.departedRecipientDays)} after they leave`,
    enforcedBy: sweep('departed-recipients'),
  },
  {
    id: 'consent-records',
    data: 'Consent and notice records',
    rule: `Kept while the account exists, then ${years(R.consentProofYears)} as proof`,
    enforcedBy: sweep('consent-records'),
  },
  {
    id: 'audit-logs',
    data: 'Audit logs',
    rule: `At least ${retentionTerm(R.auditMinDays)}; deleted after ${retentionTerm(R.auditPurgeDays)} unless needed for a legal claim`,
    enforcedBy: sweep('audit-logs'),
  },
  {
    id: 'webhook-events',
    data: 'Payment webhook records',
    rule: `Deleted after ${retentionTerm(R.webhookEventDays)}`,
    enforcedBy: { kind: 'job', job: 'auth:data-retention' },
  },
  {
    id: 'assistant',
    data: 'Assistant conversations',
    rule: `${retentionTerm(ASSISTANT_RETENTION.deletedDays)} after you delete them, or ${retentionTerm(ASSISTANT_RETENTION.inactiveDays)} after the last message`,
    enforcedBy: { kind: 'job', job: 'agent:retention' },
  },
  {
    id: 'catalog-backfill-leftovers',
    data: 'Menu fields left over from the move to the new catalog storage (audit only)',
    rule: `Deleted ${retentionTerm(R.catalogBackfillLeftoverDays)} after the old menu storage is removed`,
    enforcedBy: sweep('catalog-leftovers'),
  },
  {
    // RX-49: a customer's measurements and the staff's notes on a tailoring
    // ticket (sealed). A customer's erasure clears them at once.
    id: 'alteration-details',
    data: 'Alteration measurements and notes (sealed)',
    rule: `Cleared ${retentionTerm(R.alterationDetailDays)} after the garment is collected or the ticket cancelled (or after its due date, if never collected)`,
    enforcedBy: sweep('alteration-details'),
  },
  {
    // RX-70: a walk-in's name and the notes on an estimate (sealed), and its
    // public link. A customer's erasure clears the notes and link at once.
    id: 'estimate-details',
    data: 'Estimate walk-in names, notes (sealed) and share links (hashed)',
    rule: `Cleared ${retentionTerm(R.estimateDetailDays)} after the estimate's validity date`,
    enforcedBy: sweep('estimate-details'),
  },
  {
    // RX-69: the dues reminder's statement link (a bearer token, stored as
    // its hash) and when it was opened.
    id: 'statement-links',
    data: 'Customer statement links (hashed) and when they were opened',
    rule: `Deleted ${retentionTerm(R.statementLinkDays)} after the link stops working (expired, replaced or paid)`,
    enforcedBy: sweep('statement-links'),
  },
  {
    // RX-69: the reminder log (ids, channels and the amount owed then; no
    // contact details or words).
    id: 'dues-reminders',
    data: 'Dues reminders sent to a customer (when, how, the amount owed then)',
    rule:
      'Kept with the business’s receivables records while the business uses Luna. ' +
      'Removed when a closed business’s data is erased (above)',
    enforcedBy: {
      kind: 'none',
      why: 'ids, channels and amounts only (no contact details): part of the business’s collection record, like its receipts',
    },
  },
  {
    id: 'platform-invoices',
    data: 'Platform (subscription) invoices',
    rule: `${years(R.platformInvoiceYears)}, as tax law requires`,
    pendingLegal: true,
    enforcedBy: {
      kind: 'none',
      why: `the first invoices were issued in 2026; none reaches ${R.platformInvoiceYears} years before 2034`,
    },
  },
  {
    // RX-24: the IRP bulk payload and the portal's signed invoice and QR
    // (buyer name, address, GSTIN; encrypted). RX-25: the e-way bill bulk
    // entry (buyer name and address; encrypted), number, validity and the
    // transport details (vehicle, transporter; encrypted). A customer's
    // erasure clears the reported copies on invoices that don't legally
    // keep the recipient.
    id: 'einvoice-records',
    data: 'E-invoice and e-way bill records (the invoice as reported to the GST e-invoice and e-way bill portals, its IRN, signed QR, e-way bill number and transport details)',
    rule: `Kept with the invoice for ${years(R.invoiceFieldYears)}, as GST invoice rules require`,
    enforcedBy: {
      kind: 'none',
      why: `e-invoice records began in October 2026; none reaches ${R.invoiceFieldYears} years before 2034`,
    },
  },
  {
    id: 'account-deletion',
    data: 'A deleted account',
    rule: `Erased ${retentionTerm(R.accountDeletionDays)} after the request (you can cancel until then)`,
    enforcedBy: { kind: 'job', job: 'auth:data-retention' },
  },
  {
    id: 'privacy-requests',
    data: 'Privacy requests sent through our form (your name, email, message)',
    rule:
      `Deleted ${R.privacyIntakeUnverifiedHours} hours after sending if the email is never confirmed; ` +
      `otherwise kept ${retentionTerm(R.privacyIntakeClosedDays)} after the request is closed, as proof of our answer, ` +
      `then the name, email, message and address are removed`,
    enforcedBy: { kind: 'job', job: 'privacy-requests:intake-retention' },
  },
  {
    id: 'product-analytics',
    data: 'Product usage statistics and error reports',
    rule: `Deleted after ${retentionTerm(R.productAnalyticsEventDays)}`,
    pendingLegal: true,
    enforcedBy: {
      kind: 'processor',
      processor: 'posthog',
      setting: `project data retention: events ${R.productAnalyticsEventDays} days`,
    },
  },
  {
    id: 'session-recordings',
    data: 'Session recordings (only with consent; text and inputs hidden)',
    rule: `Deleted after ${retentionTerm(R.sessionRecordingDays)}`,
    pendingLegal: true,
    enforcedBy: {
      kind: 'processor',
      processor: 'posthog',
      setting: `project recording retention: ${R.sessionRecordingDays} days`,
    },
  },
  {
    id: 'business-closing',
    data: 'A closed business’s data',
    rule:
      `Exportable for ${retentionTerm(R.businessClosingDays)} after the business is closed (the owner can cancel until then); ` +
      `then guests’ personal data, staff names and supplier contacts and bank details are erased, and the remaining records are deleted after ${years(R.invoiceFieldYears)}`,
    pendingLegal: true,
    enforcedBy: sweep('business-offboarding'),
  },
  {
    // RX-02: suppliers are the business's own purchase records (books of
    // account); a sole proprietor's contact and bank details are personal
    // data. A supplier contact's request is handled by the business, which
    // edits or deletes the supplier.
    id: 'supplier-contacts',
    data: 'Supplier contact person, phone, email and bank details (bank details sealed)',
    rule:
      'Kept while the business uses Luna; the business edits or deletes them at any time. ' +
      'Removed when a closed business’s data is erased (above)',
    enforcedBy: {
      kind: 'none',
      why: 'the business’s own records, edited or deleted by the business; the business-offboarding sweep (business-closing row) clears them',
    },
  },
  {
    // RX-51: the brand's supplier master, kept by franchise HQ. Outlet
    // copies linked to it are `supplier-contacts` rows of each outlet.
    id: 'brand-supplier-contacts',
    data: 'A brand’s supplier list: contact person, phone, email and bank details (bank details sealed)',
    rule:
      'Kept while the brand uses Luna; head office edits or deletes them at any time. ' +
      'Deleted with the brand; each outlet’s linked copy then stays with the outlet (above)',
    enforcedBy: {
      kind: 'none',
      why: 'head office’s own records, edited or deleted by it; deleting the franchise deletes them (FranchiseService.delete)',
    },
  },
];

/** The rows whose values are still waiting on legal confirmation. */
export const RETENTION_PENDING_LEGAL: readonly RetentionPolicyRow[] = RETENTION_POLICY.filter(
  (r) => r.pendingLegal === true,
);

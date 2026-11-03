/**
 * Customers phase A (customers-brief §6, §10): statuses, the marketing-consent
 * model, the consent notice, masking and phone test vectors shared by the API
 * and the web app.
 */

/** `customers.status` (CHECK in 20261017100000_customers_core). */
export const CUSTOMER_STATUSES = ['active', 'inactive', 'erased', 'merged'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

/** Statuses a person can set on a customer by editing it. */
export const CUSTOMER_EDITABLE_STATUSES = ['active', 'inactive'] as const;

/** Statuses the list shows unless asked (erased is a filter; merged never). */
export const CUSTOMER_LISTED_STATUSES = ['active', 'inactive'] as const;

/** Every channel the consent model stores. */
export const CONSENT_CHANNELS = ['email', 'sms', 'whatsapp'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

/**
 * Channels the API accepts writes for at launch. SMS and WhatsApp are deferred
 * with SMS (FIX-LOG 2026-10-06), so only email is collected.
 */
export const CONSENT_CHANNELS_ACCEPTED = ['email'] as const satisfies readonly ConsentChannel[];

export const CONSENT_PURPOSES = ['marketing'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

/**
 * `granted` is the only state that receives marketing. `withdrawn` is a staff
 * change; `unsubscribed` is the customer's own (the email link). No row means
 * no consent.
 */
export const CONSENT_STATES = ['granted', 'withdrawn', 'unsubscribed'] as const;
export type ConsentState = (typeof CONSENT_STATES)[number];

export const CONSENT_SOURCES = [
  'staff_in_person',
  'staff_phone',
  'staff_written',
  'online_checkout',
  'qr',
  'unsubscribe_link',
  'import',
  'merge',
  'erasure',
] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

/** Sources a manager can pick when recording consent in person. */
export const CONSENT_STAFF_SOURCES = [
  'staff_in_person',
  'staff_phone',
  'staff_written',
] as const satisfies readonly ConsentSource[];

export const CONSENT_SOURCE_LABELS: Record<ConsentSource, string> = {
  staff_in_person: 'in person',
  staff_phone: 'phone call',
  staff_written: 'written form',
  online_checkout: 'online checkout',
  qr: 'QR order',
  unsubscribe_link: 'unsubscribe link',
  import: 'import',
  merge: 'customer merge',
  erasure: 'erasure',
};

/**
 * Most restrictive first: a merge keeps the earliest entry of this list that
 * either side holds (an unsubscribe beats a grant; no row beats nothing).
 */
export const CONSENT_RESTRICTIVENESS: readonly (ConsentState | 'none')[] = [
  'unsubscribed',
  'withdrawn',
  'none',
  'granted',
];

/** The more restrictive of two consent states (`null` = no row). */
export function mostRestrictiveConsent(
  a: ConsentState | null,
  b: ConsentState | null,
): ConsentState | null {
  const rank = (s: ConsentState | null) => CONSENT_RESTRICTIVENESS.indexOf(s ?? 'none');
  return rank(a) <= rank(b) ? a : b;
}

/**
 * Whether a transition is allowed and what it needs (DPDP §6: affirmative,
 * withdrawal as easy as giving). Re-granting after the customer unsubscribed
 * needs a fresh attestation, which every grant already carries; `import` can
 * never re-grant. A change to the same state is a no-op for the caller.
 */
export function consentTransitionError(
  from: ConsentState | null,
  to: ConsentState,
  source: ConsentSource,
): 'CONSENT_REGRANT_REQUIRES_ATTESTATION' | null {
  if (to === 'granted' && from === 'unsubscribed' && source === 'import') {
    return 'CONSENT_REGRANT_REQUIRES_ATTESTATION';
  }
  return null;
}

/** Bumped whenever the notice wording changes; stored on every event. */
export const CONSENT_NOTICE_VERSION = 'email-marketing-v1';

/** The Data Protection Board of India complaint page. */
export const DATA_PROTECTION_BOARD_URL = 'https://www.dpboard.gov.in/';

/**
 * The exact notice a manager shows (and the customer agrees to) before email
 * marketing consent is recorded. Its SHA-256 is stored with the event, so the
 * business can prove what was shown (DPDP §6(10)).
 */
export function consentNoticeText(businessName: string): string {
  return [
    `${businessName} would like to send you offers and news by email.`,
    'We use your email address only for this, and only if you agree.',
    'You can stop at any time: use the unsubscribe link in any email, or ask our staff.',
    `If you have a complaint about how your data is used, you can contact the Data Protection Board of India (${DATA_PROTECTION_BOARD_URL}).`,
  ].join(' ');
}

/** `•••• 3210` from the stored last four digits (or '' when unknown). */
export function maskPhoneLast4(last4: string | null | undefined): string {
  return last4 ? `•••• ${last4}` : '';
}

/** `a•••@gmail.com`. Empty for empty input; never echoes the local part. */
export function maskEmailAddress(email: string | null | undefined): string {
  const v = (email ?? '').trim();
  if (!v) return '';
  const at = v.lastIndexOf('@');
  if (at < 1) return '•••';
  return `${v[0]}•••${v.slice(at)}`;
}

/**
 * True when a value is the AES-GCM field envelope: today's versioned
 * `v1:<kid>:iv:tag:ct` (kid = 8 hex chars) or the legacy `iv:tag:ct`, base64
 * parts. The UI renders such a value as "Unavailable" (CRM-FR-40), and
 * contract tests assert no response contains one.
 */
export function isCiphertextEnvelope(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  return /^(?:v\d+:[0-9a-f]{8}:)?[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]{22}==:[A-Za-z0-9+/]+={0,2}$/.test(
    value,
  );
}

/**
 * Phone test vectors shared by the API (`resolveCustomerPhone`) and the web
 * normaliser, so the till and the server agree on what one handset is.
 * `null` = must be refused.
 */
export const PHONE_TEST_VECTORS: readonly { input: string; e164: string | null }[] = [
  { input: '9876543210', e164: '+919876543210' },
  { input: '09876543210', e164: '+919876543210' },
  { input: '+91 98765 43210', e164: '+919876543210' },
  { input: '+91-98765-43210', e164: '+919876543210' },
  { input: '919876543210', e164: '+919876543210' },
  { input: ' 98765 43210 ', e164: '+919876543210' },
  { input: '12ab', e164: null },
  { input: '12345', e164: null },
  { input: '', e164: null },
];

/** Customer-merge contact fields a manager picks a side for. */
export const CUSTOMER_MERGE_FIELDS = ['name', 'phone', 'email', 'address', 'taxId'] as const;
export type CustomerMergeField = (typeof CUSTOMER_MERGE_FIELDS)[number];

/** Page size cap for STAFF on the customer list (D8, BE-CUS-23). */
export const CUSTOMER_STAFF_PAGE_SIZE = 25;

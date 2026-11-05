/**
 * Notices, consent versions and the sub-processor register (compliance PR-5).
 *
 * One source for what the published legal pages say and what the API and the
 * apps record against them:
 *
 * - `CONSENT_POLICY_VERSION`: the privacy-notice version staff acknowledge on
 *   `/consent` (`consent_records.consent_type = 'notice_ack'`). Bumping it
 *   makes everyone re-acknowledge on their next visit.
 * - `END_CUSTOMER_NOTICE_VERSION`: the notice a storefront customer accepts,
 *   with the "I am 18 or older" declaration, before an account is used.
 * - `GUEST_NOTICE_VERSION`: the per-restaurant guest notice Luna hosts.
 * - `SUBPROCESSORS`: rendered as the marketing `/subprocessors` page and
 *   checked against the API's `.env.example` provider families
 *   (`test/legal.test.ts`), so a new provider can't ship undisclosed.
 * - The retention table the privacy page shows is `RETENTION_POLICY`
 *   (`./retention.ts`, compliance PR-3), the same numbers the sweeps run on.
 *
 * Nothing here names the brand: copy that needs it is filled at render.
 */

/**
 * Privacy-notice version staff acknowledge (was `'1.0'` before PR-5; `'2.1'`
 * adds product analytics, PostHog plan PR 1).
 */
export const CONSENT_POLICY_VERSION = '2.1';

/**
 * When the current privacy notice takes effect (YYYY-MM-DD, IST): the day
 * PostHog may start receiving data (`2026-11-add-posthog`). The notice is
 * published, and staff asked to read it, ahead of that day.
 */
export const PRIVACY_NOTICE_DATE = '2026-11-22';

/** The storefront-customer notice version recorded with the age declaration. */
export const END_CUSTOMER_NOTICE_VERSION = '2.0';

/**
 * The per-restaurant guest notice version: `'1.1'` added usage statistics
 * (PostHog plan PR 1); `'1.2'` adds reviews (what is public, what stays with
 * the business) and delivery (address and pin shared with the rider, the
 * rider's live location) (consumer-pages-plan v2 §14.1, CX8); `'1.3'` adds
 * order and booking updates (email to a verified account address, browser
 * notifications only after the guest turns them on, sealed at rest) (CX10).
 */
export const GUEST_NOTICE_VERSION = '1.3';

/**
 * The notice version a guest's usage-statistics choice was asked under
 * (`ocopus:guest-analytics`). Kept apart from {@link GUEST_NOTICE_VERSION}
 * so a notice change that doesn't touch statistics (1.2: reviews, delivery)
 * doesn't ask every guest again; bump it when the `#analytics` part changes.
 */
export const GUEST_ANALYTICS_NOTICE_VERSION = '1.1';

/**
 * The staff consent kinds that are optional and withdrawable. Account
 * processing rests on the contract and legitimate use (DPDP s.7), not on
 * consent, so only these are asked for as consent.
 */
export const OPTIONAL_STAFF_CONSENTS = ['marketing', 'analytics'] as const;

/** The consent-record type a notice acknowledgement is stored under. */
export const NOTICE_ACK_CONSENT = 'notice_ack' as const;

/**
 * Minimum age for a storefront account and loyalty enrolment (DPDP s.9: a
 * child is anyone under 18, and we don't run a verifiable parental-consent
 * flow, so under-18 accounts are refused).
 */
export const MINIMUM_ACCOUNT_AGE = 18;

// ── Guest notice ──────────────────────────────────────────────────────────

/** What a guest is giving their details for, per intake surface. */
export type GuestIntakeSurface = 'qr' | 'online' | 'waitlist' | 'reservation';

const GUEST_PURPOSE: Record<GuestIntakeSurface, string> = {
  qr: 'this order',
  online: 'this order',
  waitlist: 'your place in the queue',
  reservation: 'this booking',
};

/**
 * The one-line notice under a guest contact field, e.g. "Spice Route uses your
 * name and phone to manage this order." The links ("Privacy", "Contact") are
 * added by the UI.
 */
export function guestNoticeLine(
  restaurantName: string,
  surface: GuestIntakeSurface,
  audience: 'guest' | 'staff' = 'guest',
): string {
  const name = restaurantName.trim() || 'This restaurant';
  if (audience === 'staff') {
    const purpose = surface === 'waitlist' ? 'their place in the queue' : 'this booking';
    return `${name} uses the guest’s name and phone to manage ${purpose}.`;
  }
  return `${name} uses your name and phone to manage ${GUEST_PURPOSE[surface]}.`;
}

/** Path of the guest notice page the web app hosts for a restaurant. */
export function guestNoticePath(slug: string): string {
  return `/privacy/${encodeURIComponent(slug)}`;
}

// ── Sub-processors ────────────────────────────────────────────────────────

/**
 * `active`: in use wherever its feature is on. `standby`: in the code but
 * switched off by configuration (for the AI providers, not listed in
 * `AI_PROVIDERS_DISCLOSED`). `legacy`: kept only for existing records.
 */
export type SubprocessorStatus = 'active' | 'standby' | 'legacy';

/**
 * `ours`: engaged by us for the service. `restaurant`: a service a restaurant
 * connects with its own account (its contract, not ours); listed so guests
 * and restaurants can see where data goes.
 */
export type SubprocessorEngagement = 'ours' | 'restaurant';

export interface Subprocessor {
  readonly id: string;
  /** Display name; a `[bracketed]` value is a placeholder still to decide. */
  readonly name: string;
  readonly purpose: string;
  /** Categories of personal data it receives. */
  readonly data: readonly string[];
  /** Where it processes the data. */
  readonly region: string;
  readonly status: SubprocessorStatus;
  readonly engagement: SubprocessorEngagement;
  /** When it is used, in one line ("Only when a business turns on …"). */
  readonly when?: string;
  /** Link to the signed or accepted DPA; null until one is on record. */
  readonly dpaUrl: string | null;
  /**
   * The API `.env.example` variable prefixes that configure it. The drift
   * test fails on a provider-looking variable no entry (and no entry in
   * `NON_PROVIDER_ENV`) claims.
   */
  readonly envPrefixes: readonly string[];
}

export const SUBPROCESSORS: readonly Subprocessor[] = [
  {
    id: 'hosting',
    name: '[Database and server host]',
    purpose: 'Runs the application servers, the database, the cache and backups.',
    data: ['Everything the service stores'],
    region: '[Region: India (Mumbai) planned]',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['DATABASE_URL', 'REDIS_URL'],
  },
  {
    id: 'razorpay-billing',
    name: 'Razorpay Software Private Limited',
    purpose: 'Takes subscription payments for our plans.',
    data: ['Billing contact name, email and phone', 'Billing address and GSTIN', 'Payment references'],
    region: 'India',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['RZP_', 'RAZORPAY_'],
  },
  {
    id: 'dodo',
    name: 'Dodo Payments',
    purpose: 'Earlier subscription billing, kept for existing subscriptions.',
    data: ['Account email', 'Plan and payment references'],
    region: 'United States and global',
    status: 'legacy',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['DODO_'],
  },
  {
    id: 'resend',
    name: 'Resend (Plus Five Five, Inc.)',
    purpose: 'Sends account, receipt, invoice and campaign email.',
    data: ['Recipient email address', 'Email content (receipts, invoices, sign-in codes)'],
    region: 'United States',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['RESEND_', 'MAIL_'],
  },
  {
    id: 'whatsapp',
    name: 'Meta Platforms (WhatsApp Business Platform)',
    purpose: 'Sends the daily summary and receipts on WhatsApp.',
    data: ['Recipient phone number', 'Message content'],
    region: 'Global',
    status: 'active',
    engagement: 'ours',
    when: 'Only to numbers that opted in.',
    dpaUrl: null,
    envPrefixes: ['WHATSAPP_'],
  },
  {
    id: 'cloudinary',
    name: 'Cloudinary Ltd.',
    purpose: 'Stores and resizes menu photos, logos and profile photos.',
    data: ['Images you upload (a profile photo can show a face)'],
    region: 'Multi-region',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['CLOUDINARY_'],
  },
  {
    id: 'google-signin',
    name: 'Google LLC (Sign in with Google)',
    purpose: 'Lets storefront customers and staff sign in with a Google account.',
    data: ['Name, email address and profile photo from the Google account'],
    region: 'United States',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['CUSTOMER_AUTH_GOOGLE_'],
  },
  {
    id: 'google-fcm',
    name: 'Google LLC (Firebase Cloud Messaging)',
    purpose: 'Delivers push notifications to the Android app.',
    data: ['Device push token', 'Notification content (no customer details)'],
    region: 'United States',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['FCM_'],
  },
  {
    id: 'apple-apns',
    name: 'Apple Inc. (Apple Push Notification service)',
    purpose: 'Delivers push notifications to Apple devices.',
    data: ['Device push token', 'Notification content (no customer details)'],
    region: 'United States',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['APNS_'],
  },
  {
    id: 'web-push',
    name: 'Browser push services (Google, Mozilla, Apple, Microsoft)',
    purpose: 'Deliver web push notifications to the browser you turned them on in.',
    data: ['Browser push endpoint', 'Encrypted notification content (no customer details)'],
    region: 'Global',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['VAPID_', 'PUSH_ENABLED'],
  },
  {
    id: 'cloudflare-ai-gateway',
    name: 'Cloudflare, Inc. (AI Gateway)',
    purpose: 'Routes in-app assistant requests to the model provider. Request logging is off.',
    data: ['Assistant questions and lookup results, with phone numbers, emails, addresses and tax ids replaced by placeholders'],
    region: 'Global',
    status: 'active',
    engagement: 'ours',
    when: 'Only when a business has the assistant turned on.',
    dpaUrl: null,
    envPrefixes: ['CF_AI_GATEWAY_', 'CF_AIG_'],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter, Inc.',
    purpose: 'Runs the in-app assistant’s language model, only with model hosts that neither keep nor train on requests.',
    data: ['Assistant questions and lookup results, with phone numbers, emails, addresses and tax ids replaced by placeholders'],
    region: 'United States',
    status: 'active',
    engagement: 'ours',
    when: 'Only when a business has the assistant turned on.',
    dpaUrl: null,
    envPrefixes: ['OPENROUTER_'],
  },
  {
    id: 'groq',
    name: 'Groq, Inc.',
    purpose: 'Assistant model provider supported by the code. Switched off: no data is sent to it.',
    data: ['None while switched off'],
    region: 'United States',
    status: 'standby',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['GROQ_'],
  },
  {
    id: 'cerebras',
    name: 'Cerebras Systems Inc.',
    purpose: 'Assistant model provider supported by the code. Switched off: no data is sent to it.',
    data: ['None while switched off'],
    region: 'United States',
    status: 'standby',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: ['CEREBRAS_'],
  },
  {
    id: 'twilio',
    name: 'Twilio Inc.',
    purpose: 'Text-message provider supported by the code. Not configured: no messages or numbers are sent to it.',
    data: ['None while not configured'],
    region: 'United States',
    status: 'standby',
    engagement: 'ours',
    dpaUrl: null,
    // Read through the config service (TWILIO_*), not listed in .env.example.
    envPrefixes: [],
  },
  {
    id: 'map-tiles',
    name: 'OpenStreetMap Foundation (map tiles)',
    purpose: 'Draws the map when a delivery location is picked or a delivery is tracked.',
    data: ['IP address and the map area requested (no name or phone)'],
    region: 'United Kingdom and global',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: [],
  },
  {
    id: 'mapbox',
    name: 'Mapbox, Inc.',
    purpose:
      'Draws the maps (an outlet’s location in Settings and setup, a picture of the outlet on its public store page, and the delivery and tracking maps) when a map is shown, finds addresses typed into an address search or near a pin being placed (a delivery address), finds the map spot of a business address on our request, and works out the road route and arrival time from a delivery rider to the delivery area while an order is on its way.',
    data: [
      'IP address, device and browser type, and the map area requested',
      'The location being looked at (an outlet’s or a delivery pin), the text typed into an address search, and a business’s own address when we look up its map spot; never a name, phone number or email',
      'While an order is out for delivery: the rider’s approximate position (rounded to about 100 m) and the delivery area, as coordinates only, to draw the route; never the rider’s name, phone number or the order',
    ],
    region: 'United States',
    status: 'active',
    engagement: 'ours',
    when: 'Only when a map is opened or an address is searched; pages without either send nothing.',
    dpaUrl: null,
    // A browser-side public token (the web app's PUBLIC_MAPBOX_TOKEN), also
    // for address search and reverse geocoding (MAP-2); MAP-3's secret
    // MAPBOX_SECRET_TOKEN is read only by the re-geocode script.
    envPrefixes: ['MAPBOX_'],
  },
  {
    id: 'posthog',
    name: 'PostHog Inc. (PostHog Cloud EU)',
    purpose:
      'Product usage statistics, error reports and, with consent, session recordings, so we can see what works and fix what breaks.',
    data: [
      'An internal account id (never a name, email or phone number), the business id, role, plan and app type',
      'Which screens and actions were used (never amounts or what was typed)',
      'Error reports with contact details removed',
      'Session recordings with all text, inputs and images hidden',
    ],
    region: 'European Union (Frankfurt)',
    status: 'active',
    engagement: 'ours',
    when: 'Only with your consent; on guest and website pages, visits are counted without cookies until you allow more.',
    dpaUrl: null,
    envPrefixes: ['POSTHOG_'],
  },
  {
    id: 'plausible',
    name: 'Plausible Insights OÜ',
    purpose: 'Counts visits to this website, without cookies.',
    data: ['Page views counted without cookies or stored IP addresses'],
    region: 'European Union',
    status: 'active',
    engagement: 'ours',
    dpaUrl: null,
    envPrefixes: [],
  },
  {
    id: 'restaurant-gateways',
    name: 'Razorpay or Stripe, on the restaurant’s own account',
    purpose: 'Take a guest’s online payment for the restaurant. The restaurant contracts with them directly.',
    data: ['Payment references; card and UPI details stay with the provider'],
    region: 'India (Razorpay), global (Stripe)',
    status: 'active',
    engagement: 'restaurant',
    dpaUrl: null,
    envPrefixes: [],
  },
];

/**
 * `.env.example` variables that configure our own behaviour, not a third
 * party, matched by prefix. Anything not here and not claimed by an entry in
 * `SUBPROCESSORS` fails the drift test.
 */
export const NON_PROVIDER_ENV: readonly string[] = [
  'AGENT_',
  'AI_PROVIDERS_DISCLOSED',
  'AI_PROVIDER_FAKE',
  'AI_TENANT_ENABLE',
  'AI_TOOL_APPROVAL_SECRET',
  'APP_NAME',
  // The version in our outbound User-Agent (product lookups).
  'APP_VERSION',
  'AUTH_',
  'BETTER_AUTH_',
  'BILLING_',
  'BLIND_INDEX_',
  'BULLMQ_',
  // The catalog read path and its menu cache (CAT-4).
  'CATALOG_',
  'CUSTOMER_AUTH_BASE_URL',
  'CUSTOMER_AUTH_SECRET',
  // Phone sign-in is off at launch; only the console SMS sender exists.
  'CUSTOMER_PHONE_OTP',
  'SMS_',
  'DATABASE_POOL_',
  // Connection settings for the same database host (perf PR 3: PgBouncer,
  // prepared statements, the direct URL for migrations).
  'DATABASE_PGBOUNCER',
  'DATABASE_PREPARED_STATEMENTS',
  'DIRECT_DATABASE_URL',
  'DESKTOP_UPDATE_',
  'EMAIL_MARK_URL',
  'FIELD_ENCRYPTION_',
  // Where privacy requests and their alerts go (compliance PR-4).
  'GRIEVANCE_OFFICER_EMAIL',
  // The guest domain's origin (PR D1).
  'GUEST_ORIGIN',
  'HTTP_',
  'LOG_LEVELS',
  'MARKETING_URL',
  'NATIVE_',
  'NODE_ENV',
  'OFFLINE_GRANT_',
  // Our own seller identity on platform invoices.
  'PLATFORM_',
  'PORT',
  'PRIVACY_ADMIN_EMAIL',
  // Holds our own sub-processor change emails on a preview with real owners.
  'SUBPROCESSOR_NOTICES',
  // Product details on scan: Open Food Facts and its siblings get only a
  // barcode (public product data, no personal data), so they aren't
  // subprocessors; they are credited on /credits.
  'PRODUCT_LOOKUP_',
  // Guest channels waiting on DLT registration, off by default (CX10).
  'RIDER_SMS_ENABLE',
  'BOOKING_SMS_ENABLE',
  // RX-49: alteration-ready texts, off until the DLT template is registered.
  'ALTERATION_SMS_ENABLE',
  // RX-69: dues reminder texts, off until the DLT template is registered.
  'DUES_SMS_ENABLE',
  // Our own retention sweeps (compliance PR-3).
  'RETENTION_',
  'SECURITY_CONTACT_EMAIL',
  'SESSION_',
  'SUPER_ADMIN_',
  'SUPPORT_EMAIL',
  'TENANT_ISOLATION_',
  'TRUST_',
];

/** The entry (or `'config'`) that claims an env var, or null when none does. */
export function envFamilyOf(name: string): string | null {
  for (const s of SUBPROCESSORS) {
    if (s.envPrefixes.some((p) => name.startsWith(p))) return s.id;
  }
  return NON_PROVIDER_ENV.some((p) => name.startsWith(p)) ? 'config' : null;
}

/**
 * A planned sub-processor change, announced to subscribed owners at least 30
 * days before `effectiveFrom` (DPA §6). Append-only: an entry is announced
 * once (recorded as a `subprocessor.change_notice` platform audit row).
 */
export interface SubprocessorChange {
  /** Stable id, e.g. `2026-11-add-msg91`. */
  readonly id: string;
  readonly kind: 'add' | 'remove' | 'change';
  readonly subprocessor: string;
  readonly summary: string;
  /** YYYY-MM-DD; must be ≥ 30 days after the announcement. */
  readonly effectiveFrom: string;
}

/** Notice period before a new sub-processor starts receiving data. */
export const SUBPROCESSOR_NOTICE_DAYS = 30;

export const SUBPROCESSOR_CHANGES: readonly SubprocessorChange[] = [
  {
    id: '2026-11-add-posthog',
    kind: 'add',
    subprocessor: 'PostHog Inc. (PostHog Cloud EU)',
    summary:
      'Product usage statistics, error reports and session recordings, processed in the European Union. Staff are included only if they agree, in Account › Privacy; guests and website visitors are counted without cookies until they allow more. Statistics our servers send about a business name no person.',
    effectiveFrom: '2026-11-22',
  },
  {
    id: '2026-11-remove-plausible',
    kind: 'remove',
    subprocessor: 'Plausible Insights OÜ',
    summary: 'Website visits are counted with PostHog instead, still without cookies until a visitor allows more.',
    effectiveFrom: '2026-11-22',
  },
  {
    id: '2026-12-add-mapbox',
    kind: 'add',
    subprocessor: 'Mapbox, Inc.',
    summary:
      'Draws the maps in place of OpenStreetMap’s public map tiles and finds typed addresses, from the United States: the map area being viewed, the address text searched and the device’s IP address, never names or contact details.',
    effectiveFrom: '2026-12-07',
  },
  {
    // MAP-5: a new kind of data for an already announced sub-processor, so
    // its own notice (the add-mapbox one may already have been emailed).
    id: '2026-12-change-mapbox-directions',
    kind: 'change',
    subprocessor: 'Mapbox, Inc.',
    summary:
      'Mapbox also works out the road route and arrival time on a guest’s delivery tracker: while an order is on its way it gets the rider’s approximate position (rounded to about 100 m) and the delivery area, as coordinates only, never the rider’s or guest’s name, phone number or the order.',
    effectiveFrom: '2026-12-07',
  },
  {
    id: '2026-12-remove-osm-tiles',
    kind: 'remove',
    subprocessor: 'OpenStreetMap Foundation (map tiles)',
    summary: 'Maps are drawn by Mapbox instead.',
    effectiveFrom: '2026-12-07',
  },
];

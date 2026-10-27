import {
  CONSENT_TYPES,
  FEATURE_TIERS,
  SUBSCRIPTION_STATUSES,
  enterpriseAnchor,
  planSlugToTier,
  type ConsentType,
  type EnterpriseAnchor,
  type FeatureTier,
  type UserDateFormat,
  type UserTimeFormat,
} from '@ocopus/domain/browser';

/**
 * The signed-in user's own data (PRD 01 §5.5–5.7, PRD 18 §5.6), read from
 * the contract types of the account-area API batch (BE-12, BE-36, typed
 * `/users` and `/subscription` responses). The parsers turn them into what
 * the screens render: ISO strings, plan limits as kinds rather than
 * sentinels, and no field the launch UI must not show (push). Consent
 * responses are still untyped in the contract and are read defensively.
 */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const bool = (v: unknown, fallback = false): boolean => (typeof v === 'boolean' ? v : fallback);
const isoOrNull = (v: unknown): string | null => {
  if (typeof v !== 'string' && !(v instanceof Date)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

// ── Profile and deletion (AUTH-FR-23, -25..27) ─────────────────────────

/** Days between a deletion request and anonymisation (BE-12). */
export const DELETION_GRACE_DAYS = 30;

export interface AccountProfile {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly image: string | null;
  readonly emailVerified: boolean;
  /** Null when the API doesn't send it (dev before BE-12); use the session's flag then. */
  readonly twoFactorEnabled: boolean | null;
  readonly createdAt: string | null;
  /** Set while a deletion is pending (BE-12); null otherwise or when unknown. */
  readonly deletionRequestedAt: string | null;
  /** When the account is anonymised. */
  readonly deletionScheduledFor: string | null;
  /** The saved UI language (BCP 47); null when the API doesn't send it. */
  readonly language: string | null;
}

function scheduledFor(requestedAt: string | null, scheduled: unknown): string | null {
  const explicit = isoOrNull(scheduled);
  if (explicit || !requestedAt) return explicit;
  return new Date(new Date(requestedAt).getTime() + DELETION_GRACE_DAYS * 86_400_000).toISOString();
}

/** `GET /users/profile` (and `/users/me` once BE-12 ships): `{ user }`. */
export function parseProfile(raw: unknown): AccountProfile {
  const u = isRecord(raw) && isRecord(raw.user) ? raw.user : {};
  const requestedAt = isoOrNull(u.deletionRequestedAt);
  return {
    id: str(u.id),
    email: str(u.email),
    name: str(u.name),
    image: strOrNull(u.image),
    emailVerified: bool(u.emailVerified),
    twoFactorEnabled: typeof u.twoFactorEnabled === 'boolean' ? u.twoFactorEnabled : null,
    createdAt: isoOrNull(u.createdAt),
    deletionRequestedAt: requestedAt,
    deletionScheduledFor: scheduledFor(requestedAt, u.deletionScheduledFor),
    language: strOrNull(u.language),
  };
}

export interface DeletionStatus {
  readonly message: string;
  readonly deletionRequestedAt: string | null;
  readonly deletionScheduledFor: string | null;
}

/**
 * `DELETE /users/me` (202) and `POST /users/me/cancel-deletion`. Before
 * BE-12 the body is `{ message }` only, so a request made now counts from
 * `now` (the API stamps the same instant).
 */
export function parseDeletionStatus(
  raw: unknown,
  requested: boolean,
  now = new Date(),
): DeletionStatus {
  const r = isRecord(raw) ? raw : {};
  const sent = isoOrNull(r.deletionRequestedAt);
  const requestedAt = requested ? (sent ?? now.toISOString()) : null;
  return {
    message: str(r.message),
    deletionRequestedAt: requestedAt,
    deletionScheduledFor: requested ? scheduledFor(requestedAt, r.deletionScheduledFor) : null,
  };
}

/** A business or franchise that blocks deletion (BE-12 `ACCOUNT_OWNS_BUSINESSES`). */
export interface DeletionBlocker {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  /** Business type for the tenant path; absent for franchises. */
  readonly type?: string;
}

export interface DeletionBlockers {
  readonly businesses: readonly DeletionBlocker[];
  readonly franchises: readonly DeletionBlocker[];
}

export const NO_DELETION_BLOCKERS: DeletionBlockers = { businesses: [], franchises: [] };

export function hasDeletionBlockers(b: DeletionBlockers): boolean {
  return b.businesses.length > 0 || b.franchises.length > 0;
}

function blockerList(v: unknown): DeletionBlocker[] {
  return Array.isArray(v)
    ? v.flatMap((x) =>
        isRecord(x) && typeof x.id === 'string'
          ? [
              {
                id: x.id,
                name: str(x.name, 'Untitled'),
                slug: str(x.slug),
                ...(typeof x.type === 'string' ? { type: x.type } : {}),
              },
            ]
          : [],
      )
    : [];
}

/** The `details` of a 409 `ACCOUNT_OWNS_BUSINESSES`; null if it isn't one. */
export function parseDeletionBlockers(details: unknown): DeletionBlockers | null {
  if (!isRecord(details)) return null;
  if (!Array.isArray(details.businesses) && !Array.isArray(details.franchises)) return null;
  return {
    businesses: blockerList(details.businesses),
    franchises: blockerList(details.franchises),
  };
}

/**
 * The client-side pre-check (AUTH-FR-25) from the business list and the
 * franchise list: businesses where the caller is an owner and that are not
 * deleted, and active franchises they founded. The server enforces the same
 * rule (BE-12) and its 409 renders through `parseDeletionBlockers`.
 */
export function deletionBlockersFrom(
  userId: string,
  businesses: readonly {
    id: string;
    name: string;
    slug: string;
    type: string;
    status: string;
    role?: string;
    ownerId?: string;
  }[],
  franchises: readonly {
    id: string;
    name: string;
    slug: string;
    status: string;
    ownerId?: string | null;
  }[],
): DeletionBlockers {
  return {
    businesses: businesses
      .filter(
        (b) => (b.role === 'restaurant_owner' || b.ownerId === userId) && b.status !== 'deleted',
      )
      .map((b) => ({ id: b.id, name: b.name, slug: b.slug, type: b.type })),
    franchises: franchises
      .filter((f) => f.ownerId === userId && f.status === 'active')
      .map((f) => ({ id: f.id, name: f.name, slug: f.slug })),
  };
}

// ── Preferences (AUTH-FR-32..35, BE-36) ────────────────────────────────

/** The notification toggles rendered at launch (push is out of scope, AUTH-FR-34). */
export const NOTIFICATION_PREFERENCE_KEYS = [
  'emailNotifications',
  'orderAlerts',
  'paymentAlerts',
  'securityAlerts',
  'weeklyDigest',
  'marketingEmails',
  'subprocessorNotices',
] as const;
export type NotificationPreferenceKey = (typeof NOTIFICATION_PREFERENCE_KEYS)[number];

export type NotificationPreferences = Readonly<Record<NotificationPreferenceKey, boolean>>;

export interface UserPreferences {
  readonly notifications: NotificationPreferences;
  /**
   * Display preferences (BE-36). Null until the API stores them; AUTH-FR-24
   * keeps those controls hidden while this is null.
   */
  readonly display: DisplayPreferences | null;
}

export interface DisplayPreferences {
  /** BCP 47; null = not chosen (the business default, then English). */
  readonly language: string | null;
  readonly timezone: string;
  readonly dateFormat: UserDateFormat;
  readonly timeFormat: UserTimeFormat;
  readonly defaultBusinessId: string | null;
}

const NOTIFICATION_DEFAULTS: NotificationPreferences = {
  emailNotifications: true,
  orderAlerts: true,
  paymentAlerts: true,
  securityAlerts: true,
  weeklyDigest: true,
  marketingEmails: false,
  subprocessorNotices: true,
};

/** `GET`/`PATCH /users/me/preferences`: `{ preferences }`. */
export function parsePreferences(raw: unknown): UserPreferences {
  const p = isRecord(raw) && isRecord(raw.preferences) ? raw.preferences : {};
  const notifications = Object.fromEntries(
    NOTIFICATION_PREFERENCE_KEYS.map((k) => [k, bool(p[k], NOTIFICATION_DEFAULTS[k])]),
  ) as Record<NotificationPreferenceKey, boolean>;
  const display =
    typeof p.timezone === 'string'
      ? {
          language: strOrNull(p.language),
          timezone: p.timezone,
          dateFormat: (str(p.dateFormat) || 'DD/MM/YYYY') as UserDateFormat,
          timeFormat: (str(p.timeFormat) || '12h') as UserTimeFormat,
          defaultBusinessId: strOrNull(p.defaultBusinessId),
        }
      : null;
  return { notifications, display };
}

// ── Consent (AUTH-FR-29, -35) ──────────────────────────────────────────

export interface ConsentRecord {
  readonly id: string;
  readonly type: ConsentType;
  readonly granted: boolean;
  readonly version: string;
  readonly at: string;
}

const isConsentType = (v: unknown): v is ConsentType =>
  typeof v === 'string' && (CONSENT_TYPES as readonly string[]).includes(v);

/** `GET /users/me/consents`: `{ consents }`, newest first. Unknown types are dropped. */
export function parseConsentHistory(raw: unknown): ConsentRecord[] {
  const list = isRecord(raw) && Array.isArray(raw.consents) ? raw.consents : [];
  return list
    .flatMap((c) =>
      isRecord(c) && isConsentType(c.consentType)
        ? [
            {
              id: str(c.id),
              type: c.consentType,
              granted: bool(c.granted),
              version: str(c.version, '1.0'),
              at: isoOrNull(c.createdAt) ?? new Date(0).toISOString(),
            },
          ]
        : [],
    )
    .sort((a, b) => b.at.localeCompare(a.at));
}

export type EffectiveConsent = Readonly<Record<ConsentType, boolean>>;

/** Effective consent per known type; a type never recorded is off. */
export function toEffectiveConsent(map: Record<string, boolean>): EffectiveConsent {
  return Object.fromEntries(CONSENT_TYPES.map((t) => [t, map[t] === true])) as Record<
    ConsentType,
    boolean
  >;
}

// ── Privacy notice (compliance PR-5) ───────────────────────────────────

/** `GET /users/me/consents/notice`. */
export interface NoticeStatus {
  readonly currentVersion: string;
  readonly acknowledgedVersion: string | null;
  readonly acknowledgedAt: string | null;
  /** True until the current version is acknowledged. */
  readonly required: boolean;
  readonly optional: { readonly marketing: boolean; readonly analytics: boolean };
}

export function parseNoticeStatus(raw: unknown): NoticeStatus {
  const r = isRecord(raw) ? raw : {};
  const o = isRecord(r.optional) ? r.optional : {};
  return {
    currentVersion: str(r.currentVersion),
    acknowledgedVersion: strOrNull(r.acknowledgedVersion),
    acknowledgedAt: isoOrNull(r.acknowledgedAt),
    // Fail towards asking: anything but an explicit false holds on /consent.
    required: r.required !== false,
    optional: { marketing: bool(o.marketing), analytics: bool(o.analytics) },
  };
}

/** One business where the assistant disclosure was acknowledged. */
export interface AssistantConsent {
  readonly businessId: string;
  readonly businessName: string;
  readonly version: string;
  readonly acknowledgedAt: string;
}

export function parseAssistantConsents(raw: unknown): AssistantConsent[] {
  const list = isRecord(raw) && Array.isArray(raw.consents) ? raw.consents : [];
  return list.filter(isRecord).map((c) => ({
    businessId: str(c.businessId),
    businessName: str(c.businessName),
    version: str(c.version),
    acknowledgedAt: isoOrNull(c.acknowledgedAt) ?? '',
  }));
}

// ── Subscription, plans and usage (BIL-FR-01, -13, -17) ────────────────

export type SubscriptionStatusValue = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * A plan limit, read once so screens never do arithmetic on sentinels
 * (Q39): `unlimited` (`null`, or the DB's `-1`), `not-included` (`0`), or a
 * positive cap.
 */
export type PlanLimit =
  | { readonly kind: 'unlimited' }
  | { readonly kind: 'not-included' }
  | { readonly kind: 'limited'; readonly max: number };

export function toPlanLimit(raw: unknown): PlanLimit {
  if (raw === null || raw === undefined) return { kind: 'unlimited' };
  const n = typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return { kind: 'unlimited' };
  if (n === 0) return { kind: 'not-included' };
  return { kind: 'limited', max: Math.floor(n) };
}

/** The plan limits a business is metered on (D6: there is no location limit). */
export const PLAN_LIMIT_KEYS = ['maxTeamMembers', 'maxOrdersPerMonth'] as const;
export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];

export interface Plan {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  /** The tier the plan grants (plans v2): the API's `tier`, else from the slug. */
  readonly tier: FeatureTier;
  /** Decimal string exactly as the API sent it; formatted, never computed. */
  readonly priceMonthly: string;
  /**
   * The yearly checkout price. Null while yearly checkout is closed (D10):
   * then nothing may start a yearly checkout.
   */
  readonly priceYearly: string | null;
  /**
   * The published yearly price, display only ("₹249/mo billed yearly"),
   * shown even while yearly checkout is closed. Never a checkout amount.
   */
  readonly listPriceYearly: string | null;
  /** No self-serve price (Enterprise): the card says "Contact us". */
  readonly contactSales: boolean;
  /**
   * The published "from" price of a contact-sales Enterprise plan (RX-52:
   * "from ₹2,499 per outlet a month + GST, yearly 10×, custom from 5
   * outlets"), from `@ocopus/domain` `ENTERPRISE_ANCHOR`. Display only,
   * never a checkout amount. Null (or absent) on every other plan.
   */
  readonly fromPrice?: EnterpriseAnchor | null;
  readonly currency: string;
  readonly limits: Readonly<Record<PlanLimitKey, PlanLimit>>;
  /** Assistant messages a month (BE-AI-05); `not-included` when the plan has none. */
  readonly assistantMessages: PlanLimit;
  /** The assistant allowance for a whole trial on this plan. */
  readonly aiTrialMessages: PlanLimit;
  /** The plan's `features` map; values are `true`/`false` or a tier word (`basic`). */
  readonly features: Readonly<Record<string, boolean | string>>;
  /**
   * Whether checkout can be started (a payment product exists). Null when
   * unknown. False for every plans v2 paid plan until the new payment
   * provider: the card says upgrades open soon.
   */
  readonly purchasable: boolean | null;
  readonly sortOrder: number;
}

/** A plan limit the API may leave out entirely: missing = not included. */
const optionalLimit = (raw: unknown): PlanLimit =>
  raw === undefined ? { kind: 'not-included' } : toPlanLimit(raw);

function decimalOrNull(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const d = decimal(v);
  return /^0+(?:\.0+)?$/.test(d) ? null : d;
}

function decimal(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) return v.trim();
  return '0';
}

function featureMap(v: unknown): Record<string, boolean | string> {
  if (!isRecord(v)) return {};
  return Object.fromEntries(
    Object.entries(v).filter(
      (e): e is [string, boolean | string] => typeof e[1] === 'boolean' || typeof e[1] === 'string',
    ),
  );
}

export function parsePlan(p: Record<string, unknown>): Plan {
  const slug = str(p.slug);
  const tier =
    typeof p.tier === 'string' && (FEATURE_TIERS as readonly string[]).includes(p.tier)
      ? (p.tier as FeatureTier)
      : planSlugToTier(slug);
  const contactSales = p.contactSales === true;
  return {
    id: str(p.id),
    slug,
    name: str(p.displayName) || str(p.name) || slug,
    description: strOrNull(p.description),
    tier,
    priceMonthly: decimal(p.priceMonthly),
    priceYearly: decimalOrNull(p.priceYearly),
    listPriceYearly: decimalOrNull(p.listPriceYearly),
    contactSales,
    fromPrice: contactSales && tier === 'ENTERPRISE' ? enterpriseAnchor() : null,
    currency: str(p.currency, 'INR').toUpperCase(),
    limits: {
      maxTeamMembers: toPlanLimit(p.maxTeamMembers),
      maxOrdersPerMonth: toPlanLimit(p.maxOrdersPerMonth),
    },
    assistantMessages: optionalLimit(p.aiMessagesPerPeriod),
    aiTrialMessages: optionalLimit(p.aiTrialMessages),
    features: featureMap(p.features),
    purchasable:
      typeof p.purchasable === 'boolean'
        ? p.purchasable
        : 'dodoProductId' in p
          ? !!p.dodoProductId
          : null,
    sortOrder: typeof p.sortOrder === 'number' ? p.sortOrder : 0,
  };
}

/** `GET /subscription/plans`: `{ plans }`, in `sortOrder`. */
export function parsePlans(raw: unknown): Plan[] {
  const list = isRecord(raw) && Array.isArray(raw.plans) ? raw.plans : [];
  return list
    .filter(isRecord)
    .filter((p) => typeof p.slug === 'string' && p.slug)
    .map(parsePlan)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

/**
 * Metered limits, per business (platform-admin brief §3.8): the team in this
 * business and its orders this IST calendar month. Names match the API's
 * `BusinessUsageItemDto.metric`.
 */
export const USAGE_METRICS = ['teamMembers', 'ordersPerMonth'] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

/** Which plan limit governs each usage metric. */
export const USAGE_METRIC_LIMIT: Readonly<Record<UsageMetric, PlanLimitKey>> = {
  teamMembers: 'maxTeamMembers',
  ordersPerMonth: 'maxOrdersPerMonth',
};

export interface UsageMeter {
  readonly used: number;
  readonly limit: PlanLimit;
}

/** One business's usage against its plan (`GET /business/:id/billing/usage`). */
export interface BusinessUsageView {
  readonly meters: Readonly<Record<UsageMetric, UsageMeter>>;
  /** The calendar month orders are counted in (not the billing period). */
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
}

const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

/**
 * `{ periodStart, periodEnd, usage: [{ metric, used, limit }] }`. A metric
 * the API leaves out reads as 0 used against an unlimited plan, so a screen
 * never draws a bar it can't back.
 */
export function parseBusinessUsage(raw: unknown): BusinessUsageView {
  const r = isRecord(raw) ? raw : {};
  const items = Array.isArray(r.usage) ? r.usage.filter(isRecord) : [];
  const meter = (metric: UsageMetric): UsageMeter => {
    const item = items.find((i) => i.metric === metric);
    return item
      ? { used: count(item.used), limit: toPlanLimit(item.limit) }
      : { used: 0, limit: { kind: 'unlimited' } };
  };
  return {
    meters: { teamMembers: meter('teamMembers'), ordersPerMonth: meter('ordersPerMonth') },
    periodStart: isoOrNull(r.periodStart),
    periodEnd: isoOrNull(r.periodEnd),
  };
}

/** The trial new owners get on their first business (MKT-BE-2). */
export interface PlanTrial {
  readonly days: number;
  /** One of the catalogue's plan slugs. */
  readonly planSlug: string;
}

/**
 * `GET /subscription/plans` with its GST flags: show "+ 18% GST" only when
 * `pricesTaxExclusive` (platform-admin brief §3.7).
 */
export interface PlanCatalog {
  readonly plans: readonly Plan[];
  readonly pricesTaxExclusive: boolean;
  readonly gstRatePercent: number;
  /** null when trials are off, or the API didn't send a usable trial line. */
  readonly trial: PlanTrial | null;
}

function parsePlanTrial(raw: unknown): PlanTrial | null {
  if (!isRecord(raw)) return null;
  const { days, planSlug } = raw;
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1) return null;
  if (typeof planSlug !== 'string' || planSlug === '') return null;
  return { days, planSlug };
}

export function parsePlanCatalog(raw: unknown): PlanCatalog {
  const r = isRecord(raw) ? raw : {};
  return {
    plans: parsePlans(raw),
    pricesTaxExclusive: r.pricesTaxExclusive === true,
    gstRatePercent:
      typeof r.gstRatePercent === 'number' && Number.isFinite(r.gstRatePercent)
        ? r.gstRatePercent
        : 18,
    trial: parsePlanTrial(r.trial),
  };
}

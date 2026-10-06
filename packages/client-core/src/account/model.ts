import type { Schema } from '@ocopus/contract';
import {
  CONSENT_TYPES,
  SUBSCRIPTION_STATUSES,
  type ConsentType,
  type UserDateFormat,
  type UserTimeFormat,
} from '@ocopus/domain';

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
  readonly language: string;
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
};

/** `GET`/`PATCH /users/me/preferences`: `{ preferences }`. */
export function parsePreferences(raw: unknown): UserPreferences {
  const p = isRecord(raw) && isRecord(raw.preferences) ? raw.preferences : {};
  const notifications = Object.fromEntries(
    NOTIFICATION_PREFERENCE_KEYS.map((k) => [k, bool(p[k], NOTIFICATION_DEFAULTS[k])]),
  ) as Record<NotificationPreferenceKey, boolean>;
  const display =
    typeof p.language === 'string' && typeof p.timezone === 'string'
      ? {
          language: p.language,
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

export const PLAN_LIMIT_KEYS = ['maxLocations', 'maxTeamMembers', 'maxOrdersPerMonth'] as const;
export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];

export interface Plan {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  /** Decimal string exactly as the API sent it; formatted, never computed. */
  readonly priceMonthly: string;
  readonly currency: string;
  readonly limits: Readonly<Record<PlanLimitKey, PlanLimit>>;
  /** The plan's `features` map; values are `true`/`false` or a tier word (`basic`). */
  readonly features: Readonly<Record<string, boolean | string>>;
  /** Whether checkout can be started (a Dodo product exists). Null when unknown. */
  readonly purchasable: boolean | null;
  readonly sortOrder: number;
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
  return {
    id: str(p.id),
    slug: str(p.slug),
    name: str(p.displayName) || str(p.name) || str(p.slug),
    description: strOrNull(p.description),
    priceMonthly: decimal(p.priceMonthly),
    currency: str(p.currency, 'INR').toUpperCase(),
    limits: {
      maxLocations: toPlanLimit(p.maxLocations),
      maxTeamMembers: toPlanLimit(p.maxTeamMembers),
      maxOrdersPerMonth: toPlanLimit(p.maxOrdersPerMonth),
    },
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

export interface Subscription {
  readonly id: string;
  /** Unknown statuses are kept as sent and labelled generically. */
  readonly status: SubscriptionStatusValue | (string & {});
  readonly plan: Plan;
  readonly currentPeriodStart: string | null;
  readonly currentPeriodEnd: string | null;
  readonly cancelAtPeriodEnd: boolean;
  /** A Dodo customer exists, so the provider portal can open (BIL-FR-11, -14). */
  readonly hasBillingAccount: boolean;
}

/** `GET /subscription/me`: `{ subscription }`. */
export function parseSubscription(raw: unknown): Subscription {
  const s = isRecord(raw) && isRecord(raw.subscription) ? raw.subscription : {};
  return {
    id: str(s.id),
    status: str(s.status, 'active'),
    plan: parsePlan(isRecord(s.plan) ? s.plan : { slug: 'free', name: 'Free' }),
    currentPeriodStart: isoOrNull(s.currentPeriodStart),
    currentPeriodEnd: isoOrNull(s.currentPeriodEnd),
    cancelAtPeriodEnd: bool(s.cancelAtPeriodEnd),
    hasBillingAccount: bool(s.hasBillingAccount),
  };
}

/**
 * Metered limits. `teamMembers` is the largest team in any one business:
 * the plan's team limit is per business, so that is what is compared.
 */
export const USAGE_METRICS = ['locations', 'teamMembers', 'ordersThisMonth'] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

/** Which plan limit governs each usage metric. */
export const USAGE_METRIC_LIMIT: Readonly<Record<UsageMetric, PlanLimitKey>> = {
  locations: 'maxLocations',
  teamMembers: 'maxTeamMembers',
  ordersThisMonth: 'maxOrdersPerMonth',
};

export interface UsageMeter {
  readonly used: number;
  readonly limit: PlanLimit;
}

export interface AccountUsage {
  readonly meters: Readonly<Record<UsageMetric, UsageMeter>>;
  /** Members across every business the user owns (context, not a limit). */
  readonly teamMembersTotal: number;
  /** The calendar month orders are counted in (not the billing period). */
  readonly periodStart: string | null;
  readonly periodEnd: string | null;
}

const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;

/** `GET /subscription/usage`: `{ usage }`. */
export function parseAccountUsage(raw: unknown): AccountUsage {
  const u: Record<string, unknown> = isRecord(raw) && isRecord(raw.usage) ? raw.usage : {};
  const largest = 'largestTeamSize' in u ? u.largestTeamSize : u.teamMembersCount;
  return {
    teamMembersTotal: count(u.teamMembersCount),
    meters: {
      locations: { used: count(u.locationsCount), limit: toPlanLimit(u.locationLimit) },
      teamMembers: { used: count(largest), limit: toPlanLimit(u.teamMemberLimit) },
      ordersThisMonth: { used: count(u.ordersThisMonth), limit: toPlanLimit(u.orderLimit) },
    },
    periodStart: isoOrNull(u.periodStart),
    periodEnd: isoOrNull(u.periodEnd),
  };
}

/** `POST /subscription/change-plan`: changed in place, or a checkout to follow. */
export type ChangePlanResult =
  | { readonly kind: 'changed'; readonly message: string }
  | { readonly kind: 'checkout'; readonly checkoutUrl: string; readonly message: string };

export function parseChangePlan(raw: unknown): ChangePlanResult {
  const r = isRecord(raw) ? raw : {};
  const url = strOrNull(r.checkoutUrl);
  return url
    ? { kind: 'checkout', checkoutUrl: url, message: str(r.message) }
    : { kind: 'changed', message: str(r.message, 'Plan change requested') };
}

export function parseUrl(raw: unknown, key: 'url' | 'checkoutUrl'): string | null {
  return isRecord(raw) ? strOrNull(raw[key]) : null;
}

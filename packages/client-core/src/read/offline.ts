import { productFlagsFrom, type ProductFlagValues, type StaffLanguage } from '@ocopus/domain/browser';
import type { UiCapabilityId, UiCapabilitySet, CapabilityReason } from '@ocopus/domain/browser';
import type { BusinessContext, BusinessPlanSummary } from '../business/context';
import { assertPersistable } from '../query/classes';
import type { ReadCache } from './cache';

/**
 * Cold offline read (READ-08, read-layer-brief §6.3) for the app builds: what
 * a device keeps so the POS and KDS can open read-only with no network.
 *
 * - The **session projection** (user scope): who signed in on this device,
 *   their businesses and roles, and `offlineReadUntil`, bounded by the
 *   server's session expiry and the 72 h offline window (D-R13). No token,
 *   no email; encrypted like the rest of the read cache (§9.3).
 * - The **shell snapshot** (business scope, class A): the business context
 *   and the evaluated capability set, projected (no billing dates, plan
 *   source or anything personal).
 *
 * The gate ({@link canReadOffline}) only lets a device **show** what it
 * saved. It grants nothing: every write is refused while offline, and the
 * server stays the authority. The offline *grant* (writes, money) is OFF-02.
 */

const H = 3_600_000;

/** The offline read window (D-R13 = the Tauri offline window, D4). */
export const OFFLINE_READ_WINDOW_MS = 72 * H;

/** The user-scope key of the session projection. */
export const OFFLINE_SESSION_KEY = 'session';

/** Query-key shaped ids of the shell snapshot (class A in `READ_CLASSES`). */
export const shellKeys = {
  context: (businessId: string) => ['biz', businessId, 'shell', 'context'] as const,
  capabilities: (businessId: string) => ['biz', businessId, 'shell', 'capabilities'] as const,
};

export interface OfflineBusiness {
  readonly id: string;
  readonly slug: string;
  readonly type: string;
  readonly name: string;
  readonly role: string;
}

/** What a device remembers about the person signed in (§6.3). */
export interface OfflineSession {
  readonly v: 1;
  readonly userId: string;
  readonly displayName: string;
  readonly businesses: readonly OfflineBusiness[];
  /** Epoch ms (server clock): no offline read after this. */
  readonly offlineReadUntil: number;
  /** Server − device clock when it was written (§5.4). */
  readonly skewMs: number;
}

export interface OfflineSessionInput {
  readonly userId: string;
  readonly displayName: string;
  readonly businesses: readonly OfflineBusiness[];
  /** The server's session expiry (`session.expiresAt`), when known. */
  readonly sessionExpiresAt: string | number | null | undefined;
  /** Server-adjusted now (`ReadCache.now()`). */
  readonly now: number;
  readonly skewMs: number;
  readonly windowMs?: number;
}

/** The session projection: `offlineReadUntil = min(session expiry, now + window)`. */
export function buildOfflineSession(input: OfflineSessionInput): OfflineSession {
  const window = input.now + (input.windowMs ?? OFFLINE_READ_WINDOW_MS);
  const exp =
    typeof input.sessionExpiresAt === 'number'
      ? input.sessionExpiresAt
      : typeof input.sessionExpiresAt === 'string'
        ? Date.parse(input.sessionExpiresAt)
        : Number.NaN;
  return {
    v: 1,
    userId: input.userId,
    displayName: input.displayName,
    businesses: input.businesses.map(({ id, slug, type, name, role }) => ({
      id,
      slug,
      type,
      name,
      role,
    })),
    offlineReadUntil: Number.isFinite(exp) ? Math.min(exp, window) : window,
    skewMs: Number.isFinite(input.skewMs) ? input.skewMs : 0,
  };
}

export type OfflineGate =
  | { readonly ok: true; readonly business: OfflineBusiness | null }
  | {
      readonly ok: false;
      readonly reason: 'none' | 'other-user' | 'expired' | 'not-member' | 'bad-shape';
    };

/**
 * May this device show saved data with no network (§6.3)? Only when the
 * projection belongs to the device's last signed-in user, its window is open
 * on the server clock, and (for a business) the business is in its list.
 */
export function canReadOffline(
  session: OfflineSession | null | undefined,
  input: { lastUser: string | null; now: number; slug?: string; businessId?: string },
): OfflineGate {
  if (!session) return { ok: false, reason: 'none' };
  if (session.v !== 1 || typeof session.offlineReadUntil !== 'number' || !Array.isArray(session.businesses)) {
    return { ok: false, reason: 'bad-shape' };
  }
  if (!input.lastUser || session.userId !== input.lastUser) return { ok: false, reason: 'other-user' };
  const now = input.now + (session.skewMs || 0);
  if (!(session.offlineReadUntil > now)) return { ok: false, reason: 'expired' };
  if (input.slug === undefined && input.businessId === undefined) return { ok: true, business: null };
  const business = session.businesses.find((b) =>
    input.businessId !== undefined ? b.id === input.businessId : b.slug === input.slug,
  );
  return business ? { ok: true, business } : { ok: false, reason: 'not-member' };
}

/** Write the session projection (online boots only; never while bound offline). */
export async function persistOfflineSession(cache: ReadCache, session: OfflineSession): Promise<boolean> {
  const life = session.offlineReadUntil - cache.now();
  return cache.writeUser(OFFLINE_SESSION_KEY, session, life);
}

export async function readOfflineSession(cache: ReadCache): Promise<OfflineSession | null> {
  const hit = await cache.readUser<OfflineSession>(OFFLINE_SESSION_KEY);
  return hit?.value ?? null;
}

// ── Shell snapshot (business scope) ────────────────────────────────────────

/** The context fields a device keeps (allow-list, brief §3 "business context"). */
export interface PersistedContext {
  readonly business: {
    readonly id: string;
    readonly slug: string;
    readonly name: string;
    readonly type: string;
    readonly status: string;
    readonly logo: string | null;
    readonly franchiseId: string | null;
    readonly timezone: string;
    readonly currency: string;
    readonly enabledFeatures: readonly string[];
    readonly featureGraceExpiresAt: string | null;
    readonly gst: boolean;
    readonly fyStartMonth: number;
    readonly palette: string | null;
    /** Default staff language (i18n PR 5); absent in older snapshots. */
    readonly staffLanguage?: StaffLanguage | null;
    /** QA P1-8: the till's starting order type; absent in older snapshots. */
    readonly defaultOrderType?: 'dine_in' | 'takeaway';
  };
  readonly role: string;
  readonly tier: string;
  readonly graceActive: boolean;
  readonly subscription: {
    readonly status: string;
    readonly planSlug: string | null;
    readonly planName: string | null;
    readonly planFeatures: Readonly<Record<string, boolean>>;
  };
  readonly plan: {
    readonly tier: string;
    readonly entitled: string;
    readonly planSlug: string;
    readonly planName: string;
    readonly status: string;
  };
  /** Product flags (PostHog plan §1.6); absent in older snapshots (defaults). */
  readonly flags?: ProductFlagValues;
}

/** The business context as a device may store it. */
export function toPersistedContext(context: BusinessContext): PersistedContext {
  const b = context.business;
  return {
    business: {
      id: b.id,
      slug: b.slug,
      name: b.name,
      type: b.type,
      status: b.status,
      logo: b.logo ?? null,
      franchiseId: b.franchiseId ?? null,
      timezone: b.timezone,
      currency: b.currency,
      enabledFeatures: [...b.enabledFeatures],
      featureGraceExpiresAt: b.featureGraceExpiresAt ?? null,
      gst: b.gst,
      fyStartMonth: b.fyStartMonth,
      palette: b.palette ?? null,
      staffLanguage: b.staffLanguage,
      ...(b.defaultOrderType && { defaultOrderType: b.defaultOrderType }),
    },
    role: context.role,
    tier: context.tier,
    graceActive: context.graceActive,
    subscription: {
      status: context.subscription.status,
      planSlug: context.subscription.planSlug,
      planName: context.subscription.planName,
      planFeatures: { ...context.subscription.planFeatures },
    },
    plan: {
      tier: context.billing.tier,
      entitled: context.billing.entitled,
      planSlug: context.billing.planSlug,
      planName: context.billing.planName,
      status: context.billing.status,
    },
    // Catalog keys only, so an offline start keeps the rollout it had.
    flags: productFlagsFrom(context.flags),
  };
}

/** Back to the shell's view; billing dates and the plan source are unknown offline. */
export function fromPersistedContext(p: PersistedContext): BusinessContext {
  const billing = {
    tier: p.plan.tier,
    entitled: p.plan.entitled,
    planSlug: p.plan.planSlug,
    planName: p.plan.planName,
    status: p.plan.status,
    source: 'none',
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialEndsAt: null,
    compUntil: null,
    pastDueEndsAt: null,
    pendingPlanName: null,
    pendingPlanEffectiveAt: null,
    graceExpiresAt: null,
  } as unknown as BusinessPlanSummary;
  return {
    business: {
      ...p.business,
      palette: (p.business.palette ?? undefined) as never,
      staffLanguage: p.business.staffLanguage ?? null,
    },
    role: p.role,
    tier: p.tier as BusinessContext['tier'],
    graceActive: p.graceActive,
    subscription: {
      status: p.subscription.status,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      planSlug: p.subscription.planSlug,
      planName: p.subscription.planName,
      planFeatures: p.subscription.planFeatures,
    },
    billing,
    flags: productFlagsFrom(p.flags),
  };
}

/** The capability set as a device may store it (answers only, never rules). */
export function toPersistedCapabilities(set: UiCapabilitySet): UiCapabilitySet {
  return {
    version: set.version,
    role: set.role,
    tier: set.tier,
    grace: set.grace,
    allowed: [...set.allowed] as UiCapabilityId[],
    denied: { ...set.denied } as Partial<Record<UiCapabilityId, CapabilityReason>>,
  };
}

const keyOf = (k: readonly unknown[]) => JSON.stringify(k);

/**
 * Save the shell for a cold offline start: after the tenant layout's
 * reconcile (the write waits on the business gate), online boots only.
 */
export async function persistShell(
  cache: ReadCache,
  businessId: string,
  shell: { context: BusinessContext; capabilities: UiCapabilitySet },
): Promise<boolean> {
  const ctxKey = shellKeys.context(businessId);
  const capKey = shellKeys.capabilities(businessId);
  const ctxPolicy = assertPersistable(ctxKey);
  const capPolicy = assertPersistable(capKey);
  const [a, b] = await Promise.all([
    cache.write(businessId, keyOf(ctxKey), toPersistedContext(shell.context), ctxPolicy.maxAgeMs ?? 0),
    cache.write(businessId, keyOf(capKey), toPersistedCapabilities(shell.capabilities), capPolicy.maxAgeMs ?? 0),
  ]);
  return a && b;
}

export interface SavedShell {
  readonly context: BusinessContext;
  readonly capabilities: UiCapabilitySet;
  /** When the context was saved (server clock). */
  readonly savedAt: number;
}

/** The saved shell for a business, or null (missing, stale, gate shut). */
export async function readShell(cache: ReadCache, businessId: string): Promise<SavedShell | null> {
  const [ctx, cap] = await Promise.all([
    cache.read<PersistedContext>(businessId, keyOf(shellKeys.context(businessId))),
    cache.read<UiCapabilitySet>(businessId, keyOf(shellKeys.capabilities(businessId))),
  ]);
  if (!ctx || !cap || ctx.value.business?.id !== businessId) return null;
  return {
    context: fromPersistedContext(ctx.value),
    capabilities: cap.value,
    savedAt: ctx.writtenAt,
  };
}

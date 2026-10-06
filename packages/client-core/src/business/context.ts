import { ApiError, unwrap } from '@ocopus/contract';
import { LAUNCH_CONFIG, planSlugToTier, type FeatureTier } from '@ocopus/domain';
import type { PolicyClient } from '../http/clients';
import { paletteOf, type BusinessPalette } from './palette';

/**
 * The business context (PRD 00 §3): `GET /business/slug/:slug/context`, loaded
 * once per slug change, and the business list for the switcher
 * (`GET /business`).
 *
 * The API does not document these response bodies yet (no response DTOs, so
 * the contract types them as `unknown`). The view types below describe the
 * fields the shell reads, and `parseBusinessContext` checks them at runtime;
 * they go away once the API ships response DTOs (backend follow-up).
 */

export interface BusinessSummary {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly type: string;
  readonly status: string;
  readonly logo?: string | null;
  readonly franchiseId?: string | null;
  /**
   * The caller's role in this business (`GET /business` items carry `role`
   * and `franchiseAccess` once BE-34 ships); undefined until then.
   */
  readonly role?: string;
  readonly franchiseAccess?: boolean;
  /** The owner's palette choice (`settings.palette`, PR #45); default when absent. */
  readonly palette?: BusinessPalette;
}

export interface BusinessView extends BusinessSummary {
  readonly timezone: string;
  readonly currency: string;
  readonly enabledFeatures: readonly string[];
  readonly featureGraceExpiresAt: string | null;
}

export interface SubscriptionView {
  readonly status: string;
  readonly cancelAtPeriodEnd: boolean;
  readonly currentPeriodEnd: string | null;
  readonly planSlug: string | null;
  readonly planName: string | null;
  readonly planFeatures: Readonly<Record<string, unknown>> | null;
}

export interface BusinessContext {
  readonly business: BusinessView;
  readonly role: string;
  /** The business owner's subscription (not the caller's); null = none (FREE). */
  readonly subscription: SubscriptionView | null;
  readonly tier: FeatureTier;
  /** Feature grace is read-only while `featureGraceExpiresAt` is in the future. */
  readonly graceActive: boolean;
}

/** §3.2 outcomes other than OK, each with its own screen. */
export type ContextFailure = 'suspended' | 'deleted' | 'no-access' | 'retryable';

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function parseBusiness(raw: unknown): BusinessView {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.slug !== 'string') {
    throw new TypeError('Business context: missing business');
  }
  return {
    id: raw.id,
    slug: raw.slug,
    name: str(raw.name, raw.slug),
    type: str(raw.type, 'restaurant'),
    status: str(raw.status, 'active'),
    logo: strOrNull(raw.logo),
    franchiseId: strOrNull(raw.franchiseId),
    timezone: str(raw.timezone, LAUNCH_CONFIG.defaultTimezone),
    currency: str(raw.currency, LAUNCH_CONFIG.defaultCurrency),
    enabledFeatures: Array.isArray(raw.enabledFeatures)
      ? raw.enabledFeatures.filter((f): f is string => typeof f === 'string')
      : [],
    featureGraceExpiresAt: strOrNull(raw.featureGraceExpiresAt),
    palette: paletteOf(raw),
  };
}

function parseSubscription(raw: unknown): SubscriptionView | null {
  if (!isRecord(raw)) return null;
  const plan = isRecord(raw.plan) ? raw.plan : null;
  return {
    status: str(raw.status, 'active'),
    cancelAtPeriodEnd: raw.cancelAtPeriodEnd === true,
    currentPeriodEnd: strOrNull(raw.currentPeriodEnd),
    planSlug: plan ? strOrNull(plan.slug) : null,
    planName: plan ? strOrNull(plan.name) : null,
    planFeatures: plan && isRecord(plan.features) ? plan.features : null,
  };
}

export function parseBusinessContext(raw: unknown, now: Date = new Date()): BusinessContext {
  if (!isRecord(raw)) throw new TypeError('Business context: not an object');
  const business = parseBusiness(raw.business);
  const subscription = parseSubscription(raw.subscription);
  const grace = business.featureGraceExpiresAt ? Date.parse(business.featureGraceExpiresAt) : NaN;
  return {
    business,
    role: str(raw.userRole ?? raw.role),
    subscription,
    tier: planSlugToTier(subscription?.planSlug),
    graceActive: Number.isFinite(grace) && grace > now.getTime(),
  };
}

export function parseBusinessList(raw: unknown): BusinessSummary[] {
  const list = isRecord(raw) && Array.isArray(raw.businesses) ? raw.businesses : [];
  return list.flatMap((b) => {
    try {
      const { id, name, slug, type, status, logo, franchiseId, palette } = parseBusiness(b);
      const extra = isRecord(b)
        ? {
            ...(typeof b.role === 'string' ? { role: b.role } : {}),
            ...(typeof b.franchiseAccess === 'boolean'
              ? { franchiseAccess: b.franchiseAccess }
              : {}),
          }
        : {};
      return status === 'deleted'
        ? []
        : [{ id, name, slug, type, status, logo, franchiseId, palette, ...extra }];
    } catch {
      return [];
    }
  });
}

/** Map a failed context load to its §3.2 screen. Never `/login` for a non-401. */
export function contextFailure(error: unknown): ContextFailure {
  if (!(error instanceof ApiError)) return 'retryable';
  if (error.code === 'BUSINESS_SUSPENDED') return 'suspended';
  if (error.code === 'BUSINESS_DELETED') return 'deleted';
  if (error.status === 403 || error.status === 404 || error.code === 'BUSINESS_NOT_FOUND') {
    return 'no-access';
  }
  return 'retryable';
}

export async function fetchBusinessContext(
  client: PolicyClient,
  slug: string,
): Promise<BusinessContext> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/slug/{slug}/context', { params: { path: { slug } } }),
  );
  return parseBusinessContext(raw);
}

export async function fetchBusinesses(client: PolicyClient): Promise<BusinessSummary[]> {
  return parseBusinessList(await unwrap(client.api.GET('/api/v1/business')));
}

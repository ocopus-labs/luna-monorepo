import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import {
  LAUNCH_CONFIG,
  planSlugToTier,
  resolveBusinessPalette,
  type BusinessPalette,
  type FeatureTier,
} from '@ocopus/domain';
import type { PolicyClient } from '../http/clients';

/**
 * The business context (PRD 00 §3): `GET /business/slug/:slug/context`, loaded
 * once per slug change, and the business list for the switcher
 * (`GET /business`).
 *
 * Both bodies are typed by the contract (`BusinessContextResponseDto`,
 * `BusinessListResponseDto`); the views below are the slice the shell reads,
 * with defaults applied (palette, timezone, currency).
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
   * The caller's role in this business (from `GET /business`; absent on the
   * context's own business, where `BusinessContext.role` has it).
   */
  readonly role?: string;
  readonly franchiseAccess?: boolean;
  /** The owner's palette choice (`settings.palette`); `ledger` when unset. */
  readonly palette?: BusinessPalette;
  /** Extras are read-only until this instant after a downgrade (grace). */
  readonly featureGraceExpiresAt?: string | null;
  /** The owner of record (from `GET /business`). */
  readonly ownerId?: string;
}

export interface BusinessView extends BusinessSummary {
  readonly timezone: string;
  readonly currency: string;
  readonly enabledFeatures: readonly string[];
  readonly featureGraceExpiresAt: string | null;
  /**
   * GST-registered: tax is on and the regime is `gst_india`. The GST page and
   * its nav entry exist only then (finance-brief §2.1, §5.4).
   */
  readonly gst: boolean;
  /**
   * Month (1–12) the business's financial year starts in, from tax settings;
   * January when unset, as the API numbers invoices.
   */
  readonly fyStartMonth: number;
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

type BusinessDto = Schema<'BusinessDto'>;
type BusinessListItemDto = Schema<'BusinessListItemDto'>;
export type BusinessContextResponse = Schema<'BusinessContextResponseDto'>;
export type BusinessListResponse = Schema<'BusinessListResponseDto'>;

function isGstBusiness(settings: { tax?: { enabled?: boolean; regime?: string } } | undefined) {
  return settings?.tax?.enabled === true && settings.tax.regime === 'gst_india';
}

function fyStartOf(settings: { tax?: { financialYearStart?: number } } | undefined): number {
  const m = Number(settings?.tax?.financialYearStart);
  return Number.isInteger(m) && m >= 1 && m <= 12 ? m : 1;
}

function toView(b: BusinessDto | BusinessListItemDto): BusinessView {
  return {
    id: b.id,
    slug: b.slug,
    name: b.name || b.slug,
    type: b.type,
    status: b.status,
    logo: b.logo ?? null,
    franchiseId: b.franchiseId ?? null,
    timezone: b.timezone || LAUNCH_CONFIG.defaultTimezone,
    currency: b.currency || LAUNCH_CONFIG.defaultCurrency,
    enabledFeatures: b.enabledFeatures,
    featureGraceExpiresAt: b.featureGraceExpiresAt ?? null,
    gst: isGstBusiness(b.settings),
    fyStartMonth: fyStartOf(b.settings),
    palette: resolveBusinessPalette(b.settings?.palette),
  };
}

function toSubscription(raw: BusinessContextResponse['subscription']): SubscriptionView | null {
  if (!raw) return null;
  return {
    status: raw.status,
    cancelAtPeriodEnd: raw.cancelAtPeriodEnd,
    currentPeriodEnd: raw.currentPeriodEnd ?? null,
    planSlug: raw.plan?.slug ?? null,
    planName: raw.plan?.name ?? null,
    planFeatures: raw.plan?.features ?? null,
  };
}

/** The shell's view of `GET /business/slug/:slug/context` (`BusinessContextResponseDto`). */
export function parseBusinessContext(
  raw: BusinessContextResponse,
  now: Date = new Date(),
): BusinessContext {
  const business = toView(raw.business);
  const subscription = toSubscription(raw.subscription);
  const grace = business.featureGraceExpiresAt ? Date.parse(business.featureGraceExpiresAt) : NaN;
  return {
    business,
    role: raw.userRole,
    subscription,
    tier: planSlugToTier(subscription?.planSlug),
    graceActive: Number.isFinite(grace) && grace > now.getTime(),
  };
}

/** The switcher's list (`BusinessListResponseDto`), without deleted businesses. */
export function parseBusinessList(raw: BusinessListResponse): BusinessSummary[] {
  return raw.businesses
    .filter((b) => b.status !== 'deleted')
    .map((b) => {
      const { id, name, slug, type, status, logo, franchiseId, palette } = toView(b);
      return {
        id,
        name,
        slug,
        type,
        status,
        logo,
        franchiseId,
        palette,
        role: b.role,
        franchiseAccess: b.franchiseAccess,
        featureGraceExpiresAt: b.featureGraceExpiresAt ?? null,
        ownerId: b.ownerId,
      };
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

import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import {
  staffLanguageOf,
  type StaffLanguage,
  defaultOrderTypeFor,
  staffReturnLimitOf,
  clockInBeforeSaleOf,
  type PosDefaultOrderType,
  LAUNCH_CONFIG,
  FEATURE_TIERS,
  businessKindOf,
  financialYearStartFor,
  planFeaturesForTier,
  planSlugToTier,
  resolveBusinessPalette,
  storefrontMapPoint,
  productFlagsFrom,
  type BusinessKind,
  type BusinessPalette,
  type ProductFlagValues,
  type FeatureTier,
  type UiCapabilitySet,
} from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import { parseUiCapabilities } from './capabilities';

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
   * RX-08: `store` or `warehouse` (no POS, guest pages, QR or tables). An
   * older payload without it is a store.
   */
  readonly businessKind?: BusinessKind;
  /**
   * The caller's role in this business (from `GET /business`; absent on the
   * context's own business, where `BusinessContext.role` has it).
   */
  readonly role?: string;
  readonly franchiseAccess?: boolean;
  /** The owner's palette choice (`settings.palette`); `luna` when unset. */
  readonly palette?: BusinessPalette;
  /** Extras are read-only until this instant after a downgrade (grace). */
  readonly featureGraceExpiresAt?: string | null;
  /** The owner of record (from `GET /business`). */
  readonly ownerId?: string;
  /** UI-4h: the outlet's city from its address (`GET /business`), for the account list. */
  readonly city?: string | null;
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
   * when unset, the API's default: April for a clearly Indian business
   * (`@ocopus/domain` `financialYearStartFor`), January elsewhere.
   */
  readonly fyStartMonth: number;
  /**
   * Default staff language (`settings.language`, i18n PR 5): the app language
   * for a member who never chose one. Null = English.
   */
  readonly staffLanguage: StaffLanguage | null;
  /**
   * QA P1-8: the order type a new sale on the till starts as: the owner's
   * choice (`settings.defaultOrderType`), else by type (cafe and food truck:
   * takeaway). Optional: older stored contexts lack it.
   */
  readonly defaultOrderType?: PosDefaultOrderType;
  /**
   * RX-19: the most a STAFF member may give back on one bill (earlier returns on it included)
   * (`settings.staffReturnLimit`, major units); 0 = STAFF make no returns.
   * The API enforces it; the till only offers Return by it. Optional: older
   * stored contexts lack it (read as 0).
   */
  readonly staffReturnLimit?: number;
  /** CQ-22 (V-26): ask to clock in before the first sale. Optional: older stored contexts lack it (off). */
  readonly clockInBeforeSale?: boolean;
  /**
   * CX6: the outlet's map pin (`address.coordinates`), which distance bands
   * are measured from and the delivery maps centre on. Null = not set.
   * Optional: older stored contexts lack it.
   */
  readonly outlet?: { readonly lat: number; readonly lng: number } | null;
}

/** This business's plan as the shell needs it (pa24 banners, gates). */
export type BusinessPlanSummary = Schema<'BusinessPlanSummaryDto'>;

export interface SubscriptionView {
  readonly status: string;
  readonly cancelAtPeriodEnd: boolean;
  readonly currentPeriodEnd: string | null;
  readonly planSlug: string | null;
  readonly planName: string | null;
  /**
   * Display flags derived from the server-resolved tier (D7: the registry's
   * `minimumTier` is the source of truth, not the plan's JSON).
   */
  readonly planFeatures: Readonly<Record<string, boolean>>;
}

export interface BusinessContext {
  readonly business: BusinessView;
  readonly role: string;
  /** This business's plan (per business, platform-admin brief §3). */
  readonly subscription: SubscriptionView;
  /** The full plan summary: entitlement, trial/comp/past-due dates, grace. */
  readonly billing: BusinessPlanSummary;
  /** The tier the server resolved (what the feature guard enforces). */
  readonly tier: FeatureTier;
  /** Feature grace is read-only while `featureGraceExpiresAt` is in the future. */
  readonly graceActive: boolean;
  /**
   * Product flags (PostHog plan §1.6), evaluated on the API: every catalog
   * key, defaults where the API sent none. Rollout switches only, never a
   * permission (gate on capabilities). Optional: older stored contexts and
   * hand-built fixtures lack it; read through `$lib/flags` `flag()`.
   */
  readonly flags?: ProductFlagValues;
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

function fyStartOf(b: BusinessDto | BusinessListItemDto): number {
  const country = (b.address as { country?: unknown } | undefined)?.country;
  return financialYearStartFor(b.settings?.tax?.financialYearStart, {
    country: typeof country === 'string' ? country : null,
    currency: b.currency,
    taxRegime: b.settings?.tax?.regime ?? null,
  });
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
    businessKind: businessKindOf(b.businessKind),
    timezone: b.timezone || LAUNCH_CONFIG.defaultTimezone,
    currency: b.currency || LAUNCH_CONFIG.defaultCurrency,
    enabledFeatures: b.enabledFeatures,
    featureGraceExpiresAt: b.featureGraceExpiresAt ?? null,
    gst: isGstBusiness(b.settings),
    fyStartMonth: fyStartOf(b),
    staffLanguage: staffLanguageOf(b.settings),
    defaultOrderType: defaultOrderTypeFor(b.settings, b.type),
    staffReturnLimit: staffReturnLimitOf(b.settings),
    clockInBeforeSale: clockInBeforeSaleOf(b.settings),
    palette: resolveBusinessPalette(b.settings?.palette),
    outlet: storefrontMapPoint(b.address),
  };
}

/**
 * Every registry feature the plan grants, by slug (`can()`'s plan check):
 * the tier, plus the Free picks among the enabled features (`featureGranted`,
 * the rule the API's FeatureAccessGuard applies). The API's capability
 * endpoint builds its context with the same `planFeaturesForTier`.
 */
export function featuresForTier(
  tier: FeatureTier,
  enabledFeatures: readonly string[] = [],
  grants: readonly string[] = [],
  businessType?: string | null,
): Record<string, boolean> {
  return planFeaturesForTier(tier, enabledFeatures, grants, businessType);
}

function toSubscription(
  raw: BusinessPlanSummary,
  tier: FeatureTier,
  enabledFeatures: readonly string[],
  businessType: string,
): SubscriptionView {
  return {
    status: raw.status,
    cancelAtPeriodEnd: raw.cancelAtPeriodEnd,
    currentPeriodEnd: raw.currentPeriodEnd ?? null,
    planSlug: raw.planSlug,
    planName: raw.planName,
    // Pricing v3 §2.2: the business's feature grants (`tier` already holds
    // a tier grant), exactly as the API's guard and capability set use them.
    // Pricing v4: the per-type tiers (`minimumTierByType`) need the type.
    planFeatures: featuresForTier(tier, enabledFeatures, raw.grants ?? [], businessType),
  };
}

/** The shell's view of `GET /business/slug/:slug/context` (`BusinessContextResponseDto`). */
export function parseBusinessContext(
  raw: BusinessContextResponse,
  now: Date = new Date(),
): BusinessContext {
  const business = toView(raw.business);
  const tier: FeatureTier = FEATURE_TIERS.includes(raw.billing.tier)
    ? raw.billing.tier
    : planSlugToTier(raw.billing.planSlug);
  const subscription = toSubscription(
    raw.billing,
    tier,
    business.enabledFeatures,
    business.type,
  );
  const grace = business.featureGraceExpiresAt ? Date.parse(business.featureGraceExpiresAt) : NaN;
  return {
    business,
    role: raw.userRole,
    subscription,
    billing: raw.billing,
    tier,
    graceActive: Number.isFinite(grace) && grace > now.getTime(),
    flags: productFlagsFrom(raw.flags),
  };
}

/** The switcher's list (`BusinessListResponseDto`), without deleted businesses. */
export function parseBusinessList(raw: BusinessListResponse): BusinessSummary[] {
  return raw.businesses
    .filter((b) => b.status !== 'deleted')
    .map((b) => {
      const { id, name, slug, type, status, logo, franchiseId, businessKind, palette } =
        toView(b);
      return {
        id,
        name,
        slug,
        type,
        status,
        logo,
        franchiseId,
        businessKind,
        palette,
        role: b.role,
        franchiseAccess: b.franchiseAccess,
        featureGraceExpiresAt: b.featureGraceExpiresAt ?? null,
        ownerId: b.ownerId,
        city: cityOf(b.address),
      };
    });
}

/** The city line of a stored address, or null (UI-4h account list). */
function cityOf(address: unknown): string | null {
  const city = (address as { city?: unknown } | null | undefined)?.city;
  return typeof city === 'string' && city.trim() ? city.trim() : null;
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

/**
 * The context and the caller's capability set in one round trip (perf PR 5,
 * plan §2.1.5): `?include=capabilities`. `capabilities` is null when the API
 * left it out (a shared device paired elsewhere, or an older API): read
 * `fetchUiCapabilities` then, as before.
 */
export async function fetchBusinessContextWithCapabilities(
  client: PolicyClient,
  slug: string,
): Promise<{ context: BusinessContext; capabilities: UiCapabilitySet | null }> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/slug/{slug}/context', {
      params: { path: { slug }, query: { include: 'capabilities' } },
    }),
  );
  return {
    context: parseBusinessContext(raw),
    capabilities: raw.capabilities ? parseUiCapabilities(raw.capabilities) : null,
  };
}

export async function fetchBusinesses(client: PolicyClient): Promise<BusinessSummary[]> {
  return parseBusinessList(await unwrap(client.api.GET('/api/v1/business')));
}

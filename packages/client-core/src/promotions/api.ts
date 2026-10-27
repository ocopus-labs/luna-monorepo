import { unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * RX-21: Settings › Promotions (the outlet's schemes, plus its brand's,
 * read-only). Windows are local times in the business's zone. The till
 * never reads these: its quote prices schemes on the server.
 */

export type SchemeView = Schema<'SchemeDto'>;
export type SchemeInput = Schema<'CreateSchemeDto'>;
export type SchemePatch = Schema<'UpdateSchemeDto'>;

export type SchemeTargetLabel = Schema<'SchemeTargetLabelDto'>;
export type OfferReport = Schema<'OfferReportDto'>;
export type OfferReportRow = Schema<'OfferReportRowDto'>;
export type HqOffers = Schema<'HqOffersDto'>;
export type HqOfferRow = Schema<'HqOfferRowDto'>;
/** QA HQ-1: the stores on the brand catalog with Promotions off. */
export type BrandPromotionsReach = Schema<'BrandPromotionsReachDto'>;
export interface BrandSchemeList {
  readonly promotions: SchemeView[];
  /** Null from an older server that doesn't report it. */
  readonly reach: BrandPromotionsReach | null;
}
/** RX-22: the offers report's periods (each business's own days). */
export const OFFER_PERIODS = ['today', 'yesterday', 'week', 'month', 'quarter'] as const;
export type OfferPeriod = (typeof OFFER_PERIODS)[number];
export function offerPeriodFrom(v: string | null | undefined): OfferPeriod {
  return (OFFER_PERIODS as readonly string[]).includes(v ?? '') ? (v as OfferPeriod) : 'week';
}

export const schemeKeys = {
  all: (businessId: string) => ['biz', businessId, 'promotions'] as const,
  list: (businessId: string) => ['biz', businessId, 'promotions', 'list'] as const,
  report: (businessId: string, period: OfferPeriod) =>
    ['biz', businessId, 'promotions', 'report', period] as const,
  /** RX-22: a brand's schemes (HQ). */
  brand: (franchiseId: string) => ['franchise', franchiseId, 'promotions'] as const,
  brandList: (franchiseId: string) => ['franchise', franchiseId, 'promotions', 'list'] as const,
  /** RX-22: HQ's offers report (with the other HQ reports, so an outlet change refreshes it). */
  hqOffers: (franchiseId: string, period: OfferPeriod) =>
    ['franchise', franchiseId, 'hq', 'offers', period] as const,
} as const;

/** A scheme write → the list (and the till's next quote prices it). */
export async function invalidateSchemes(
  queryClient: QueryClient,
  businessId: string,
): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: schemeKeys.all(businessId) });
}

const biz = (businessId: string) => ({ params: { path: { businessId } } });

export async function fetchSchemes(
  client: PolicyClient,
  businessId: string,
): Promise<SchemeView[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/promotions', biz(businessId)),
  );
  return r.promotions;
}

export async function createScheme(
  client: PolicyClient,
  businessId: string,
  body: SchemeInput,
): Promise<SchemeView> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/promotions', { ...biz(businessId), body }),
  );
  return r.promotion;
}

export async function updateScheme(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: SchemePatch,
): Promise<SchemeView> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/promotions/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.promotion;
}

/** Archive: gone for good; past bills keep what they were charged. */
export async function archiveScheme(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/promotions/{id}', {
      params: { path: { businessId, id } },
    }),
  );
}

/** RX-22: the offers report (each scheme's bills, units, discount, sales) over `period`. */
export async function fetchSchemeReport(
  client: PolicyClient,
  businessId: string,
  period: OfferPeriod,
): Promise<OfferReport> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/promotions/report', {
      params: { path: { businessId }, query: { period } },
    }),
  );
  return r.report;
}

// ── Brand HQ (RX-22) ─────────────────────────────────────────────────────

const fr = (franchiseId: string) => ({ params: { path: { franchiseId } } });

/**
 * The brand's schemes (any HQ member reads), and (QA HQ-1) the caller's
 * stores where they don't apply because Promotions is off.
 */
export async function fetchBrandSchemes(
  client: PolicyClient,
  franchiseId: string,
): Promise<BrandSchemeList> {
  const r = await unwrap(
    client.api.GET('/api/v1/franchise/{franchiseId}/promotions', fr(franchiseId)),
  );
  return { promotions: r.promotions, reach: r.reach ?? null };
}

/** A brand scheme (owner; 403 `FEATURE_NOT_IN_PLAN` without an Enterprise outlet). */
export async function createBrandScheme(
  client: PolicyClient,
  franchiseId: string,
  body: SchemeInput,
): Promise<SchemeView> {
  const r = await unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/promotions', { ...fr(franchiseId), body }),
  );
  return r.promotion;
}

export async function updateBrandScheme(
  client: PolicyClient,
  franchiseId: string,
  id: string,
  body: SchemePatch,
): Promise<SchemeView> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/franchise/{franchiseId}/promotions/{id}', {
      params: { path: { franchiseId, id } },
      body,
    }),
  );
  return r.promotion;
}

export async function archiveBrandScheme(
  client: PolicyClient,
  franchiseId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{franchiseId}/promotions/{id}', {
      params: { path: { franchiseId, id } },
    }),
  );
}

/** HQ's offers report: per currency, per scheme, per outlet (each on its own days). */
export async function fetchHqOffers(
  client: PolicyClient,
  franchiseId: string,
  period: OfferPeriod,
): Promise<HqOffers> {
  const r = await unwrap(
    client.api.GET('/api/v1/franchise/{id}/hq/offers', {
      params: { path: { id: franchiseId }, query: { period } },
    }),
  );
  return r.offers;
}

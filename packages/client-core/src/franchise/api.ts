import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import {
  parseBrandHome,
  parseBrandList,
  parseBrandOutlets,
  parseCreatedBrand,
  type BrandHome,
  type BrandOutlet,
  type BrandSummary,
  type HqPeriod,
  type HqStockBy,
} from './model';

/**
 * RX-38 Brand HQ web (franchise-plan §5, F6a). The HQ reads (RX-37,
 * `GET /franchise/:id/hq/…`) are typed by the contract; the brand routes
 * that predate response DTOs are parsed in `./model`. Every read is scoped
 * by the API's `hqScope` (area managers see their outlets; uncovered outlets
 * come back by name only), so the client never names an outlet id it wasn't
 * given.
 */

export type HqToday = Schema<'FranchiseCompareDto'>;
export type HqComparison = Schema<'FranchiseCompareDto'>;
export type HqCompareCurrency = Schema<'FranchiseCompareCurrencyDto'>;
export type HqCompareOutlet = Schema<'FranchiseCompareOutletDto'>;
export type HqSalesFigures = Schema<'FranchiseSalesFiguresDto'>;
export type HqChange = Schema<'FranchiseChangeDto'>;
export type HqUncoveredOutlet = Schema<'FranchiseUncoveredOutletDto'>;
export type HqCoverage = Schema<'FranchiseCoverageSummaryDto'>;
export type HqStock = Schema<'HqStockDto'>;
export type HqStockRow = Schema<'HqStockRowDto'>;
export type HqStockCell = Schema<'HqStockCellDto'>;
export type HqStockOutlet = Schema<'HqStockOutletDto'>;
export type HqStockMoney = Schema<'HqStockMoneyDto'>;

export interface HqStockQuery {
  readonly by: HqStockBy;
  readonly variants?: boolean;
  readonly q?: string;
  readonly after?: string;
  readonly limit?: number;
}

/**
 * Keys under `franchise:<id>`, memory only and short-lived (class C in the
 * read-class table: HQ figures are money).
 */
export const hqKeys = {
  all: (franchiseId: string) => ['franchise', franchiseId] as const,
  today: (franchiseId: string) => ['franchise', franchiseId, 'hq', 'today'] as const,
  compare: (franchiseId: string, period: HqPeriod) =>
    ['franchise', franchiseId, 'hq', 'compare', period] as const,
  stock: (franchiseId: string, by: HqStockBy, variants: boolean, q: string) =>
    ['franchise', franchiseId, 'hq', 'stock', by, variants, q] as const,
} as const;

const fid = (id: string) => ({ params: { path: { id } } });

// ── Brands ──────────────────────────────────────────────────────────────

export async function fetchBrands(client: PolicyClient): Promise<BrandSummary[]> {
  return parseBrandList(await unwrap(client.api.GET('/api/v1/franchise')));
}

/** 403 `FRANCHISE_ACCESS_DENIED` / `FRANCHISE_INACTIVE`, 404 for an unknown slug. */
export async function fetchBrandBySlug(client: PolicyClient, slug: string): Promise<BrandHome> {
  return parseBrandHome(
    await unwrap(client.api.GET('/api/v1/franchise/slug/{slug}', { params: { path: { slug } } })),
  );
}

/**
 * Starts a draft brand (RX-35 `draft: true`): the wizard resumes it until
 * it has an outlet and is finished. Founding needs a business on Enterprise
 * (403 `FEATURE_NOT_IN_PLAN`).
 */
export async function createDraftBrand(
  client: PolicyClient,
  input: { name: string; description?: string },
): Promise<BrandSummary> {
  const body = {
    name: input.name,
    ...(input.description ? { description: input.description } : {}),
    draft: true,
  };
  return parseCreatedBrand(await unwrap(client.api.POST('/api/v1/franchise', { body })));
}

/** `FRANCHISE_NO_OUTLETS` until an outlet is in. */
export async function completeBrand(client: PolicyClient, id: string): Promise<BrandSummary> {
  return parseCreatedBrand(
    await unwrap(client.api.POST('/api/v1/franchise/{id}/complete', fid(id))),
  );
}

export async function fetchBrandOutlets(client: PolicyClient, id: string): Promise<BrandOutlet[]> {
  return parseBrandOutlets(
    await unwrap(client.api.GET('/api/v1/franchise/{id}/businesses', fid(id))),
  );
}

/** A business the caller owns joins as a company outlet. */
export async function addOwnedOutlet(
  client: PolicyClient,
  id: string,
  businessId: string,
): Promise<void> {
  await unwrap(
    client.api.POST('/api/v1/franchise/{id}/businesses', {
      ...fid(id),
      body: { businessId },
    }),
  );
}

// ── HQ reports (RX-37) ──────────────────────────────────────────────────

/** Today on each outlet's clock vs the same weekday last week, up to now. */
export async function fetchHqToday(client: PolicyClient, id: string): Promise<HqToday> {
  return (await unwrap(client.api.GET('/api/v1/franchise/{id}/hq/today', fid(id)))).today;
}

export async function fetchHqCompare(
  client: PolicyClient,
  id: string,
  period: HqPeriod,
): Promise<HqComparison> {
  return (
    await unwrap(
      client.api.GET('/api/v1/franchise/{id}/hq/compare', {
        params: { path: { id }, query: { period } },
      }),
    )
  ).comparison;
}

export async function fetchHqStock(
  client: PolicyClient,
  id: string,
  query: HqStockQuery,
): Promise<HqStock> {
  const q: { by: HqStockBy; variants?: boolean; q?: string; after?: string; limit?: number } = {
    by: query.by,
  };
  if (query.by === 'style' && query.variants) q.variants = true;
  if (query.q) q.q = query.q;
  if (query.after) q.after = query.after;
  if (query.limit) q.limit = query.limit;
  return (
    await unwrap(
      client.api.GET('/api/v1/franchise/{id}/hq/stock', { params: { path: { id }, query: q } }),
    )
  ).stock;
}

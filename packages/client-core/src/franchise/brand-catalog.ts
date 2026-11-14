import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';
import {
  parseCatalogCategories,
  parseCatalogCategory,
  parseCatalogItem,
  parseCatalogItems,
  type CatalogCategory,
  type CatalogItem,
} from '../catalog/model';
import type {
  CategoryRequest,
  CreateMenuItemRequest,
  Patch,
  UpdateMenuItemRequest,
} from '../catalog/requests';
import type {
  GenerateVariantsRequest,
  GenerateVariantsResult,
  SetItemVariantsRequest,
} from '../catalog/api';

/**
 * RX-40 (franchise-plan F8): the brand catalog HQ edits
 * (`/franchise/:franchiseId/catalog…`, CAT-8a/8b, RX-39) and its per-outlet
 * publish. Rows are shared by every member outlet, so an edit reaches them
 * at once; publishing refreshes each outlet's devices and sets up stock for
 * brand sizes at retail outlets, one outlet at a time so the screen can show
 * progress. Prices, MRP ceilings and the policy are validated by the server
 * (`CATALOG_PRICE_OUT_OF_BAND`, `CATALOG_PRICE_ABOVE_MRP`, …): the screens
 * show its refusal, never their own sum.
 */

export type BrandPricePolicy = 'free' | 'band' | 'locked';

export interface BrandCatalogPolicy {
  readonly pricePolicy: BrandPricePolicy;
  /** Decimal string ("10.00"); null unless `band`. */
  readonly priceBandPct: string | null;
  readonly lockedFields: readonly string[];
}

export interface BrandCatalogInfo extends BrandCatalogPolicy {
  readonly id: string;
  readonly currency: string;
}

export interface BrandCatalog {
  readonly catalog: BrandCatalogInfo;
  /**
   * CQ-17b: whether brand prices include GST (the brand's oldest outlet's
   * setting); null before any outlet opens.
   */
  readonly pricesIncludeTax: boolean | null;
  readonly categories: readonly CatalogCategory[];
  /** Live brand items, by name. */
  readonly items: readonly CatalogItem[];
}

export type BrandPublishOutlet = Schema<'BrandPublishOutletDto'>;

/** Keys under `['franchise', id, 'catalog']`: class C like every HQ key. */
export const brandCatalogKeys = {
  all: (franchiseId: string) => ['franchise', franchiseId, 'catalog'] as const,
  publish: (franchiseId: string) => ['franchise', franchiseId, 'catalog', 'publish'] as const,
} as const;

const path = (franchiseId: string) => ({ params: { path: { franchiseId } } });

function policyOf(raw: Schema<'BrandCatalogInfoDto'>): BrandCatalogInfo {
  return {
    id: raw.id,
    currency: raw.currency,
    pricePolicy: raw.pricePolicy,
    priceBandPct: raw.priceBandPct ?? null,
    lockedFields: [...(raw.lockedFields ?? [])],
  };
}

/** The brand catalog, or `null` when the brand has none yet (`started: false`; a 404 from an older API). */
export async function fetchBrandCatalog(
  client: PolicyClient,
  franchiseId: string,
): Promise<BrandCatalog | null> {
  try {
    const raw = await unwrap(
      client.api.GET('/api/v1/franchise/{franchiseId}/catalog', path(franchiseId)),
    );
    if (raw.started === false || !raw.catalog || !raw.menu) return null;
    return {
      catalog: policyOf(raw.catalog),
      pricesIncludeTax: raw.pricesIncludeTax ?? null,
      categories: parseCatalogCategories({ categories: raw.menu.categories ?? [] }),
      items: parseCatalogItems({ items: raw.menu.items ?? [] })
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** Start the brand catalog in `currency` (only outlets in it read the brand items). */
export async function createBrandCatalog(
  client: PolicyClient,
  franchiseId: string,
  currency: string,
): Promise<BrandCatalogInfo> {
  const raw = await unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog', {
      ...path(franchiseId),
      body: { currency },
    }),
  );
  return policyOf(raw.catalog);
}

export interface BrandPolicyPatch {
  readonly pricePolicy?: BrandPricePolicy;
  /** Whole or 2-decimal percentage; required for `band`. */
  readonly priceBandPct?: number | null;
  readonly lockedFields?: readonly string[];
}

/** Returns the policy and how many outlets had overrides cleared by it. */
export async function updateBrandPolicy(
  client: PolicyClient,
  franchiseId: string,
  patch: BrandPolicyPatch,
): Promise<{ catalog: BrandCatalogInfo; outletsUpdated: number }> {
  const body: Schema<'UpdateBrandPolicyDto'> = {
    ...(patch.pricePolicy ? { pricePolicy: patch.pricePolicy } : {}),
    ...(patch.priceBandPct !== undefined ? { priceBandPct: patch.priceBandPct } : {}),
    ...(patch.lockedFields
      ? { lockedFields: [...patch.lockedFields] as Schema<'UpdateBrandPolicyDto'>['lockedFields'] }
      : {}),
  };
  const raw = await unwrap(
    client.api.PATCH('/api/v1/franchise/{franchiseId}/catalog/policy', {
      ...path(franchiseId),
      body,
    }),
  );
  return { catalog: policyOf(raw.catalog), outletsUpdated: raw.outletsUpdated };
}

// ── Items ───────────────────────────────────────────────────────────────

export async function createBrandItem(
  client: PolicyClient,
  franchiseId: string,
  body: CreateMenuItemRequest,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.POST('/api/v1/franchise/{franchiseId}/catalog/items', {
        ...path(franchiseId),
        body,
      }),
    ),
  );
}

export async function updateBrandItem(
  client: PolicyClient,
  franchiseId: string,
  itemId: string,
  patch: UpdateMenuItemRequest,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.PATCH('/api/v1/franchise/{franchiseId}/catalog/items/{itemId}', {
        params: { path: { franchiseId, itemId } },
        body: patch,
      }),
    ),
  );
}

/** Archives the brand item at every outlet (never a hard delete). */
export async function deleteBrandItem(
  client: PolicyClient,
  franchiseId: string,
  itemId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{franchiseId}/catalog/items/{itemId}', {
      params: { path: { franchiseId, itemId } },
    }),
  );
}

export async function updateBrandItemPrices(
  client: PolicyClient,
  franchiseId: string,
  updates: readonly { itemId: string; newPrice: string }[],
): Promise<{ updatedCount: number }> {
  const raw = await unwrap(
    client.api.PATCH('/api/v1/franchise/{franchiseId}/catalog/items/bulk-price', {
      ...path(franchiseId),
      body: { updates: updates.map((u) => ({ itemId: u.itemId, newPrice: Number(u.newPrice) })) },
    }),
  );
  return { updatedCount: raw.updatedCount };
}

// ── Variants (RX-39) ────────────────────────────────────────────────────

export async function setBrandItemVariants(
  client: PolicyClient,
  franchiseId: string,
  itemId: string,
  body: SetItemVariantsRequest,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.PUT('/api/v1/franchise/{franchiseId}/catalog/items/{itemId}/variants', {
        params: { path: { franchiseId, itemId } },
        body,
      }),
    ),
  );
}

/** RX-13's generator on a brand item; `stockLink` is refused at HQ (each outlet links on publish). */
export async function generateBrandVariants(
  client: PolicyClient,
  franchiseId: string,
  itemId: string,
  body: GenerateVariantsRequest,
): Promise<GenerateVariantsResult> {
  const { stockLink: _drop, ...rest } = body as GenerateVariantsRequest & { stockLink?: boolean };
  const raw = await unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/items/{itemId}/variants/generate', {
      params: { path: { franchiseId, itemId } },
      body: rest,
    }),
  );
  return {
    item: parseCatalogItem(raw),
    addedIds: Array.isArray(raw.addedIds) ? raw.addedIds.filter((x) => typeof x === 'string') : [],
    stockLinked: 0,
  };
}

// ── Categories ──────────────────────────────────────────────────────────

export async function createBrandCategory(
  client: PolicyClient,
  franchiseId: string,
  body: CategoryRequest,
): Promise<CatalogCategory> {
  return parseCatalogCategory(
    await unwrap(
      client.api.POST('/api/v1/franchise/{franchiseId}/catalog/categories', {
        ...path(franchiseId),
        body,
      }),
    ),
  );
}

export async function updateBrandCategory(
  client: PolicyClient,
  franchiseId: string,
  categoryId: string,
  patch: Patch<CategoryRequest> & { expectedVersion?: number },
): Promise<CatalogCategory> {
  return parseCatalogCategory(
    await unwrap(
      client.api.PATCH('/api/v1/franchise/{franchiseId}/catalog/categories/{categoryId}', {
        params: { path: { franchiseId, categoryId } },
        body: patch as Schema<'UpdateCategoryDto'>,
      }),
    ),
  );
}

export async function deleteBrandCategory(
  client: PolicyClient,
  franchiseId: string,
  categoryId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/franchise/{franchiseId}/catalog/categories/{categoryId}', {
      params: { path: { franchiseId, categoryId } },
    }),
  );
}

// ── Publish ─────────────────────────────────────────────────────────────

/** Which outlets a publish reaches (`ready`) and why the rest are skipped. */
export async function fetchBrandPublishPreview(
  client: PolicyClient,
  franchiseId: string,
): Promise<BrandPublishOutlet[]> {
  const raw = await unwrap(
    client.api.GET('/api/v1/franchise/{franchiseId}/catalog/publish', path(franchiseId)),
  );
  return [...raw.outlets];
}

/** Publish to one outlet (the progress list calls this per outlet, in order). */
export async function publishBrandToOutlet(
  client: PolicyClient,
  franchiseId: string,
  businessId: string,
): Promise<BrandPublishOutlet | null> {
  const raw = await unwrap(
    client.api.POST('/api/v1/franchise/{franchiseId}/catalog/publish', {
      ...path(franchiseId),
      body: { businessIds: [businessId] },
    }),
  );
  return raw.outlets.find((o) => o.businessId === businessId) ?? null;
}

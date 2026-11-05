import { ApiError, unwrap, type Schema } from '@ocopus/contract';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';
import {
  parseCatalogCategories,
  parseCatalogCategory,
  parseCatalogItem,
  parseCatalogItemPage,
  parseCatalogItems,
  parseModifierGroup,
  parseModifierGroups,
  parsePosLayout,
  parseQuickGroups,
  type CatalogCategory,
  type CatalogItem,
  type CatalogItemPage,
  type ModifierGroup,
  type PosTab,
  type QuickGroup,
} from './model';
import type {
  CategoryRequest,
  CreateMenuItemRequest,
  ModifierGroupRequest,
  Patch,
  UpdateMenuItemRequest,
} from './requests';

/**
 * Catalog calls (PRD 08 §6, prefix `/business/:businessId/menu`). Paths and
 * request bodies come from the contract; responses go through `./model`.
 */

/**
 * Catalog API capabilities that land with the catalog API batch
 * (`feat/catalog-api`). All three shipped with PR #50; each switch still hides its control on an
 * API that doesn't serve it (capability `backed: false`, PRD 00 §4): no search box that silently
 * ignores the query, no bulk price that 404s, no modifier link that isn't
 * stored.
 */
export const CATALOG_API = {
  /** BE-CAT-01: `GET items?q=` name search (CAT-FR-07). */
  search: true,
  /** BE-17: `PATCH items/bulk-price` reachable (CAT-FR-25). */
  bulkPrice: true,
  /** BE-43: `modifierGroupIds` on items (CAT-FR-33). */
  itemModifierGroups: true,
} as const;

export type CatalogApiFlags = { -readonly [K in keyof typeof CATALOG_API]: boolean };

const biz = (businessId: string) => ({ params: { path: { businessId } } });

/** Query keys. Every catalog key sits under `['biz', id, 'catalog']` (FND-FR-32). */
export const catalogKeys = {
  all: (businessId: string) => ['biz', businessId, 'catalog'] as const,
  items: (businessId: string, params: ItemQuery) =>
    ['biz', businessId, 'catalog', 'items', params] as const,
  item: (businessId: string, itemId: string) =>
    ['biz', businessId, 'catalog', 'item', itemId] as const,
  /** RX-13: each stock-linked variant's on-hand (under the item, so catalog writes refresh it). */
  variantStock: (businessId: string, itemId: string) =>
    ['biz', businessId, 'catalog', 'item', itemId, 'variant-stock'] as const,
  /** UI-4b: one item's sales over the last `days` business days. */
  itemSales: (businessId: string, itemId: string, days: number) =>
    ['biz', businessId, 'catalog', 'item', itemId, 'sales', days] as const,
  /** UI-4b: stock per item for one list page (sorted ids). */
  stockSummary: (businessId: string, itemIds: readonly string[]) =>
    ['biz', businessId, 'catalog', 'stock-summary', [...itemIds].sort().join(',')] as const,
  categories: (businessId: string) => ['biz', businessId, 'catalog', 'categories'] as const,
  modifierGroups: (businessId: string) =>
    ['biz', businessId, 'catalog', 'modifier-groups'] as const,
  quickGroups: (businessId: string) => ['biz', businessId, 'catalog', 'groups'] as const,
  posLayout: (businessId: string) => ['biz', businessId, 'catalog', 'pos-layout'] as const,
  /** The full menu POS and the storefront read (PRD 03, 06). */
  menu: (businessId: string) => ['biz', businessId, 'menu'] as const,
  /** Scan product suggestion for a code (outside `all`: a catalog write doesn't refetch it). */
  productSuggestion: (businessId: string, code: string) =>
    ['biz', businessId, 'product-suggestion', code] as const,
};

/**
 * After any catalog write: refetch every catalog list and the POS/storefront
 * menu, so nothing can render the old version (CAT-FR-38).
 */
export async function invalidateCatalog(client: QueryClient, businessId: string): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: catalogKeys.all(businessId) }),
    client.invalidateQueries({ queryKey: catalogKeys.menu(businessId) }),
  ]);
}

// ── Items ───────────────────────────────────────────────────────────────

export interface ItemQuery {
  readonly limit: number;
  readonly offset: number;
  readonly categoryId?: string;
  readonly q?: string;
  /** `true` on sale only, `false` hidden from the till only, absent both. */
  readonly isAvailable?: boolean;
  /** UI-4b: `out` = items with stock links and nothing on hand in any. */
  readonly stock?: 'out';
}

export async function fetchCatalogItems(
  client: PolicyClient,
  businessId: string,
  query: ItemQuery,
): Promise<CatalogItemPage> {
  return parseCatalogItemPage(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/menu/items', {
        params: {
          path: { businessId },
          query: {
            limit: query.limit,
            offset: query.offset,
            ...(query.categoryId ? { categoryId: query.categoryId } : {}),
            ...(query.q && CATALOG_API.search ? { q: query.q } : {}),
            ...(query.isAvailable !== undefined ? { isAvailable: query.isAvailable } : {}),
            ...(query.stock ? { stock: query.stock } : {}),
          },
        },
      }),
    ),
  );
}

export async function fetchCatalogItem(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/menu/items/{itemId}', {
        params: { path: { businessId, itemId } },
      }),
    ),
  );
}

export async function createCatalogItem(
  client: PolicyClient,
  businessId: string,
  body: CreateMenuItemRequest,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/items', { ...biz(businessId), body }),
    ),
  );
}

export async function updateCatalogItem(
  client: PolicyClient,
  businessId: string,
  itemId: string,
  patch: UpdateMenuItemRequest,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/menu/items/{itemId}', {
        params: { path: { businessId, itemId } },
        body: patch,
      }),
    ),
  );
}

export async function deleteCatalogItem(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/menu/items/{itemId}', {
      params: { path: { businessId, itemId } },
    }),
  );
}

export async function toggleItemAvailability(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/items/{itemId}/toggle-availability', {
        params: { path: { businessId, itemId } },
      }),
    ),
  );
}

export async function setItemsAvailability(
  client: PolicyClient,
  businessId: string,
  itemIds: readonly string[],
  isAvailable: boolean,
): Promise<CatalogItem[]> {
  return parseCatalogItems(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/items/bulk-availability', {
        ...biz(businessId),
        body: { itemIds: [...itemIds], isAvailable },
      }),
    ),
  );
}

export async function updateItemPrices(
  client: PolicyClient,
  businessId: string,
  updates: readonly { itemId: string; newPrice: string }[],
): Promise<{ updatedCount: number }> {
  const raw = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/menu/items/bulk-price', {
      ...biz(businessId),
      body: { updates: updates.map((u) => ({ itemId: u.itemId, newPrice: Number(u.newPrice) })) },
    }),
  );
  const count = (raw as unknown as { updatedCount?: unknown } | null)?.updatedCount;
  return { updatedCount: typeof count === 'number' ? count : updates.length };
}

/** RX-71: one starter-library pick (no price = created hidden, "needs a price"). */
export interface StarterPick {
  readonly id: string;
  readonly price?: number;
}

export interface StarterAddResult {
  readonly itemsCreated: number;
  readonly categoriesCreated: number;
  readonly needsPrice: number;
  readonly skipped: number;
  readonly variantsCreated: number;
}

/**
 * Add starter-library items (`POST …/menu/starter-library`). Only ids and
 * prices go up: the API takes each item's name, HSN and GST rate from
 * `@ocopus/domain`.
 */
export async function addStarterItems(
  client: PolicyClient,
  businessId: string,
  picks: readonly StarterPick[],
): Promise<StarterAddResult> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/menu/starter-library', {
      ...biz(businessId),
      body: {
        items: picks.map((p) =>
          p.price !== undefined ? { id: p.id, price: p.price } : { id: p.id },
        ),
      },
    }),
  );
  const n = (k: keyof StarterAddResult) => {
    const v = (raw as unknown as Record<string, unknown> | null)?.[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  };
  return {
    itemsCreated: n('itemsCreated'),
    categoriesCreated: n('categoriesCreated'),
    needsPrice: n('needsPrice'),
    skipped: n('skipped'),
    variantsCreated: n('variantsCreated'),
  };
}

/** The item using a barcode, or `null` (CAT-FR-19). */
export async function lookupBarcode(
  client: PolicyClient,
  businessId: string,
  barcode: string,
): Promise<CatalogItem | null> {
  try {
    return parseCatalogItem(
      await unwrap(
        client.api.GET('/api/v1/business/{businessId}/menu/lookup', {
          params: { path: { businessId }, query: { barcode } },
        }),
      ),
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Upload a prepared catalog image (BE-CAT-02 `POST /uploads/images`,
 * `purpose: 'catalog'`, kept within 1600 px) and return its HTTPS URL.
 */
export async function uploadCatalogImage(client: PolicyClient, image: Blob): Promise<string> {
  const form = new FormData();
  form.append('file', image, image.type === 'image/webp' ? 'item.webp' : 'item');
  form.append('purpose', 'catalog');
  const result = await unwrap(
    client.api.POST('/api/v1/uploads/images', {
      body: form as unknown as Schema<'UploadImageDto'>,
      bodySerializer: (body) => body as unknown as FormData,
    }),
  );
  if (!result.url) throw new Error('The upload returned no URL');
  return result.url;
}

// ── Categories ──────────────────────────────────────────────────────────

export async function fetchCatalogCategories(
  client: PolicyClient,
  businessId: string,
): Promise<CatalogCategory[]> {
  return parseCatalogCategories(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/menu/categories', biz(businessId))),
  );
}

export async function createCatalogCategory(
  client: PolicyClient,
  businessId: string,
  body: CategoryRequest,
): Promise<CatalogCategory> {
  return parseCatalogCategory(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/categories', {
        ...biz(businessId),
        body,
      }),
    ),
  );
}

export async function updateCatalogCategory(
  client: PolicyClient,
  businessId: string,
  categoryId: string,
  /** CAT-3: `expectedVersion` (see `withExpectedVersion`) makes a stale save a 409. */
  patch: Patch<CategoryRequest> & { expectedVersion?: number },
): Promise<CatalogCategory> {
  return parseCatalogCategory(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/menu/categories/{categoryId}', {
        params: { path: { businessId, categoryId } },
        body: patch as Schema<'UpdateCategoryDto'>,
      }),
    ),
  );
}

export async function deleteCatalogCategory(
  client: PolicyClient,
  businessId: string,
  categoryId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/menu/categories/{categoryId}', {
      params: { path: { businessId, categoryId } },
    }),
  );
}

export async function reorderCatalogCategories(
  client: PolicyClient,
  businessId: string,
  categoryIds: readonly string[],
): Promise<CatalogCategory[]> {
  return parseCatalogCategories(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/categories/reorder', {
        ...biz(businessId),
        body: { categoryIds: [...categoryIds] },
      }),
    ),
  );
}

// ── Modifier groups ─────────────────────────────────────────────────────

export async function fetchModifierGroups(
  client: PolicyClient,
  businessId: string,
): Promise<ModifierGroup[]> {
  return parseModifierGroups(
    await unwrap(
      client.api.GET('/api/v1/business/{businessId}/menu/modifier-groups', biz(businessId)),
    ),
  );
}

export async function createModifierGroup(
  client: PolicyClient,
  businessId: string,
  body: ModifierGroupRequest,
): Promise<ModifierGroup> {
  return parseModifierGroup(
    await unwrap(
      client.api.POST('/api/v1/business/{businessId}/menu/modifier-groups', {
        ...biz(businessId),
        body,
      }),
    ),
  );
}

export async function updateModifierGroup(
  client: PolicyClient,
  businessId: string,
  groupId: string,
  /** CAT-3: `expectedVersion` (see `withExpectedVersion`) makes a stale save a 409. */
  body: ModifierGroupRequest & { expectedVersion?: number },
): Promise<ModifierGroup> {
  return parseModifierGroup(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/menu/modifier-groups/{groupId}', {
        params: { path: { businessId, groupId } },
        body,
      }),
    ),
  );
}

export async function deleteModifierGroup(
  client: PolicyClient,
  businessId: string,
  groupId: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/menu/modifier-groups/{groupId}', {
      params: { path: { businessId, groupId } },
    }),
  );
}

// ── Quick groups and POS layout ─────────────────────────────────────────

export async function fetchQuickGroups(
  client: PolicyClient,
  businessId: string,
): Promise<QuickGroup[]> {
  return parseQuickGroups(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/menu/groups', biz(businessId))),
  );
}

export async function fetchPosLayout(client: PolicyClient, businessId: string): Promise<PosTab[]> {
  return parsePosLayout(
    await unwrap(client.api.GET('/api/v1/business/{businessId}/menu/pos-layout', biz(businessId))),
  );
}

export async function savePosLayout(
  client: PolicyClient,
  businessId: string,
  tabs: readonly Omit<PosTab, 'sortOrder'>[],
): Promise<PosTab[]> {
  return parsePosLayout(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/menu/pos-layout', {
        ...biz(businessId),
        body: { tabs: tabs.map((t, i) => ({ ...t, sortOrder: i })) },
      }),
    ),
  );
}

// ── Variants (CAT-9) ────────────────────────────────────────────────────

/** The body of `PUT …/menu/items/:itemId/variants` (the whole set). */
export type SetItemVariantsRequest = Schema<'SetItemVariantsDto'>;
/** The body of `PATCH …/menu/items/:itemId/variants/:variantId`. */
export type UpdateVariantRequest = Schema<'UpdateVariantDto'>;

/** Replace an item's variant set (axes + variants); 409 on a stale version or a used code. */
export async function setItemVariants(
  client: PolicyClient,
  businessId: string,
  itemId: string,
  body: SetItemVariantsRequest,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.PUT('/api/v1/business/{businessId}/menu/items/{itemId}/variants', {
        params: { path: { businessId, itemId } },
        body,
      }),
    ),
  );
}

export async function updateVariant(
  client: PolicyClient,
  businessId: string,
  itemId: string,
  variantId: string,
  body: UpdateVariantRequest,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.PATCH('/api/v1/business/{businessId}/menu/items/{itemId}/variants/{variantId}', {
        params: { path: { businessId, itemId, variantId } },
        body,
      }),
    ),
  );
}

export async function deleteVariant(
  client: PolicyClient,
  businessId: string,
  itemId: string,
  variantId: string,
): Promise<CatalogItem> {
  return parseCatalogItem(
    await unwrap(
      client.api.DELETE('/api/v1/business/{businessId}/menu/items/{itemId}/variants/{variantId}', {
        params: { path: { businessId, itemId, variantId } },
      }),
    ),
  );
}

// ── Variant generator (RX-13) ───────────────────────────────────────────

/** The body of `POST …/menu/items/:itemId/variants/generate`. */
export type GenerateVariantsRequest = Schema<'GenerateVariantsDto'>;

export interface GenerateVariantsResult {
  readonly item: CatalogItem;
  /** Ids of the variants this call added. */
  readonly addedIds: readonly string[];
  /** Variants given their own stock item by this call. */
  readonly stockLinked: number;
}

/**
 * Add every missing combination of the axes' values (existing variants are
 * kept): SKUs from a pattern, in-store EAN-13s, optional stock per variant.
 * 409 `VARIANT_GEN_CODE_CLASH` when a SKU is taken.
 */
export async function generateVariants(
  client: PolicyClient,
  businessId: string,
  itemId: string,
  body: GenerateVariantsRequest,
): Promise<GenerateVariantsResult> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/menu/items/{itemId}/variants/generate', {
      params: { path: { businessId, itemId } },
      body,
    }),
  );
  return {
    item: parseCatalogItem(raw),
    addedIds: Array.isArray(raw.addedIds) ? raw.addedIds.filter((x) => typeof x === 'string') : [],
    stockLinked: typeof raw.stockLinked === 'number' ? raw.stockLinked : 0,
  };
}

/** One stock-linked variant's on-hand (pieces, decimal string). */
export interface VariantStock {
  readonly variantId: string;
  readonly inventoryItemId: string;
  readonly onHand: string;
  readonly unit: string;
}

/** Each stock-linked variant's on-hand (`GET …/variants/stock`), by variant id. */
export async function fetchVariantStock(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<ReadonlyMap<string, VariantStock>> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/items/{itemId}/variants/stock', {
      params: { path: { businessId, itemId } },
    }),
  );
  return new Map((raw.variants ?? []).map((v) => [v.variantId, v]));
}

/**
 * The unified scan lookup (`GET …/catalog/lookup?code=`): an item barcode,
 * a variant barcode or a SKU → the item and, for a variant code, its id.
 * `null` when nothing live carries it.
 */
export async function lookupCode(
  client: PolicyClient,
  businessId: string,
  code: string,
): Promise<{ item: CatalogItem; variantId: string | null } | null> {
  try {
    const raw = await unwrap(
      client.api.GET('/api/v1/business/{businessId}/catalog/lookup', {
        params: { path: { businessId }, query: { code } },
      }),
    );
    return { item: parseCatalogItem(raw), variantId: raw.variantId ?? null };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** UI-4b: one item's stock as the Products list shows it (quantities only). */
export interface ItemStockSummary {
  readonly menuItemId: string;
  /** Current variants (0 = a plain item). */
  readonly variants: number;
  /** Variants (or the plain item) with a stock link. */
  readonly linked: number;
  /** Σ sellable quantity (the till's portions: pieces in a shop), decimal string. */
  readonly onHand: string;
  /** Links with nothing on hand. */
  readonly soldOut: number;
}

/** `GET …/menu/stock-summary?ids=`: stock per item id (linked items only). */
export async function fetchItemStockSummary(
  client: PolicyClient,
  businessId: string,
  itemIds: readonly string[],
): Promise<ReadonlyMap<string, ItemStockSummary>> {
  if (!itemIds.length) return new Map();
  // ≤ 100 ids a request keeps the query string well under proxy limits (a
  // 200-row page of uuids would be ~8 KB).
  const chunks: string[][] = [];
  for (let i = 0; i < itemIds.length; i += 100) chunks.push(itemIds.slice(i, i + 100));
  const pages = await Promise.all(
    chunks.map((ids) =>
      unwrap(
        client.api.GET('/api/v1/business/{businessId}/menu/stock-summary', {
          params: { path: { businessId }, query: { ids } },
        }),
      ),
    ),
  );
  return new Map(pages.flatMap((raw) => (raw.items ?? []).map((r) => [r.menuItemId, r] as const)));
}

/** UI-4b: one item's sales over the last `days` business days. */
export interface ItemSales {
  readonly days: number;
  readonly from: string;
  readonly to: string;
  /** Σ pieces, decimal string. */
  readonly quantity: string;
  /** Pieces per variant id ('' = sold without a variant). */
  readonly byVariant: ReadonlyMap<string, number>;
  /** Net per currency; absent for counts-only roles (STAFF). */
  readonly currencies: ReadonlyArray<{ readonly currency: string; readonly net: string }> | null;
}

export async function fetchItemSales(
  client: PolicyClient,
  businessId: string,
  itemId: string,
  days = 30,
): Promise<ItemSales> {
  const raw = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/items/{itemId}/variants/sales', {
      params: { path: { businessId, itemId }, query: { days } },
    }),
  );
  return {
    days: raw.days,
    from: raw.from,
    to: raw.to,
    quantity: raw.quantity,
    byVariant: new Map((raw.variants ?? []).map((v) => [v.variantId, Number(v.quantity) || 0])),
    currencies: raw.currencies ?? null,
  };
}

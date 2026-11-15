import type { QueryClient } from '@tanstack/svelte-query';
import {
  brandCatalogKeys,
  catalogKeys,
  createBrandCategory,
  createBrandItem,
  createCatalogCategory,
  createCatalogItem,
  deleteBrandItem,
  deleteCatalogItem,
  generateBrandVariants,
  generateVariants,
  invalidateCatalog,
  setBrandItemVariants,
  setItemVariants,
  updateBrandCategory,
  updateBrandItem,
  updateBrandItemPrices,
  updateCatalogCategory,
  updateCatalogItem,
  updateItemPrices,
  type CatalogCategory,
  type CatalogItem,
  type CategoryRequest,
  type CreateMenuItemRequest,
  type GenerateVariantsRequest,
  type GenerateVariantsResult,
  type Patch,
  type PolicyClient,
  type SetItemVariantsRequest,
  type UpdateMenuItemRequest,
} from '@ocopus/client-core';
import type { CatalogPage } from './access';
import { settleItems } from './cache';

/**
 * RX-40: where the shared catalog components (item editor, variant grid and
 * generator, category sheet, bulk price) send their writes. An outlet's
 * catalog (`/business/:id/menu…`) and the brand catalog HQ edits
 * (`/franchise/:id/catalog…`) take the same bodies, so the components stay
 * one; the host only changes the routes and what is refreshed afterwards.
 * `brand` hosts hide outlet-only parts: recipes and stock, combos, price
 * tags and bulk availability (the brand has no stock or till).
 */
export interface CatalogHost {
  readonly kind: 'business' | 'brand';
  readonly currency: string;
  /** Where items live: `${itemsBase}/<id>` and `${itemsBase}/new`. */
  readonly itemsBase: string;
  /** The item list (Cancel, after a delete). */
  readonly listHref: string;
  /**
   * Where one item is edited (UI-4b): the outlet's product page is read-first
   * (`…/items/<id>`) with its editor at `…/items/<id>/edit`; the brand
   * catalog edits at `…/items/<id>`.
   */
  editHref(itemId: string): string;
  /** The key a "Reload theirs" refetches for one item. */
  itemKey(itemId: string): readonly unknown[];
  createItem(body: CreateMenuItemRequest): Promise<CatalogItem>;
  updateItem(itemId: string, patch: UpdateMenuItemRequest): Promise<CatalogItem>;
  deleteItem(itemId: string): Promise<void>;
  updatePrices(updates: readonly { itemId: string; newPrice: string }[]): Promise<void>;
  setVariants(itemId: string, body: SetItemVariantsRequest): Promise<CatalogItem>;
  generateVariants(itemId: string, body: GenerateVariantsRequest): Promise<GenerateVariantsResult>;
  createCategory(body: CategoryRequest): Promise<CatalogCategory>;
  updateCategory(
    categoryId: string,
    patch: Patch<CategoryRequest> & { expectedVersion?: number },
  ): Promise<CatalogCategory>;
  /** After a write: refresh what shows these items (and everything else). */
  settle(items: readonly CatalogItem[]): Promise<void>;
  /**
   * CQ-29: every live item of the catalog, when the screen holds them all
   * (the brand catalog loads whole; an outlet's list is paged, so absent),
   * for the generator's SKU preview. The server checks either way.
   */
  knownItems?(): readonly CatalogItem[];
}

/** The outlet's own catalog (the default when a component gets no host). */
export function businessCatalogHost(
  client: PolicyClient,
  queryClient: QueryClient,
  catalog: CatalogPage,
): CatalogHost {
  const id = catalog.businessId;
  return {
    kind: 'business',
    currency: catalog.currency,
    itemsBase: `${catalog.base}/items`,
    listHref: `${catalog.base}/items`,
    editHref: (itemId) => `${catalog.base}/items/${encodeURIComponent(itemId)}/edit`,
    itemKey: (itemId) => catalogKeys.item(id, itemId),
    createItem: (body) => createCatalogItem(client, id, body),
    updateItem: (itemId, patch) => updateCatalogItem(client, id, itemId, patch),
    deleteItem: (itemId) => deleteCatalogItem(client, id, itemId),
    updatePrices: async (updates) => {
      await updateItemPrices(client, id, updates);
    },
    setVariants: (itemId, body) => setItemVariants(client, id, itemId, body),
    generateVariants: (itemId, body) => generateVariants(client, id, itemId, body),
    createCategory: (body) => createCatalogCategory(client, id, body),
    updateCategory: (categoryId, patch) => updateCatalogCategory(client, id, categoryId, patch),
    settle: (items) =>
      items.length ? settleItems(queryClient, id, items) : invalidateCatalog(queryClient, id),
  };
}

/** The brand catalog HQ edits (`/franchise/<slug>/catalog`). */
export function brandCatalogHost(
  client: PolicyClient,
  queryClient: QueryClient,
  brand: { readonly id: string; readonly slug: string; readonly currency: string },
  items?: () => readonly CatalogItem[],
): CatalogHost {
  const fid = brand.id;
  const key = brandCatalogKeys.all(fid);
  return {
    kind: 'brand',
    currency: brand.currency,
    itemsBase: `/franchise/${encodeURIComponent(brand.slug)}/catalog/items`,
    listHref: `/franchise/${encodeURIComponent(brand.slug)}/catalog`,
    editHref: (itemId) =>
      `/franchise/${encodeURIComponent(brand.slug)}/catalog/items/${encodeURIComponent(itemId)}`,
    itemKey: () => key,
    createItem: (body) => createBrandItem(client, fid, body),
    updateItem: (itemId, patch) => updateBrandItem(client, fid, itemId, patch),
    deleteItem: (itemId) => deleteBrandItem(client, fid, itemId),
    updatePrices: async (updates) => {
      await updateBrandItemPrices(client, fid, updates);
    },
    setVariants: (itemId, body) => setBrandItemVariants(client, fid, itemId, body),
    generateVariants: (itemId, body) => generateBrandVariants(client, fid, itemId, body),
    createCategory: (body) => createBrandCategory(client, fid, body),
    updateCategory: (categoryId, patch) => updateBrandCategory(client, fid, categoryId, patch),
    settle: () => queryClient.invalidateQueries({ queryKey: key }),
    ...(items && { knownItems: items }),
  };
}

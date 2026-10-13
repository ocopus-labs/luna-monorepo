import { unwrap, type Schema } from '@ocopus/contract';
import type { InventoryKind } from '@ocopus/domain/browser';
import type { QueryClient } from '@tanstack/query-core';
import type { PolicyClient } from '../http/clients';

/**
 * Inventory phase A (PRD 09 as widened, inventory-brief §5.1–§5.3, §6).
 * Every stock figure, cost and food cost is a server figure; quantities are
 * decimal strings in base units (see `./quantity`). STAFF responses carry no
 * cost fields (D19), so a missing `avgCostBase` means "don't show it".
 */

export type InventoryItem = Schema<'InventoryItemDto'>;
export type InventoryItemUnit = Schema<'InventoryItemUnitDto'>;
export type InventoryList = Schema<'InventoryListResponseDto'>;
export type InventoryStats = Schema<'InventoryStatsDto'>;
export type StockMovementRow = Schema<'StockMovementRowDto'>;
export type StockMovementList = Schema<'StockMovementListResponseDto'>;
export type StockMovementResult = Schema<'StockMovementResultDto'>;
export type UsedInRow = Schema<'UsedInRowDto'>;
export type CatalogStockStateRow = Schema<'CatalogStockStateDto'>;
export type InventorySettingsView = Schema<'InventorySettingsResponseDto'>;
export type CreateInventoryItemInput = Schema<'CreateInventoryItemDto'>;
export type UpdateInventoryItemInput = Schema<'UpdateInventoryItemDto'>;
export type StockMovementInput = Schema<'StockMovementDto'>;
export type UpdateInventorySettingsInput = Schema<'UpdateInventorySettingsDto'>;
export type ItemRecipe = Schema<'ItemRecipeResponseDto'>;
export type Recipe = Schema<'RecipeDto'>;
export type RecipeLine = Schema<'RecipeLineDto'>;
export type OptionRecipe = Schema<'OptionRecipeDto'>;
export type ItemCosting = Schema<'ItemCostingResponseDto'>;
export type GroupRecipes = Schema<'GroupRecipesResponseDto'>;
export type RecipeSummaryRow = Schema<'CatalogRecipeSummaryRowDto'>;
export type SaveItemRecipeInput = Schema<'SaveItemRecipeDto'>;
export type SaveGroupOptionRecipeInput = Schema<'SaveGroupOptionRecipeDto'>;
export type RecipeLineInput = Schema<'RecipeLineInputDto'>;

/** Stock list tabs (`?status=`), the server filter each maps to. */
export type StockTab = 'low_stock' | 'out_of_stock' | 'count_needed';

export interface InventoryListFilters {
  readonly status?: StockTab;
  readonly category?: string;
  readonly kind?: InventoryKind;
  readonly q?: string;
  readonly limit?: number;
  readonly offset?: number;
}

/** Query keys under `biz:<id>:inventory…`, released with the business. */
export const inventoryKeys = {
  all: (businessId: string) => ['biz', businessId, 'inventory'] as const,
  list: (businessId: string, filters: InventoryListFilters) =>
    ['biz', businessId, 'inventory', 'list', filters] as const,
  stats: (businessId: string) => ['biz', businessId, 'inventory', 'stats'] as const,
  item: (businessId: string, id: string) => ['biz', businessId, 'inventory', 'item', id] as const,
  movements: (businessId: string, id: string, offset: number) =>
    ['biz', businessId, 'inventory', 'movements', id, offset] as const,
  usedIn: (businessId: string, id: string) =>
    ['biz', businessId, 'inventory', 'used-in', id] as const,
  settings: (businessId: string) => ['biz', businessId, 'inventory', 'settings'] as const,
  stockStates: (businessId: string) => ['biz', businessId, 'inventory', 'stock-states'] as const,
  /** Recipe and costing keys live under the catalog (D6). */
  recipe: (businessId: string, itemId: string) =>
    ['biz', businessId, 'catalog', 'recipe', itemId] as const,
  costing: (businessId: string, itemId: string) =>
    ['biz', businessId, 'catalog', 'costing', itemId] as const,
  recipeSummary: (businessId: string) => ['biz', businessId, 'catalog', 'recipe-summary'] as const,
  groupRecipes: (businessId: string, groupId: string) =>
    ['biz', businessId, 'catalog', 'group-recipes', groupId] as const,
} as const;

const path = (businessId: string) => ({ businessId });

export async function fetchInventoryList(
  client: PolicyClient,
  businessId: string,
  filters: InventoryListFilters,
): Promise<InventoryList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory', {
      params: {
        path: path(businessId),
        query: {
          ...(filters.status ? { status: filters.status } : {}),
          ...(filters.category ? { category: filters.category } : {}),
          ...(filters.kind ? { kind: filters.kind } : {}),
          ...(filters.q ? { q: filters.q } : {}),
          limit: String(filters.limit ?? 25),
          offset: String(filters.offset ?? 0),
        },
      },
    }),
  );
}

export async function fetchInventoryStats(
  client: PolicyClient,
  businessId: string,
): Promise<InventoryStats> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/stats', {
      params: { path: path(businessId) },
    }),
  );
  return r.stats;
}

export async function fetchInventoryItem(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<InventoryItem> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/{id}', {
      params: { path: { businessId, id } },
    }),
  );
  return r.item;
}

export async function fetchMovements(
  client: PolicyClient,
  businessId: string,
  id: string,
  offset = 0,
  limit = 20,
): Promise<StockMovementList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/{id}/movements', {
      params: {
        path: { businessId, id },
        query: { limit: String(limit), offset: String(offset) },
      },
    }),
  );
}

export async function fetchUsedIn(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<UsedInRow[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/{id}/used-in', {
      params: { path: { businessId, id } },
    }),
  );
  return r.items;
}

export async function createInventoryItem(
  client: PolicyClient,
  businessId: string,
  body: CreateInventoryItemInput,
): Promise<InventoryItem> {
  const r = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory', {
      params: { path: path(businessId) },
      body,
    }),
  );
  return r.item;
}

export async function updateInventoryItem(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: UpdateInventoryItemInput,
): Promise<InventoryItem> {
  const r = await unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/inventory/{id}', {
      params: { path: { businessId, id } },
      body,
    }),
  );
  return r.item;
}

export async function archiveInventoryItem(
  client: PolicyClient,
  businessId: string,
  id: string,
): Promise<void> {
  await unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/inventory/{id}', {
      params: { path: { businessId, id } },
    }),
  );
}

export async function postStockMovement(
  client: PolicyClient,
  businessId: string,
  id: string,
  body: StockMovementInput,
): Promise<StockMovementResult> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/inventory/{id}/movements', {
      params: { path: { businessId, id } },
      body,
    }),
  );
}

export async function fetchStockStates(
  client: PolicyClient,
  businessId: string,
): Promise<CatalogStockStateRow[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/stock-states', {
      params: { path: path(businessId) },
    }),
  );
  return r.states;
}

export async function fetchInventorySettings(
  client: PolicyClient,
  businessId: string,
): Promise<InventorySettingsView> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/inventory/settings', {
      params: { path: path(businessId) },
    }),
  );
}

export async function saveInventorySettings(
  client: PolicyClient,
  businessId: string,
  body: UpdateInventorySettingsInput,
): Promise<InventorySettingsView> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/inventory/settings', {
      params: { path: path(businessId) },
      body,
    }),
  );
}

export async function fetchItemRecipe(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<ItemRecipe> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/items/{itemId}/recipe', {
      params: { path: { businessId, itemId } },
    }),
  );
}

export async function saveItemRecipe(
  client: PolicyClient,
  businessId: string,
  itemId: string,
  body: SaveItemRecipeInput,
): Promise<ItemRecipe> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/menu/items/{itemId}/recipe', {
      params: { path: { businessId, itemId } },
      body,
    }),
  );
}

export async function fetchItemCosting(
  client: PolicyClient,
  businessId: string,
  itemId: string,
): Promise<ItemCosting> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/items/{itemId}/costing', {
      params: { path: { businessId, itemId } },
    }),
  );
}

export async function fetchRecipeSummary(
  client: PolicyClient,
  businessId: string,
): Promise<RecipeSummaryRow[]> {
  const r = await unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/recipes/summary', {
      params: { path: path(businessId) },
    }),
  );
  return r.items;
}

export async function fetchGroupRecipes(
  client: PolicyClient,
  businessId: string,
  groupId: string,
): Promise<GroupRecipes> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/menu/modifier-groups/{groupId}/recipes', {
      params: { path: { businessId, groupId } },
    }),
  );
}

export async function saveGroupOptionRecipe(
  client: PolicyClient,
  businessId: string,
  groupId: string,
  optionId: string,
  body: SaveGroupOptionRecipeInput | null,
): Promise<GroupRecipes> {
  const p = { path: { businessId, groupId, optionId } };
  return body
    ? unwrap(
        client.api.PUT(
          '/api/v1/business/{businessId}/menu/modifier-groups/{groupId}/options/{optionId}/recipe',
          { params: p, body },
        ),
      )
    : unwrap(
        client.api.DELETE(
          '/api/v1/business/{businessId}/menu/modifier-groups/{groupId}/options/{optionId}/recipe',
          { params: p },
        ),
      );
}

/**
 * After any stock movement, item edit or recipe save: every inventory read
 * plus the catalog's food cost, recipe summary and stock states (brief §11.1).
 */
export function invalidateInventory(queryClient: QueryClient, businessId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: inventoryKeys.all(businessId) }),
    queryClient.invalidateQueries({ queryKey: inventoryKeys.recipeSummary(businessId) }),
    queryClient.invalidateQueries({ queryKey: ['biz', businessId, 'catalog', 'costing'] }),
    queryClient.invalidateQueries({ queryKey: ['biz', businessId, 'catalog', 'recipe'] }),
  ]).then(() => undefined);
}

/** Stock states keyed `menuItemId` + `optionId` ('' for the dish itself). */
export function stockStateMap(
  rows: readonly CatalogStockStateRow[] | undefined,
): Map<string, CatalogStockStateRow> {
  return new Map((rows ?? []).map((r) => [`${r.menuItemId}\u0000${r.optionId}`, r]));
}

export function stockStateOf(
  map: ReadonlyMap<string, CatalogStockStateRow>,
  menuItemId: string,
  optionId = '',
): CatalogStockStateRow | undefined {
  return (
    map.get(`${menuItemId}\u0000${optionId}`) ??
    (optionId ? map.get(`\u0000${optionId}`) : undefined)
  );
}

/**
 * The stock CSV (MANAGER+ and ACCOUNTANT, BE-INV-28) as a blob, so a 413
 * `EXPORT_TOO_LARGE` comes back as an `ApiError` with its message instead of
 * a JSON page in a new tab.
 */
export async function exportInventoryCsv(
  client: PolicyClient,
  businessId: string,
  query: { category?: string; status?: string; kind?: string; q?: string } = {},
): Promise<Blob> {
  const result = await client.api.GET('/api/v1/business/{businessId}/inventory/export', {
    params: {
      path: path(businessId),
      query: {
        ...(query.category ? { category: query.category } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.kind ? { kind: query.kind } : {}),
        ...(query.q ? { q: query.q } : {}),
      } as never,
    },
    parseAs: 'blob',
  });
  return (await unwrap(result as never)) as Blob;
}

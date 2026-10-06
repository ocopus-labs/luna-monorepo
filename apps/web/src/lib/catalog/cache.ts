import type { QueryClient } from '@tanstack/svelte-query';
import {
  catalogKeys,
  invalidateCatalog,
  type CatalogItem,
  type CatalogItemPage,
} from '@ocopus/client-core';

/**
 * Apply a write's response to every cached item page before the refetch
 * (PRD 00 `FND-FR-39`, PRD 08 CAT-FR-38), so the list shows the server's
 * version at once and the follow-up refetch can't make it flicker back.
 */
export function applyItems(
  client: QueryClient,
  businessId: string,
  items: readonly CatalogItem[],
): void {
  const byId = new Map(items.map((i) => [i.id, i]));
  client.setQueriesData<CatalogItemPage>(
    { queryKey: [...catalogKeys.all(businessId), 'items'] },
    (page) =>
      page ? { ...page, items: page.items.map((i) => byId.get(i.id) ?? i) } : page,
  );
  for (const item of items) client.setQueryData(catalogKeys.item(businessId, item.id), item);
}

/** Apply, then refetch every catalog list and the POS/storefront menu. */
export async function settleItems(
  client: QueryClient,
  businessId: string,
  items: readonly CatalogItem[],
): Promise<void> {
  applyItems(client, businessId, items);
  await invalidateCatalog(client, businessId);
}

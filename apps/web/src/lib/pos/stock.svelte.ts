import {
  fetchStockStates,
  inventoryKeys,
  ordersSocketManager,
  patchStockStates,
  stockStateMap,
  type CatalogStockStateRow,
  type StockStates,
} from '@ocopus/client-core';
import { createQuery, useQueryClient, useRoom } from '@ocopus/client-core/svelte';
import { browser } from '$app/environment';
import { publicEnv } from '$lib/env';
import { browserStaffClient } from '$lib/session/staff';

/**
 * Stock-derived dish states at the till (inventory-brief §5.3): loaded once
 * when the `inventory` feature is on, then patched in place from the
 * business room's `catalog:stock_state` events (with a slow poll as the
 * fallback when the socket is down).
 */
export function usePosStock(
  businessId: () => string,
  enabled: () => boolean,
): {
  readonly states: StockStates;
} {
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const room = useRoom(
    () => (browser && enabled() ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => ({ kind: 'business', id: businessId() }),
    () => ({
      'catalog:stock_state': (payload: unknown) => {
        const changes = (payload as { changes?: CatalogStockStateRow[] } | null)?.changes;
        if (!Array.isArray(changes)) return;
        queryClient.setQueryData<CatalogStockStateRow[]>(
          inventoryKeys.stockStates(businessId()),
          (prev) => patchStockStates(prev, changes),
        );
      },
    }),
  );
  const query = createQuery(() => ({
    queryKey: inventoryKeys.stockStates(businessId()),
    queryFn: () => fetchStockStates(client, businessId()),
    enabled: browser && enabled(),
    refetchInterval: room.state.live ? false : 60_000,
    refetchOnWindowFocus: true,
  }));
  const states = $derived(stockStateMap(enabled() ? query.data : []));
  return {
    get states() {
      return states;
    },
  };
}

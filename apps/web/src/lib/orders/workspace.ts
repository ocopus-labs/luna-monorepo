import {
  fetchActiveOrders,
  fetchOrders,
  ordersKeys,
  type OrderView,
  type PolicyClient,
} from '@ocopus/client-core';
import { POLL_INTERVALS } from '@ocopus/domain/browser';
import type { QueryClient } from '@tanstack/svelte-query';
import { getContext, setContext } from 'svelte';
import type { RoomState } from '@ocopus/client-core';
import type { OrdersPage } from './access';

/**
 * Shared state for the Orders workspace tabs: the page facts, the live room
 * and the query options every tab builds from, so Overview and Open share
 * one `orders/active` request and the tab counts are the same figures.
 */
export interface OrdersWorkspace {
  readonly page: OrdersPage;
  readonly client: PolicyClient;
  readonly live: { readonly state: RoomState; poll: (ms: number) => number | false };
}

const KEY = Symbol('orders-workspace');
export const setWorkspace = (w: OrdersWorkspace) => setContext(KEY, w);
export const getWorkspace = () => getContext<OrdersWorkspace>(KEY);

/** Open orders (`orders/active`), every status the floor works; approval rows split off by the caller. */
export function activeQuery(w: OrdersWorkspace) {
  return {
    queryKey: ordersKeys.active(w.page.businessId),
    queryFn: () => fetchActiveOrders(w.client, w.page.businessId),
    refetchInterval: () => w.live.poll(POLL_INTERVALS.lists),
    refetchOnWindowFocus: true,
  };
}

/** Approval queue page (ORD-FR-46): every `pending_approval` order, any source, paged with `total`. */
export function approvalsQuery(w: OrdersWorkspace, page: number, size = 50) {
  return {
    queryKey: ordersKeys.approvals(w.page.businessId, page, size),
    queryFn: () =>
      fetchOrders(
        w.client,
        w.page.businessId,
        { status: 'pending_approval', limit: size, offset: page * size },
        w.page.timezone,
      ),
    refetchInterval: () => w.live.poll(POLL_INTERVALS.lists),
    refetchOnWindowFocus: true,
  };
}

export const openOrders = (orders: readonly OrderView[] | undefined) =>
  (orders ?? []).filter((o) => o.status !== 'pending_approval');

/**
 * Refetch every live orders view after an event (ORD-FR-17). History is a
 * query over the past and doesn't follow events, except the Completed tab
 * (completion-time lists), which does.
 */
export function refreshLive(queryClient: QueryClient, businessId: string): void {
  void queryClient.invalidateQueries({
    queryKey: ordersKeys.all(businessId),
    predicate: (q) => {
      const kind = q.queryKey[3];
      if (kind === 'list' || kind === 'summary') {
        // Today's figures on the overview follow events; past ranges don't.
        if (q.queryKey[5] === 'day') return true;
        const f = q.queryKey[4] as { by?: string } | undefined;
        return f?.by === 'completed';
      }
      return true;
    },
  });
}

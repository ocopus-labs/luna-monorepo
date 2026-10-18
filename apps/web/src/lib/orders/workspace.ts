import {
  batchAffectsApprovals,
  fetchActiveOrders,
  fetchOrderCounts,
  fetchOrders,
  invalidateLive,
  ordersKeys,
  type OrderCounts,
  type OrderEventBatch,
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
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchActiveOrders(w.client, w.page.businessId, { signal }),
    refetchInterval: () => w.live.poll(POLL_INTERVALS.lists),
    refetchOnWindowFocus: true,
  };
}

/** Approval queue page (ORD-FR-46): every `pending_approval` order, any source, paged with `total`. */
export function approvalsQuery(w: OrdersWorkspace, page: number, size = 50) {
  return {
    queryKey: ordersKeys.approvals(w.page.businessId, page, size),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrders(
        w.client,
        w.page.businessId,
        { status: 'pending_approval', limit: size, offset: page * size },
        w.page.timezone,
        { signal },
      ),
    refetchInterval: () => w.live.poll(POLL_INTERVALS.lists),
    refetchOnWindowFocus: true,
  };
}

/**
 * The Orders badges in one call (perf PR 2's `GET …/orders/counts`): the
 * waiting-approval count behind the nav badge, the Approval tab and the
 * Overview tile, and (MANAGER+) the offline review count. One key, so the
 * shell's alerts and the Orders pages share one request (perf-plan §2.3).
 */
export function countsQuery(client: PolicyClient, businessId: string) {
  return {
    queryKey: ordersKeys.counts(businessId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrderCounts(client, businessId, { signal }),
  };
}

export const openOrders = (orders: readonly OrderView[] | undefined) =>
  (orders ?? []).filter((o) => o.status !== 'pending_approval');

/** Approval views: the queue pages and the shared counts. */
const approvalKind = (kind: unknown) => kind === 'approvals' || kind === 'counts';

/**
 * Which orders views an event (or a write on this screen) refreshes
 * (ORD-FR-17). History is a query over the past and doesn't follow events,
 * except the Completed tab (completion-time lists), which does; yesterday's
 * summary is keyed `'past'` and never does. The approval queue and counts
 * follow only events that can move them (`batchAffectsApprovals`).
 */
export function liveOrdersPredicate(
  batch: OrderEventBatch | undefined,
  waiting: number | null,
): (queryKey: readonly unknown[]) => boolean {
  const approvalsToo = batchAffectsApprovals(batch, waiting);
  return (key) => {
    const kind = key[3];
    if (key[key.length - 1] === 'past') return false;
    if (approvalKind(kind)) return approvalsToo;
    if (kind === 'list' || kind === 'summary') {
      // Today's figures on the overview follow events; past ranges don't.
      if (key[5] === 'day') return true;
      const f = key[4] as { by?: string } | undefined;
      return f?.by === 'completed';
    }
    return true;
  };
}

/**
 * Refetch the live orders views after an event batch, or after a write on
 * this screen (no batch: everything live). A fetch already reading the
 * change is reused, never cancelled and resent (`invalidateLive`).
 */
export function refreshLive(
  queryClient: QueryClient,
  businessId: string,
  batch?: OrderEventBatch,
): Promise<void> {
  const waiting =
    queryClient.getQueryData<OrderCounts>(ordersKeys.counts(businessId))?.pendingApproval ?? null;
  const keep = liveOrdersPredicate(batch, waiting);
  return invalidateLive(
    queryClient,
    { queryKey: ordersKeys.all(businessId), predicate: (q) => keep(q.queryKey) },
    batch?.since ?? Date.now(),
  );
}

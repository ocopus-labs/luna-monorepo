<script lang="ts">
  import {
    dateKey,
    fetchOrders,
    formatTime,
    ordersKeys,
    toPresentedError,
    type OrderListFilters,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, EmptyState, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { m } from '@ocopus/i18n/messages';
  import { paymentStatusLabel } from '$lib/i18n/labels';
  import { browserStaffClient } from '$lib/session/staff';
  import { money } from './money';

  /**
   * CQ-14 (V-9): the till's "Today's bills": bills paid and closed today
   * (business day, newest first), each with its own amount only. No day
   * total, count of takings or anything that adds bills up: STAFF never see
   * totals. Each bill opens its order page (reprint) or, where the caller
   * may make returns, starts a return from it.
   */
  interface Props {
    businessId: string;
    tenant: string;
    timezone: string;
    /** Start a return from this bill; null = the caller can't make returns here. */
    onReturn?: ((orderId: string) => void) | null;
  }
  let { businessId, tenant, timezone, onReturn = null }: Props = $props();

  const PAGE = 50;
  /** The orders list serves at most 100 rows a call. */
  const MAX = 100;
  const client = browserStaffClient();
  let limit = $state(PAGE);
  const filters = $derived.by<OrderListFilters>(() => {
    const today = dateKey(new Date(), { timeZone: timezone });
    return { status: 'completed', by: 'completed', from: today, to: today, limit, offset: 0 };
  });
  const bills = createQuery(() => ({
    queryKey: ordersKeys.list(businessId, filters),
    queryFn: ({ signal }) => fetchOrders(client, businessId, filters, timezone, { signal }),
    staleTime: 15_000,
  }));
  const list = $derived(bills.data?.orders ?? []);
  const hasMore = $derived(limit < MAX && (bills.data?.total ?? 0) > list.length);
</script>

{#if bills.isError && !bills.data}
  <div class="p-6">
    <ErrorState
      level={3}
      title={m.pos_bills_load_failed()}
      message={toPresentedError(bills.error).message}
      onRetry={() => bills.refetch()}
      class="items-start text-left"
    />
  </div>
{:else if bills.isPending}
  <div class="flex flex-col divide-y" aria-busy="true">
    <span class="sr-only">{m.pos_bills_loading()}</span>
    {#each Array.from({ length: 5 }, (_, i) => i) as i (i)}
      <div class="flex h-18 items-center gap-4 px-6">
        <Skeleton class="h-5 w-28" /><Skeleton class="h-4 w-16" /><Skeleton
          class="ml-auto h-5 w-20"
        />
      </div>
    {/each}
  </div>
{:else if list.length === 0}
  <div class="p-6">
    <EmptyState
      align="start"
      icon="orders"
      level={3}
      title={m.pos_bills_empty_title()}
      description={m.pos_bills_empty_body()}
    />
  </div>
{:else}
  <ul class="flex flex-col divide-y" aria-label={m.pos_bills_list()} data-todays-bills>
    {#each list as o (o.id)}
      <li class="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6" data-bill>
        <span class="flex min-w-0 flex-1 flex-col">
          <span class="truncate font-mono text-[0.9375rem] font-semibold text-foreground"
            >{o.invoiceNumber ?? o.orderNumber}</span
          >
          <span class="text-[0.8125rem] text-muted-foreground tabular-nums"
            >{formatTime(o.completedAt ?? o.createdAt, { timeZone: timezone })}</span
          >
        </span>
        {#if o.paymentStatus === 'refunded' || o.paymentStatus === 'partially_refunded'}
          <Badge tone="warning">{paymentStatusLabel(o.paymentStatus)}</Badge>
        {/if}
        <span
          class="w-24 text-right text-[0.9375rem] font-semibold text-foreground tabular-nums"
          data-bill-amount>{money(o.pricing.totalMinor, o.currency)}</span
        >
        <span class="flex items-center gap-1">
          {#if onReturn && o.paymentStatus !== 'refunded'}
            <Button
              variant="outline"
              class="h-12"
              onclick={() => onReturn(o.id)}
              aria-label={m.pos_bills_return_for({ number: o.invoiceNumber ?? o.orderNumber })}
              ><Icon name="refund" size={20} />{m.pos_bills_return()}</Button
            >
          {/if}
          <Button
            variant="outline"
            class="h-12"
            onclick={() => goto(`${tenant}/orders/${o.id}`)}
            aria-label={m.pos_bills_open_for({ number: o.invoiceNumber ?? o.orderNumber })}
            >{m.common_view()}</Button
          >
        </span>
      </li>
    {/each}
  </ul>
  {#if hasMore}
    <div class="px-4 py-3 sm:px-6">
      <Button
        variant="ghost"
        class="h-12"
        disabled={bills.isFetching}
        onclick={() => (limit = Math.min(MAX, limit + PAGE))}>{m.pos_bills_more()}</Button
      >
    </div>
  {/if}
{/if}

<script lang="ts">
  import {
    fetchReturns,
    returnsKeys,
    toPresentedError,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { dateTimeLabel } from '$lib/orders/format';
  import ReturnSheet from './ReturnSheet.svelte';
  import { apiMoney, settlementLabel, settlementTone } from './format';

  /**
   * Returns on one bill (ORD-4/5), on the order page: what came back so far
   * (each linking to its return) and "Return items" while the bill can still
   * take one. MANAGER+ only (the routes' roles); the page renders this only
   * for them.
   */
  interface Props {
    businessId: string;
    businessName: string;
    orderId: string;
    client: PolicyClient;
    tenant: string;
    timezone: string;
    /** Completed and paid (or partly refunded): a return can be made. */
    returnable: boolean;
    canCreate: boolean;
    canSell: boolean;
    onChanged: () => void;
  }
  let {
    businessId,
    businessName,
    orderId,
    client,
    tenant,
    timezone,
    returnable,
    canCreate,
    canSell,
    onChanged,
  }: Props = $props();

  const list = createQuery(() => ({
    queryKey: returnsKeys.list(businessId, orderId),
    queryFn: () => fetchReturns(client, businessId, orderId),
    staleTime: 0,
  }));
  let open = $state(false);
  const uid = $props.id();
</script>

{#if returnable || (list.data && list.data.length > 0)}
  <section aria-labelledby="{uid}-h" class="flex flex-col gap-3" data-order-returns>
    <div class="flex items-center justify-between gap-3 border-b pb-3">
      <h2 id="{uid}-h" class="text-base font-semibold text-foreground">
        {m.orders_ret_section()}
      </h2>
      {#if returnable && canCreate}
        <Button variant="outline" size="md" onclick={() => (open = true)} data-return-open>
          <Icon name="refund" />{m.orders_ret_return_items()}
        </Button>
      {/if}
    </div>
    {#if list.isPending}
      <ul class="flex flex-col divide-y" aria-busy="true">
        {#each [0, 1] as i (i)}
          <li class="flex min-h-12 items-center justify-between gap-3 py-2">
            <span class="flex items-center gap-2"
              ><Skeleton class="h-5 w-16 rounded-full" /><Skeleton class="h-4 w-40" /></span
            >
            <Skeleton class="h-4 w-16" />
          </li>
        {/each}
      </ul>
    {:else if list.isError}
      <ErrorState
        level={3}
        title={m.orders_ret_list_failed()}
        message={toPresentedError(list.error).message}
        onRetry={() => list.refetch()}
        class="items-start text-left"
      />
    {:else if list.data.length === 0}
      <p class="text-sm text-muted-foreground">{m.orders_ret_none_on_bill()}</p>
    {:else}
      <ul class="flex flex-col divide-y text-sm">
        {#each list.data as r (r.id)}
          <li>
            <a
              href="{tenant}/orders/returns/{r.id}"
              class="flex min-h-12 items-center justify-between gap-3 py-2 hover:bg-muted/50"
            >
              <span class="flex min-w-0 items-center gap-2">
                <Badge tone={settlementTone(r.settlement)}>{settlementLabel(r.settlement)}</Badge>
                <span class="truncate text-muted-foreground"
                  >{m.orders_ret_units({
                    count: r.lines.reduce((s, l) => s + l.quantity, 0),
                  })} · {dateTimeLabel(r.createdAt, timezone)}</span
                >
              </span>
              <span class="flex items-center gap-1 font-medium text-foreground tabular-nums">
                {apiMoney(r.totalValue, r.currency)}<Icon
                  name="chevron-right"
                  class="size-4 text-muted-foreground"
                />
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
{/if}

{#if canCreate}
  <ReturnSheet
    bind:open
    {businessId}
    {businessName}
    {client}
    {tenant}
    {timezone}
    {orderId}
    {canSell}
    onDone={() => {
      void list.refetch();
      onChanged();
    }}
  />
{/if}

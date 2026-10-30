<script lang="ts">
  import {
    alterationKeys,
    fetchAlterations,
    toPresentedError,
    type AlterationTicket,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { offlineState } from '$lib/offline/status.svelte';
  import AlterationDialog from './AlterationDialog.svelte';
  import { alterationStatusLabel, alterationStatusTone, dueChip, workLabel } from './format';

  /**
   * RX-49: an order's alteration tickets (the garments from this bill, or
   * this bill being a ticket's charge), each linking to the board, and
   * "Add alteration" for an item on it. No amounts here.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    businessName: string;
    timezone: string;
    tenant: string;
    order: {
      readonly id: string;
      readonly status: string;
      readonly customerId?: string | null;
      readonly lines: readonly {
        readonly id?: string;
        readonly name: string;
        readonly menuItemId?: string | null;
        readonly cancelled?: boolean;
      }[];
    };
    serviceItems: readonly { id: string; name: string; priceLabel: string }[];
    canCreate: boolean;
  }
  let {
    client,
    businessId,
    businessName,
    timezone,
    tenant,
    order,
    serviceItems,
    canCreate,
  }: Props = $props();

  const q = createQuery(() => ({
    queryKey: alterationKeys.list(businessId, { orderId: order.id }),
    queryFn: () => fetchAlterations(client, businessId, { orderId: order.id }),
  }));
  const tickets = $derived<readonly AlterationTicket[]>(q.data?.tickets ?? []);
  const addable = $derived(
    canCreate &&
      !offlineState.active &&
      !['cancelled', 'refunded'].includes(order.status) &&
      order.lines.some((l) => !!l.id && !l.cancelled),
  );
  let addOpen = $state(false);
</script>

<section aria-labelledby="alterations-h" class="flex flex-col gap-3 text-sm" data-order-alterations>
  <div class="flex items-baseline justify-between gap-4 border-b pb-3">
    <h2 id="alterations-h" class="text-base font-semibold text-foreground">
      {m.orders_alt_order_section()}
    </h2>
    {#if addable}
      <Button variant="ghost" size="sm" onclick={() => (addOpen = true)} data-order-add-alteration
        ><Icon name="plus" />{m.orders_alt_add()}</Button
      >
    {/if}
  </div>
  {#if q.isPending}
    <ul class="flex flex-col divide-y" aria-busy="true">
      {#each [0, 1] as i (i)}
        <li class="flex min-h-12 items-center justify-between gap-3 py-2">
          <span class="flex flex-col gap-1"
            ><Skeleton class="h-4 w-40" /><Skeleton class="h-3 w-24" /></span
          >
          <Skeleton class="h-5 w-20 rounded-full" />
        </li>
      {/each}
    </ul>
  {:else if q.isError}
    <ErrorState
      level={3}
      title={m.orders_alt_list_failed()}
      message={toPresentedError(q.error).message}
      onRetry={() => q.refetch()}
      class="items-start text-left"
    />
  {:else if tickets.length === 0}
    <p class="text-muted-foreground">{m.orders_alt_order_none()}</p>
  {:else}
    <ul class="divide-y">
      {#each tickets as t (t.id)}
        {@const chip = t.dueBucket ? dueChip(t) : null}
        <li>
          <Button
            variant="ghost"
            href={`${tenant}/alterations?ticket=${encodeURIComponent(t.id)}`}
            class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal whitespace-normal"
          >
            <span class="flex min-w-0 flex-col gap-0.5">
              <!-- UI-4d: wraps, never cut: the ticket number is a figure. -->
              <span class="font-medium break-words text-foreground tabular-nums"
                >{t.number} · {t.itemName}</span
              >
              <span class="truncate text-xs text-muted-foreground"
                >{t.work.map(workLabel).join(', ')}</span
              >
            </span>
            <span class="flex shrink-0 items-center gap-2">
              {#if chip}<Badge tone={chip.tone}>{chip.label}</Badge>{/if}
              <Badge tone={alterationStatusTone(t.status)}>{alterationStatusLabel(t.status)}</Badge>
            </span>
          </Button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

{#if canCreate}
  <AlterationDialog
    bind:open={addOpen}
    {client}
    {businessId}
    {businessName}
    {timezone}
    {tenant}
    {order}
    {serviceItems}
  />
{/if}

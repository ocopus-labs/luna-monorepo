<script lang="ts">
  import {
    fetchStockElsewhere,
    toPresentedError,
    transferKeys,
    type PolicyClient,
    type StockElsewhereRef,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, Icon, Popover, Skeleton, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { outletKindLabel, qtyWithUnit, sortElsewhere } from './transfers';

  /**
   * "Other branches" (RX-10, retail-plan §2.4): one product's on-hand at the
   * sibling outlets the server allows (same entity, on coverage), read only
   * when the popover opens. Quantities only: no cost or value is ever in
   * the answer. An outlet on another GSTIN is listed but marked: stock can't
   * move to it by challan. Used on the item sheet and each variant cell.
   */
  interface Props {
    client: PolicyClient;
    businessId: string;
    target: StockElsewhereRef;
    /** What it is, for the trigger's accessible name ("Linen kurta · M"). */
    name: string;
    /** A compact trigger (the variant grid cell). */
    compact?: boolean;
    class?: string;
  }
  let { client, businessId, target, name, compact = false, class: className }: Props = $props();

  let open = $state(false);
  const query = createQuery(() => ({
    queryKey: transferKeys.elsewhere(businessId, target),
    queryFn: () => fetchStockElsewhere(client, businessId, target),
    enabled: open,
    staleTime: 30_000,
  }));
  const outlets = $derived(query.data ? sortElsewhere(query.data.outlets) : []);
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="link"
        size="sm"
        class={cn(
          'h-auto min-h-11 justify-start gap-1 px-0 text-muted-foreground',
          compact && 'min-h-6 py-1 text-xs after:-inset-y-2.5',
          className,
        )}
        aria-label={m.inv_tr_elsewhere_of({ name })}
        data-stock-elsewhere
      >
        <Icon name="branch" size={16} />{m.inv_tr_elsewhere()}
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content
    align="start"
    sideOffset={6}
    aria-label={m.inv_tr_elsewhere_of({ name })}
    class="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 p-4"
  >
    <div class="flex flex-col gap-0.5">
      <p class="text-sm font-semibold text-foreground">{m.inv_tr_elsewhere()}</p>
      <p class="truncate text-xs text-muted-foreground">{name}</p>
    </div>
    {#if query.isPending}
      <ul class="flex flex-col divide-y" aria-busy="true" aria-label={m.inv_tr_elsewhere_loading()}>
        {#each [0, 1, 2] as i (i)}
          <li class="flex items-center justify-between gap-3 py-2.5">
            <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-12" />
          </li>
        {/each}
      </ul>
    {:else if query.isError}
      <div class="flex flex-col gap-2">
        <p class="text-sm text-destructive" role="alert">{toPresentedError(query.error).message}</p>
        <Button
          size="sm"
          variant="outline"
          class="self-start"
          loading={query.isFetching}
          onclick={() => query.refetch()}>{m.common_retry()}</Button
        >
      </div>
    {:else if outlets.length === 0}
      <p class="text-sm text-muted-foreground">{m.inv_tr_elsewhere_none()}</p>
    {:else}
      <ul class="flex flex-col divide-y" data-elsewhere-list>
        {#each outlets as o (o.id)}
          <li class="flex items-start justify-between gap-3 py-2.5">
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="truncate text-sm text-foreground">{o.name}</span>
              <span class="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {#if o.kind === 'warehouse'}<Badge tone="neutral">{outletKindLabel(o.kind)}</Badge
                  >{/if}
                {#if !o.transferable}<span>{m.inv_tr_elsewhere_needs_gstin()}</span
                  >{:else if o.byInvoice}<span>{m.inv_tr_elsewhere_by_invoice()}</span>{/if}
              </span>
            </span>
            <span
              class={cn(
                'shrink-0 text-sm tabular-nums',
                o.onHand === null || Number(o.onHand) <= 0
                  ? 'text-muted-foreground'
                  : 'font-medium text-foreground',
              )}
            >
              {o.onHand === null
                ? m.inv_tr_elsewhere_not_stocked()
                : qtyWithUnit(o.onHand, o.baseUnit ?? 'pc')}
            </span>
          </li>
        {/each}
      </ul>
    {/if}
  </Popover.Content>
</Popover.Root>

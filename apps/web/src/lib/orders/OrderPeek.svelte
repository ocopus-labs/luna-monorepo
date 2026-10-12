<script lang="ts">
  import AppOrderChip from './AppOrderChip.svelte';
  import {
    fetchOrder,
    ordersKeys,
    toPresentedError,
    type OrderView,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, ErrorState, Icon, Sheet, Skeleton, StatusBadge } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import AgeText from './AgeText.svelte';
  import {
    itemStatus,
    orderStatus,
    paymentStatus,
    placeLabel,
    shortNumber,
    timeLabel,
  } from './format';
  import OrderVerb from './OrderVerb.svelte';

  /**
   * The order at a glance beside Open orders (ORD-FR-78, brief §5): at 1280 px
   * and wider a row opens here instead of leaving the list. Lines with their
   * kitchen state, the bill and what's due, the one legal next step and Take
   * payment; "Open order" goes to the full page for anything else.
   */
  interface Props {
    open: boolean;
    orderId: string | null;
    /** The list's copy, shown at once while the fresh read loads. */
    initial: OrderView | null;
    businessId: string;
    client: PolicyClient;
    tenant: string;
    timezone: string;
    now: number;
    canAct: boolean;
    onTakePayment?: (order: OrderView) => void;
    onChanged: () => void;
    onOpenChange: (open: boolean) => void;
  }
  let {
    open,
    orderId,
    initial,
    businessId,
    client,
    tenant,
    timezone,
    now,
    canAct,
    onTakePayment,
    onChanged,
    onOpenChange,
  }: Props = $props();

  const q = createQuery(() => ({
    queryKey: ordersKeys.order(businessId, orderId ?? '-'),
    queryFn: () => fetchOrder(client, businessId, orderId!),
    enabled: open && !!orderId,
  }));
  const order = $derived(q.data ?? (initial?.id === orderId ? initial : null));
</script>

<Sheet.Root {open} {onOpenChange}>
  <Sheet.Content
    side="right"
    class="flex w-[28rem] max-w-full flex-col gap-0 p-0"
    closeLabel="Close order"
  >
    {#if order}
      {@const status = orderStatus(order.status)}
      {@const pay = paymentStatus(order.paymentStatus)}
      <Sheet.Header class="gap-2 border-b px-6 pt-6 pr-14 pb-4">
        <Sheet.Title class="text-[1.5rem] leading-8 font-semibold tracking-tight">
          Order <span class="tabular-nums">{shortNumber(order)}</span>
        </Sheet.Title>
        <Sheet.Description class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem]">
          <span>{placeLabel(order)}</span><span aria-hidden="true">·</span>
          {#if order.channel}<AppOrderChip
              channel={order.channel}
              externalOrderId={order.externalOrderId}
              size="sm"
            /><span aria-hidden="true">·</span>{/if}
          <span>Placed {timeLabel(order.createdAt, timezone)}</span><span aria-hidden="true">·</span
          >
          <AgeText from={order.createdAt} target={order.targetAt} {now} />
        </Sheet.Description>
        <div class="flex flex-wrap gap-2">
          <StatusBadge
            tone={status.tone === 'primary' ? 'info' : status.tone}
            label={status.label}
          />
          <StatusBadge tone={pay.tone === 'primary' ? 'info' : pay.tone} label={pay.label} />
        </div>
      </Sheet.Header>

      <div class="min-h-0 flex-1 overflow-y-auto px-6 py-4">
        <ul class="flex flex-col divide-y" aria-label="Items">
          {#each order.lines as line (line.id)}
            {@const st = itemStatus(line.status)}
            <li
              class={[
                'flex items-start justify-between gap-4 py-3',
                line.status === 'cancelled' && 'opacity-60',
              ]}
            >
              <span class="flex min-w-0 gap-3">
                <span class="w-6 shrink-0 font-semibold tabular-nums">{line.quantity}</span>
                <span class="flex min-w-0 flex-col">
                  <span
                    class={[
                      'font-medium text-foreground',
                      line.status === 'cancelled' && 'line-through',
                    ]}>{line.name}</span
                  >
                  {#if line.options.length > 0}<span class="text-[0.8125rem] text-muted-foreground"
                      >{line.options.join(' · ')}</span
                    >{/if}
                  {#if line.notes}
                    <span
                      class="flex items-center gap-1.5 text-[0.8125rem] font-medium text-warning"
                      ><Icon name="note" class="size-3.5" />{line.notes}</span
                    >
                  {/if}
                </span>
              </span>
              <span class="flex shrink-0 flex-col items-end gap-0.5">
                <span class="text-sm text-muted-foreground tabular-nums"
                  >{money(line.totalMinor, order.currency)}</span
                >
                <span class="text-[0.8125rem] text-muted-foreground">{st.label}</span>
              </span>
            </li>
          {/each}
        </ul>
        <p class="mt-2 flex items-baseline justify-between border-t border-dashed pt-3">
          <span class="font-semibold text-foreground">Total</span>
          <span class="text-lg font-semibold tabular-nums"
            >{money(order.pricing.totalMinor, order.currency)}</span
          >
        </p>
        {#if order.balanceDueMinor > 0n}
          <p class="mt-1 flex items-baseline justify-between text-sm text-muted-foreground">
            <span>Due</span><span class="font-medium text-foreground tabular-nums"
              >{money(order.balanceDueMinor, order.currency)}</span
            >
          </p>
        {/if}
        {#if q.isError}
          <ErrorState
            level={3}
            title="Couldn't refresh this order"
            message={toPresentedError(q.error).message}
            onRetry={() => q.refetch()}
            class="mt-4 items-start text-left"
          />
        {/if}
      </div>

      <footer class="flex flex-wrap items-center gap-2 border-t px-6 py-4">
        <Button variant="outline" size="touch" href="{tenant}/orders/{order.id}"
          >Open order<Icon name="arrow-right" /></Button
        >
        <span class="ml-auto flex items-center gap-2">
          {#if onTakePayment && order.balanceDueMinor > 0n && order.status !== 'cancelled'}
            <Button
              variant={canAct ? 'outline' : 'primary'}
              size="touch"
              onclick={() => onTakePayment?.(order)}>Take payment</Button
            >
          {/if}
          {#if canAct}
            <OrderVerb {order} {businessId} {client} {onChanged} {onTakePayment} size="touch" />
          {/if}
        </span>
      </footer>
    {:else}
      <Sheet.Title class="sr-only">Order</Sheet.Title>
      <div class="flex flex-col gap-3 p-6" aria-busy="true">
        <Skeleton class="h-8 w-40" /><Skeleton class="h-4 w-64" />
        {#each [0, 1, 2, 3] as i (i)}<Skeleton class="h-10 w-full" />{/each}
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>

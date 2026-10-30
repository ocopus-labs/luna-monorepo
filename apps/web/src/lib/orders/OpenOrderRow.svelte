<script lang="ts">
  import AppOrderChip from './AppOrderChip.svelte';
  import type { OrderView, PolicyClient } from '@ocopus/client-core';
  import { Badge } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import AgeText from './AgeText.svelte';
  import { itemsSummary, paymentStatus, placeLabel, shortNumber, sourceLabel } from './format';
  import OrderVerb from './OrderVerb.svelte';
  import Readiness from './Readiness.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * An open order as a stacked row (orders-kds-brief §5.2, the Overview live
   * queue): number and place with the age at the right; the items and the
   * kitchen progress; the payment state and the verb at the thumb edge.
   * Plain row on the page surface, hairline between rows, never a card.
   */
  interface Props {
    order: OrderView;
    href: string;
    now: number;
    businessId: string;
    client: PolicyClient;
    canAct: boolean;
    onChanged: () => void;
    onTakePayment?: (o: OrderView) => void;
  }
  let { order, href, now, businessId, client, canAct, onChanged, onTakePayment }: Props = $props();
  const pay = $derived(paymentStatus(order.paymentStatus));
  const source = $derived(sourceLabel(order));
</script>

<!-- Phone: three rows. From md: who and what on the left, kitchen and age on the right. -->
<div class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-3">
  <a
    {href}
    class="flex min-h-10 min-w-0 items-center gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
  >
    <span
      class="text-[1.0625rem] leading-6 font-semibold tracking-tight text-foreground tabular-nums hover:underline"
      >{shortNumber(order)}</span
    >
    <span class="truncate text-sm text-muted-foreground">{placeLabel(order)}</span>
    {#if source}<Badge tone="info" class="h-5 px-1.5">{source}</Badge>{/if}
    {#if order.channel}<AppOrderChip
        channel={order.channel}
        externalOrderId={order.externalOrderId}
        size="sm"
        class="self-center"
      />{/if}
  </a>
  <AgeText from={order.createdAt} target={order.targetAt} {now} class="justify-self-end" />
  <span class="min-w-0 truncate text-[0.8125rem] text-muted-foreground">{itemsSummary(order)}</span>
  <Readiness {order} class="justify-self-end" />
  <span class="text-[0.8125rem] text-muted-foreground">
    {pay.label}{#if order.balanceDueMinor > 0n}<span class="mx-1" aria-hidden="true">·</span><span
        class="font-medium text-foreground tabular-nums"
        >{m.orders_amount_due({ amount: money(order.balanceDueMinor, order.currency) })}</span
      >{/if}
  </span>
  <span class="flex min-h-11 items-center justify-self-end">
    {#if canAct}
      <OrderVerb {order} {businessId} {client} {onChanged} {onTakePayment} size="md" />
    {/if}
  </span>
</div>

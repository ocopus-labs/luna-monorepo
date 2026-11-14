<script lang="ts">
  import {
    fetchRefunds,
    ordersKeys,
    refundState,
    type PaymentView,
    type PolicyClient,
    type RefundState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, Icon, Skeleton } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import { tenderLabel } from '$lib/pos/tenders';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One payment still holding money, in the cancel dialog's "refund first"
   * list (CQ-5, A-6): what is left on it and a Refund button that opens the
   * refund for exactly this payment. The refund state comes from the same
   * refunds read as the payment's row (shared cache), so a pending gateway
   * refund blocks the button here too.
   */
  interface Props {
    payment: PaymentView;
    businessId: string;
    client: PolicyClient;
    canRefund: boolean;
    onRefund: (payment: PaymentView, state: RefundState) => void;
  }
  let { payment, businessId, client, canRefund, onRefund }: Props = $props();

  const refunds = createQuery(() => ({
    queryKey: ordersKeys.refunds(businessId, payment.id),
    queryFn: () => fetchRefunds(client, businessId, payment.id, payment.currency),
  }));
  const state = $derived(refunds.data ? refundState(payment, refunds.data) : null);
  const left = $derived(state?.remainingMinor ?? payment.amountMinor);
</script>

<li class="flex min-h-12 items-center justify-between gap-3 py-2" data-refund-first-row>
  <span class="flex min-w-0 flex-col">
    <span class="text-sm font-medium text-foreground">{tenderLabel(payment.method)}</span>
    <span class="text-[0.8125rem] text-muted-foreground tabular-nums"
      >{money(payment.amountMinor, payment.currency)}</span
    >
  </span>
  {#if refunds.isPending}
    <Skeleton class="h-9 w-28" />
  {:else if state?.pending}
    <span class="flex items-center gap-1.5 text-[0.8125rem] font-medium text-warning">
      <Icon name="pending" class="size-4" />{m.orders_refund_pending_gateway()}
    </span>
  {:else if canRefund}
    <Button
      variant="outline"
      size="sm"
      disabled={!state?.refundable}
      onclick={() => state && onRefund(payment, state)}
      >{m.orders_refund_amount_button({ amount: money(left, payment.currency) })}</Button
    >
  {:else}
    <span class="text-[0.8125rem] text-muted-foreground">{m.orders_refund_ask_manager()}</span>
  {/if}
</li>

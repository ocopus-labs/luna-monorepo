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
  import { Button, DropdownMenu, Icon, IconButton, Skeleton, cn } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import { tenderLabel } from '$lib/pos/tenders';
  import { timeLabel } from '../format';
  import { m } from '@ocopus/i18n/messages';
  import { paymentStatusLabel, refundStatusLabel } from '$lib/i18n/labels';

  /**
   * One payment with its refunds nested under it (O01; ORD-FR-31, -33, -35).
   * The refund state comes from the payment's own refunds list, so a pending
   * gateway refund still shows after a reload and blocks another refund.
   */
  interface Props {
    payment: PaymentView;
    businessId: string;
    client: PolicyClient;
    timezone: string;
    canRefund: boolean;
    canVoid: boolean;
    onRefund: (payment: PaymentView, state: RefundState, suggested: bigint | null) => void;
    onVoid: (payment: PaymentView) => void;
    onReceipt?: (payment: PaymentView) => void;
  }
  let {
    payment,
    businessId,
    client,
    timezone,
    canRefund,
    canVoid,
    onRefund,
    onVoid,
    onReceipt,
  }: Props = $props();

  const settled = $derived(
    ['completed', 'partially_refunded', 'refunded'].includes(payment.status),
  );
  const refunds = createQuery(() => ({
    queryKey: ordersKeys.refunds(businessId, payment.id),
    queryFn: () => fetchRefunds(client, businessId, payment.id, payment.currency),
    enabled: settled,
  }));
  const state = $derived(refunds.data ? refundState(payment, refunds.data) : null);
  const statusText = $derived(paymentStatusLabel(payment.status));
  const pendingRefund = $derived(state?.pending ?? false);
</script>

<li class="flex flex-col gap-1.5 py-3">
  <div class="flex items-start gap-3">
    <span
      class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
    >
      <Icon
        name={payment.method === 'cash'
          ? 'cash'
          : payment.method === 'upi'
            ? 'qr'
            : payment.method === 'card'
              ? 'card'
              : 'payments'}
        class="size-4"
      />
    </span>
    <div class="flex min-w-0 flex-1 flex-col">
      <span class="flex items-baseline justify-between gap-3">
        <span class="text-sm font-medium text-foreground">{tenderLabel(payment.method)}</span>
        <span
          class={cn(
            'text-sm font-semibold tabular-nums',
            payment.status === 'cancelled' && 'text-muted-foreground line-through',
          )}>{money(payment.amountMinor, payment.currency)}</span
        >
      </span>
      <span class="text-[0.8125rem] text-muted-foreground">
        {timeLabel(payment.createdAt, timezone)} · {statusText}{payment.reference
          ? ` · ${m.orders_ref({ reference: payment.reference })}`
          : ''}{payment.actorName ? ` · ${payment.actorName}` : ''}
      </span>
    </div>
    {#if settled && (canRefund || canVoid || onReceipt)}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger>
          {#snippet child({ props })}
            <IconButton
              {...props}
              size="sm"
              class="size-10"
              label={m.orders_payment_more_for({ method: tenderLabel(payment.method) })}
              icon="more"
            />
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end">
          {#if canRefund && state?.refundable}
            <DropdownMenu.Item onSelect={() => state && onRefund(payment, state, null)}
              >{m.orders_refund()}</DropdownMenu.Item
            >
          {/if}
          {#if onReceipt}<DropdownMenu.Item onSelect={() => onReceipt?.(payment)}
              >{m.orders_view_receipt()}</DropdownMenu.Item
            >{/if}
          {#if canVoid}
            <DropdownMenu.Item onSelect={() => onVoid(payment)} class="text-destructive"
              >{m.orders_void_payment()}</DropdownMenu.Item
            >
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    {/if}
  </div>

  {#if refunds.isPending && settled}
    <Skeleton class="ml-11 h-4 w-48" />
  {:else if refunds.data && refunds.data.length > 0}
    <ul class="ml-11 flex flex-col gap-1 border-l pl-3">
      {#each refunds.data as r (r.id)}
        <li class="flex items-baseline justify-between gap-3 text-[0.8125rem]">
          <span class="min-w-0 text-muted-foreground">
            <span class="text-foreground">{m.orders_refund()}</span> · {tenderLabel(
              r.method === 'razorpay' || r.method === 'stripe' ? 'original' : r.method,
            )}
            · {timeLabel(r.at, timezone)}{r.actorName ? ` · ${r.actorName}` : ''}{r.reason
              ? ` · ${r.reason}`
              : ''}{#if r.creditNoteNumber}
              · {m.orders_credit_note()}
              <span class="text-foreground tabular-nums">{r.creditNoteNumber}</span>{/if}
            <span
              class={cn(
                'ml-1 font-medium',
                r.status === 'pending' && 'text-warning',
                r.status === 'failed' && 'text-destructive',
              )}>{refundStatusLabel(r.status)}</span
            >
          </span>
          <span
            class={cn(
              'whitespace-nowrap tabular-nums',
              r.status === 'failed' ? 'text-muted-foreground line-through' : 'text-foreground',
            )}>−{money(r.amountMinor, payment.currency)}</span
          >
        </li>
      {/each}
    </ul>
  {/if}

  {#if pendingRefund}
    <p class="ml-11 flex flex-wrap items-center gap-x-2 text-[0.8125rem] font-medium text-warning">
      <Icon name="pending" class="size-4" />{m.orders_refund_pending_gateway()}
      <Button variant="link" size="sm" class="h-auto px-0" onclick={() => refunds.refetch()}
        >{m.orders_check_again()}</Button
      >
    </p>
  {:else if payment.refundDueMinor && payment.refundDueMinor > 0n && canRefund && state?.refundable}
    <p class="ml-11 flex flex-wrap items-center gap-x-2 text-[0.8125rem] font-medium text-warning">
      <Icon name="warning" class="size-4" />{m.orders_refund_due({
        amount: money(payment.refundDueMinor, payment.currency),
      })}
      <Button
        variant="link"
        size="sm"
        class="h-auto px-0"
        onclick={() => state && onRefund(payment, state, payment.refundDueMinor)}
        >{m.orders_refund_now()}</Button
      >
    </p>
  {/if}
</li>

<script lang="ts">
  import {
    fetchPaymentRaw,
    fetchRefunds,
    financeKeys,
    ordersKeys,
    parsePayment,
    refundState,
    fromMinorUnits,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Icon, Sheet, Skeleton } from '@ocopus/ui';
  import RefundDialog from '$lib/orders/detail/RefundDialog.svelte';
  import { clock, methodLabel, minus, money, paymentStatus } from './format';
  import type { FinancePage } from './access';
  import { isOwner } from '$lib/tenant/shell-data';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { m } from '@ocopus/i18n/messages';

  /**
   * One payment (finance-brief §5.1): the amount and status, label/value
   * rows, its refunds from `GET …/payments/:id/refunds` (FIN-FR-13), the
   * receipt link, and Refund through the order page's dialog (MANAGER+, only
   * when the refund state says the payment can take one). A refund
   * invalidates the sheet, the list, the summary and the drawer.
   */
  interface Props {
    page: FinancePage;
    client: PolicyClient;
    paymentId: string | null;
    canRefund: boolean;
    onClose: () => void;
  }
  let { page: p, client, paymentId, canRefund, onClose }: Props = $props();

  const queryClient = useQueryClient();
  const open = $derived(!!paymentId);

  const payment = createQuery(() => ({
    queryKey: financeKeys.payment(p.businessId, paymentId ?? ''),
    queryFn: () => fetchPaymentRaw(client, p.businessId, paymentId!),
    enabled: !!paymentId,
  }));
  const view = $derived(payment.data ? parsePayment(payment.data, p.currency) : null);
  const refunds = createQuery(() => ({
    queryKey: ordersKeys.refunds(p.businessId, paymentId ?? ''),
    queryFn: () => fetchRefunds(client, p.businessId, paymentId!, view?.currency ?? p.currency),
    enabled: !!paymentId && !!view,
  }));
  const headroom = $derived(view && refunds.data ? refundState(view, refunds.data) : null);

  const raw = $derived((payment.data ?? {}) as Record<string, unknown>);
  const order = $derived((raw.order ?? null) as { id?: string; orderNumber?: string } | null);
  const processor = $derived((raw.processor ?? null) as { name?: string | null } | null);
  const status = $derived(
    view
      ? paymentStatus(view.status, (view.idempotencyKey ?? '').startsWith('self-report:'))
      : null,
  );
  const failed = $derived(view?.status === 'failed' || view?.status === 'cancelled');

  let refundOpen = $state(false);

  async function refreshAfterRefund() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: financeKeys.payments(p.businessId) }),
      queryClient.invalidateQueries({ queryKey: financeKeys.drawer(p.businessId) }),
      queryClient.invalidateQueries({
        queryKey: ordersKeys.refunds(p.businessId, paymentId ?? ''),
      }),
    ]);
  }
</script>

<Sheet.Root
  {open}
  onOpenChange={(o) => {
    if (!o) onClose();
  }}
>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    {#if payment.isPending}
      <div class="flex flex-col gap-4 p-6" aria-busy="true">
        <Sheet.Title class="sr-only">{m.finance_payment_loading()}</Sheet.Title>
        <Skeleton class="h-9 w-40" /><Skeleton class="h-5 w-28" />
        {#each [0, 1, 2, 3, 4] as i (i)}<Skeleton class="h-5 w-full" />{/each}
      </div>
    {:else if payment.isError || !view}
      <div class="p-6">
        <Sheet.Title class="sr-only">{m.finance_payment_title()}</Sheet.Title>
        <ErrorState
          title={m.finance_payment_error()}
          message={payment.error?.message ?? ''}
          onRetry={() => payment.refetch()}
          class="items-start text-left"
        />
      </div>
    {:else}
      <header class="flex flex-col gap-2 border-b px-6 pt-6 pb-5">
        <Sheet.Description class="text-[0.8125rem] text-muted-foreground tabular-nums"
          >{view.paymentNumber}</Sheet.Description
        >
        <Sheet.Title class="text-[2rem] leading-10 font-semibold tracking-[-0.03em] tabular-nums">
          {money(fromMinorUnits(view.amountMinor, view.currency), view.currency)}
        </Sheet.Title>
        {#if status}<Badge tone={status.tone} class="self-start">{status.label}</Badge>{/if}
      </header>

      <div class="flex-1 overflow-y-auto">
        <dl class="divide-y px-6 text-[0.9375rem]">
          {#if order?.id}
            <div class="flex items-center justify-between gap-4 py-1">
              <dt class="text-muted-foreground">{m.finance_col_order()}</dt>
              <dd>
                <Button
                  variant="link"
                  href="{p.tenant}/orders/{order.id}"
                  class="h-auto min-h-11 px-0 font-medium">#{order.orderNumber}</Button
                >
              </dd>
            </div>
          {/if}
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-muted-foreground">{m.finance_payment_method()}</dt>
            <dd class="text-foreground">{methodLabel(view.method)}</dd>
          </div>
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-muted-foreground">{m.finance_payment_taken_by()}</dt>
            <dd class="text-foreground">{processor?.name ?? m.finance_payment_online()}</dd>
          </div>
          <div class="flex justify-between gap-4 py-3">
            <dt class="text-muted-foreground">{m.finance_col_time()}</dt>
            <dd class="text-foreground tabular-nums">{clock(view.createdAt, p.timezone)}</dd>
          </div>
          {#if view.gateway}
            <div class="flex justify-between gap-4 py-3">
              <dt class="text-muted-foreground">{m.finance_payment_gateway()}</dt>
              <dd class="text-foreground capitalize">{view.gateway}</dd>
            </div>
          {/if}
          {#if view.reference}
            <div class="flex justify-between gap-4 py-3">
              <dt class="text-muted-foreground">{m.finance_payment_reference()}</dt>
              <dd class="truncate text-foreground tabular-nums">{view.reference}</dd>
            </div>
          {/if}
        </dl>

        <section class="px-6 pt-6 pb-4" aria-labelledby="refunds-h">
          <h3 id="refunds-h" class="pb-2 text-[0.8125rem] font-medium text-muted-foreground">
            {m.finance_payment_refunds()}
          </h3>
          {#if refunds.isPending}
            <Skeleton class="h-10 w-full" />
          {:else if refunds.isError}
            <ErrorState
              level={3}
              title={m.finance_payment_refunds_error()}
              message={refunds.error.message}
              onRetry={() => refunds.refetch()}
              class="items-start text-left"
            />
          {:else if (refunds.data ?? []).length === 0}
            <p class="text-[0.875rem] text-muted-foreground">{m.finance_payment_no_refunds()}</p>
          {:else}
            <ul class="divide-y border-y">
              {#each refunds.data ?? [] as r (r.id)}
                <li class="flex flex-col gap-1 py-3">
                  <div class="flex items-baseline justify-between gap-3">
                    <span class="text-[0.9375rem] font-medium text-foreground tabular-nums">
                      {minus(Number(fromMinorUnits(r.amountMinor, view.currency)), view.currency)}
                    </span>
                    {#if r.status === 'pending'}
                      <Badge tone="warning"
                        ><Icon
                          name="pending"
                          size={16}
                        />{m.finance_refund_pending_gateway()}</Badge
                      >
                    {:else if r.status === 'failed'}
                      <Badge tone="destructive">{m.finance_pay_status_failed()}</Badge>
                    {:else}
                      <Badge tone="success">{m.finance_pay_status_completed()}</Badge>
                    {/if}
                  </div>
                  <p class="text-[0.8125rem] text-muted-foreground">
                    {methodLabel(r.method)} · {r.actorName
                      ? m.finance_timeline_at_by({ at: clock(r.at, p.timezone), name: r.actorName })
                      : clock(r.at, p.timezone)}{r.reason ? ` · ${r.reason}` : ''}
                  </p>
                  {#if r.creditNoteNumber}
                    <p class="text-[0.8125rem] text-muted-foreground">
                      <RichText
                        text={r.invoiceNumber
                          ? m.finance_refund_credit_note_invoice({
                              number: slot('n'),
                              invoice: r.invoiceNumber,
                            })
                          : m.finance_refund_credit_note({ number: slot('n') })}
                        >{#snippet part()}<span class="text-foreground tabular-nums"
                            >{r.creditNoteNumber}</span
                          >{/snippet}</RichText
                      >
                    </p>
                  {/if}
                  {#if r.status === 'pending'}
                    <p class="text-[0.8125rem] text-warning-soft-foreground">
                      {m.finance_refund_pending_note()}
                    </p>
                  {:else if r.status === 'failed' && r.failureReason}
                    <p class="text-[0.8125rem] text-destructive">
                      {m.finance_refund_failed_reason({ reason: r.failureReason })}
                    </p>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </section>
      </div>

      <footer class="flex flex-wrap items-center justify-end gap-2 border-t px-6 py-4">
        {#if failed}
          <span class="mr-auto text-[0.8125rem] text-muted-foreground"
            >{m.finance_payment_no_receipt()}</span
          >
        {:else if order?.id}
          <Button variant="outline" href="{p.tenant}/orders/{order.id}#receipt"
            ><Icon name="receipts" size={16} />{m.finance_payment_receipt()}</Button
          >
        {/if}
        {#if canRefund && headroom}
          {#if headroom.pending}
            <Button disabled
              ><Icon name="refund" size={16} />{m.finance_payment_refund_pending()}</Button
            >
          {:else if headroom.refundable}
            <Button onclick={() => (refundOpen = true)}
              ><Icon name="refund" size={16} />{m.finance_payment_refund()}</Button
            >
          {/if}
        {/if}
      </footer>

      {#if canRefund && headroom?.refundable}
        <RefundDialog
          bind:open={refundOpen}
          payment={view}
          remainingMinor={headroom.remainingMinor}
          businessId={p.businessId}
          {client}
          onDone={refreshAfterRefund}
          credentialsHref={isOwner(p.role) ? `${p.tenant}/settings/payments/credentials` : null}
        />
      {/if}
    {/if}
  </Sheet.Content>
</Sheet.Root>

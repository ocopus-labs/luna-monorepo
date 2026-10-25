<script lang="ts">
  import {
    ApiError,
    fetchReturn,
    fetchReturnCredit,
    returnsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Icon, Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { ordersPage } from '$lib/orders/access';
  import { dateTimeLabel } from '$lib/orders/format';
  import { printElement } from '$lib/pos/print';
  import { browserStaffClient } from '$lib/session/staff';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import CreditPanel from '$lib/returns/CreditPanel.svelte';
  import ReturnSlip from '$lib/returns/ReturnSlip.svelte';
  import {
    apiMoney,
    lineName,
    refundMethodLabel,
    settlementLabel,
    settlementTone,
  } from '$lib/returns/format';
  import type { PageProps } from './$types';

  /**
   * One return (ORD-4/5, MANAGER+): the bill it came from, the lines with
   * their server values, where the money went with each GST credit note,
   * and, for an exchange, the credit with what is left on it and its
   * spends. Reprint the slip from here.
   */
  let { data, params }: PageProps = $props();
  const o = $derived(ordersPage(data)!);
  const client = browserStaffClient();

  const q = createQuery(() => ({
    queryKey: returnsKeys.detail(o.businessId, params.returnId),
    queryFn: () => fetchReturn(client, o.businessId, params.returnId),
    enabled: o.access.returnsRead,
    staleTime: 0,
  }));
  const r = $derived(q.data ?? null);
  const creditQ = createQuery(() => ({
    queryKey: returnsKeys.credit(o.businessId, params.returnId),
    queryFn: () => fetchReturnCredit(client, o.businessId, params.returnId),
    enabled: o.access.returnsRead && !!r?.creditAmount,
    staleTime: 0,
  }));
  let slipRef = $state<HTMLElement | null>(null);
</script>

<svelte:head>
  <title>{m.orders_ret_detail_title()} · {o.businessName}</title>
</svelte:head>

<div class="flex flex-col gap-6 pb-24 lg:pb-0" data-return-detail>
  <a
    href="{o.tenant}/orders/returns"
    class="inline-flex w-fit items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    ><Icon name="arrow-left" class="size-4" />{m.orders_ret_back()}</a
  >

  {#if !o.access.returnsRead}
    <StateNotice
      icon="forbidden"
      title={m.orders_ret_forbidden_title()}
      body={m.orders_ret_forbidden_body()}
    />
  {:else if q.isPending}
    <div class="flex flex-col gap-3" aria-busy="true">
      <span class="sr-only">{m.common_loading()}</span>
      <Skeleton class="h-9 w-56" /><Skeleton class="h-4 w-80" />
      {#each [0, 1, 2] as i (i)}<Skeleton class="h-12 w-full" />{/each}
    </div>
  {:else if q.isError}
    {#if q.error instanceof ApiError && q.error.status === 404}
      <StateNotice
        icon="not-found"
        title={m.orders_ret_missing_title()}
        body={m.orders_ret_missing_body()}
        href="{o.tenant}/orders/returns"
        action={m.orders_ret_back()}
      />
    {:else}
      <ErrorState
        title={m.orders_ret_load_failed()}
        message={toPresentedError(q.error).message}
        onRetry={() => q.refetch()}
        class="items-start text-left"
      />
    {/if}
  {:else if r}
    <header class="flex flex-wrap items-end justify-between gap-4">
      <div class="flex flex-col gap-1">
        <h1
          class="flex flex-wrap items-center gap-3 text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.03em] text-foreground"
        >
          {m.orders_ret_detail_title()}
          <Badge tone={settlementTone(r.settlement)}>{settlementLabel(r.settlement)}</Badge>
        </h1>
        <p class="text-sm text-muted-foreground">
          {r.invoiceNumber
            ? m.orders_ret_bill_invoice({ invoice: r.invoiceNumber, number: r.orderNumber ?? '' })
            : m.orders_ret_bill_order({ number: r.orderNumber ?? '' })} · {dateTimeLabel(
            r.createdAt,
            o.timezone,
          )}
        </p>
      </div>
      <div class="flex flex-wrap gap-2">
        <Button variant="outline" size="touch" href="{o.tenant}/orders/{r.orderId}">
          <Icon name="receipts" />{m.orders_open_order()}
        </Button>
        <Button variant="outline" size="touch" onclick={() => printElement(slipRef)}>
          <Icon name="printer" />{m.orders_ret_print_slip()}
        </Button>
      </div>
    </header>

    <div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <section aria-labelledby="ret-lines-h" class="flex flex-col gap-3">
        <h2 id="ret-lines-h" class="border-b pb-3 text-base font-semibold text-foreground">
          {m.orders_ret_items()}
        </h2>
        <ul class="flex flex-col divide-y text-sm">
          {#each r.lines as l (l.id)}
            <li class="flex items-center justify-between gap-4 py-2.5">
              <span class="min-w-0">
                <span class="mr-2 font-semibold tabular-nums">{l.quantity}</span>{lineName(l.name)}
                <span class="block text-[0.8125rem] text-muted-foreground">
                  {m.orders_ret_line_of({ count: l.quantity, total: l.lineQuantity })} · {l.restock
                    ? m.orders_ret_restock_yes()
                    : m.orders_ret_restock_no()}
                </span>
              </span>
              <span class="tabular-nums">{apiMoney(l.totalValue, r.currency)}</span>
            </li>
          {/each}
        </ul>
        <dl class="grid grid-cols-[1fr_auto] gap-y-1 border-t pt-3 text-sm">
          <dt class="text-muted-foreground">{m.orders_ret_taxable()}</dt>
          <dd class="text-right tabular-nums">{apiMoney(r.taxableValue, r.currency)}</dd>
          <dt class="text-muted-foreground">{m.orders_ret_tax_included()}</dt>
          <dd class="text-right tabular-nums">{apiMoney(r.taxValue, r.currency)}</dd>
          <dt class="font-semibold text-foreground">{m.orders_ret_total()}</dt>
          <dd class="text-right font-semibold text-foreground tabular-nums" data-return-total>
            {apiMoney(r.totalValue, r.currency)}
          </dd>
        </dl>
        {#if r.reason}
          <p class="text-sm">
            <span class="text-muted-foreground">{m.common_reason()}:</span>
            {r.reason}
          </p>
        {/if}
      </section>

      <div class="flex flex-col gap-8">
        <section aria-labelledby="ret-money-h" class="flex flex-col gap-3">
          <h2 id="ret-money-h" class="border-b pb-3 text-base font-semibold text-foreground">
            {m.orders_ret_settlement()}
          </h2>
          <ul class="flex flex-col divide-y text-sm">
            {#each r.refunds as x (x.refundId)}
              <li class="flex flex-col gap-0.5 py-2">
                <span class="flex justify-between gap-3">
                  <span>{m.orders_ret_back_by({ method: refundMethodLabel(x.method) })}</span>
                  <span class="font-medium tabular-nums">{apiMoney(x.amount, r.currency)}</span>
                </span>
                {#if x.creditNoteNumber}
                  <span class="text-[0.8125rem] text-muted-foreground"
                    >{m.orders_ret_credit_note()}
                    <span class="font-mono text-foreground" data-credit-note
                      >{x.creditNoteNumber}</span
                    ></span
                  >
                {/if}
              </li>
            {/each}
          </ul>
        </section>

        {#if r.creditAmount}
          <section aria-labelledby="ret-credit-h" class="flex flex-col gap-3">
            <h2 id="ret-credit-h" class="text-base font-semibold text-foreground">
              {m.orders_ret_credit_title()}
            </h2>
            <CreditPanel
              creditId={r.id}
              amount={creditQ.data?.creditAmount ?? r.creditAmount}
              balance={creditQ.data?.creditBalance ?? r.creditBalance}
              currency={r.currency}
              expiresAt={creditQ.data?.expiresAt ?? r.creditExpiresAt}
              timezone={o.timezone}
              tillHref={o.access.tillSale
                ? `${o.tenant}/pos?credit=${encodeURIComponent(r.id)}`
                : null}
            />
            {#if creditQ.data && creditQ.data.redemptions.length > 0}
              <ul class="flex flex-col divide-y text-sm" aria-label={m.orders_ret_spends()}>
                {#each creditQ.data.redemptions as s (s.paymentId)}
                  <li class="flex items-center justify-between gap-3 py-2">
                    <a
                      class="inline-flex min-h-11 items-center text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                      href="{o.tenant}/orders/{s.orderId}"
                      >{m.orders_ret_spent_on({ time: dateTimeLabel(s.createdAt, o.timezone) })}</a
                    >
                    <span class="tabular-nums">−{apiMoney(s.amount, r.currency)}</span>
                  </li>
                {/each}
              </ul>
            {/if}
          </section>
        {/if}
      </div>
    </div>

    <div
      aria-hidden="true"
      class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
    >
      <ReturnSlip
        salesReturn={r}
        businessName={o.businessName}
        timezone={o.timezone}
        bind:ref={slipRef}
      />
    </div>
  {/if}
</div>

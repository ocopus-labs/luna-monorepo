<script lang="ts">
  import {
    ApiError,
    fetchReturn,
    fetchReturnCredit,
    returnsKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    ErrorState,
    FactList,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    Skeleton,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { ordersPage } from '$lib/orders/access';
  import { dateTimeLabel } from '$lib/orders/format';
  import { printElement } from '$lib/pos/print';
  import { browserStaffClient } from '$lib/session/staff';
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
   * spends. Reprint the slip from here. UI-4d Detail: the bill's invoice
   * number (never the internal order id), facts first, then the items and
   * where the money went.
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
  const facts = $derived(
    r
      ? [
          {
            id: 'bill',
            label: m.orders_u4_ret_col_bill(),
            value: r.invoiceNumber ?? r.orderNumber ?? '—',
          },
          {
            id: 'when',
            label: m.orders_u4_ret_when(),
            value: dateTimeLabel(r.createdAt, o.timezone),
          },
          { id: 'total', label: m.orders_ret_total(), value: apiMoney(r.totalValue, r.currency) },
          {
            id: 'tax',
            label: m.orders_ret_tax_included(),
            value: apiMoney(r.taxValue, r.currency),
            sub: m.orders_u4_ret_taxable({ amount: apiMoney(r.taxableValue, r.currency) }),
          },
        ]
      : [],
  );
  const back = $derived({ href: `${o.tenant}/orders/returns`, label: m.orders_ret_back() });
</script>

<svelte:head>
  <title>{m.orders_ret_detail_title()} · {o.businessName}</title>
</svelte:head>

<div class="flex flex-col gap-8 pb-24 lg:pb-0" data-return-detail>
  {#if !o.access.returnsRead}
    <PageHeader title={m.orders_ret_detail_title()} {back} />
    <PageEmpty
      kind="restricted"
      title={m.orders_ret_forbidden_title()}
      description={m.orders_ret_forbidden_body()}
    />
  {:else if q.isPending}
    <PageHeader title={m.orders_ret_detail_title()} {back} />
    <FactList label={m.orders_ret_detail_title()} facts={[]} loading />
    <div class="flex flex-col gap-3" aria-hidden="true">
      {#each [0, 1, 2] as i (i)}<Skeleton class="h-14 w-full" />{/each}
    </div>
  {:else if q.isError}
    <PageHeader title={m.orders_ret_detail_title()} {back} />
    {#if q.error instanceof ApiError && q.error.status === 404}
      <PageEmpty
        kind="filtered"
        icon="not-found"
        title={m.orders_ret_missing_title()}
        description={m.orders_ret_missing_body()}
        action={{ label: m.orders_ret_back(), href: `${o.tenant}/orders/returns` }}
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
    <PageHeader title={m.orders_ret_detail_title()} {back}>
      {#snippet status()}
        <Badge tone={settlementTone(r.settlement)}>{settlementLabel(r.settlement)}</Badge>
      {/snippet}
      {#snippet actions()}
        <Button variant="outline" href="{o.tenant}/orders/{r.orderId}">
          <Icon name="receipts" />{m.orders_open_order()}
        </Button>
        <Button variant="outline" onclick={() => printElement(slipRef)}>
          <Icon name="printer" />{m.orders_ret_print_slip()}
        </Button>
      {/snippet}
    </PageHeader>

    <FactList label={m.orders_ret_detail_title()} {facts} />

    <div class="grid gap-10 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Section title={m.orders_ret_items()} count={r.lines.length}>
        <ul class="flex flex-col divide-y text-sm">
          {#each r.lines as l (l.id)}
            <li class="flex min-h-14 items-center justify-between gap-4 py-2.5">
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
          <li class="flex min-h-12 items-center justify-between gap-4 py-2.5 font-semibold">
            <span>{m.orders_ret_total()}</span>
            <span class="tabular-nums" data-return-total>{apiMoney(r.totalValue, r.currency)}</span>
          </li>
        </ul>
        {#snippet footnote()}
          {#if r.reason}{m.common_reason()}: {r.reason}{/if}
        {/snippet}
      </Section>

      <div class="flex flex-col gap-10">
        <Section title={m.orders_ret_settlement()}>
          <ul class="flex flex-col divide-y text-sm">
            {#each r.refunds as x (x.refundId)}
              <li class="flex min-h-12 flex-col justify-center gap-0.5 py-2">
                <span class="flex justify-between gap-3">
                  <span>{refundMethodLabel(x.method)}</span>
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
        </Section>

        {#if r.creditAmount}
          <Section title={m.orders_ret_credit_title()}>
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
          </Section>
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

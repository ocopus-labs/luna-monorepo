<script lang="ts">
  import {
    PERIOD_PRESETS,
    dateKey,
    fetchPaymentList,
    fetchPaymentSummary,
    financeKeys,
    paymentsExportPath,
    periodFromParams,
    periodLabel,
    presetPeriod,
    shortDay,
    signedMoney,
    stepPeriod,
    formatTime,
    type PaymentListFilters,
    type PaymentSummary,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { persisted } from '$lib/local/persisted';
  import {
    ORDER_PAYMENT_METHODS,
    PAYMENT_STATUSES,
    type OrderPaymentMethod,
    type PaymentRowStatus,
  } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    EmptyState,
    ErrorState,
    FigureStrip,
    Icon,
    PageTabs,
    PeriodStepper,
    chartToneClass,
    Select,
    Skeleton,
    cn,
    type Figure,
  } from '@ocopus/ui';
  import { StackedBar } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import {
    METHOD_TONES,
    clock,
    listInWords,
    methodLabel,
    minus,
    money,
    paymentStatus,
  } from '$lib/finance/format';
  import PaymentSheet from '$lib/finance/PaymentSheet.svelte';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Payments (finance-brief §5.1, PRD 13 FIN-FR-01..13). MANAGER+ and
   * ACCOUNTANT: the period's server summary as a figure strip, the method mix
   * as one stacked bar and a divided list, then every payment with refund
   * state, status tabs with the server's counts, a method filter and paging.
   * A row opens the payment sheet (`?payment=`). STAFF get "Your shift"
   * (D12): their own payments, masked by the server, nothing else.
   * The summary and the list are separate sections: one failing keeps the other.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.payments);
  const client = browserStaffClient();

  const PAGE_SIZE = 20;
  const params = $derived(page.url.searchParams);
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const period = $derived(periodFromParams(params, today));
  const label = $derived(periodLabel(period, today));
  const status = $derived(
    (PAYMENT_STATUSES as readonly string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as PaymentRowStatus)
      : undefined,
  );
  const method = $derived(
    (ORDER_PAYMENT_METHODS as readonly string[]).includes(params.get('method') ?? '')
      ? (params.get('method') as OrderPaymentMethod)
      : undefined,
  );
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const openId = $derived(params.get('payment'));

  const full = $derived(!!access?.full);
  const own = $derived(!!access?.ownShift);

  const filters = $derived<PaymentListFilters>(
    own
      ? { scope: 'own_shift', limit: PAGE_SIZE, offset: (pageNo - 1) * PAGE_SIZE }
      : {
          from: period.from,
          to: period.to,
          status,
          method,
          limit: PAGE_SIZE,
          offset: (pageNo - 1) * PAGE_SIZE,
        },
  );

  // OFF-04b: kept on an owner's or manager's device (encrypted, the guest's
  // name and payment references dropped); never on a STAFF device, whose
  // "Your shift" list stays in memory.
  const queryClient = useQueryClient();
  const summary = createQuery(() =>
    persisted(
      {
        queryKey: financeKeys.paymentSummary(p?.businessId ?? '', period.from, period.to),
        queryFn: () => fetchPaymentSummary(client, p!.businessId, period.from, period.to),
        enabled: !!p && full,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  const list = createQuery(() =>
    persisted(
      {
        queryKey: financeKeys.paymentList(p?.businessId ?? '', filters),
        queryFn: () => fetchPaymentList(client, p!.businessId, filters),
        enabled: !!p && (full || own),
        placeholderData: (prev: Awaited<ReturnType<typeof fetchPaymentList>> | undefined) => prev,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );

  function setParams(next: Record<string, string | null>, resetPage = true) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (resetPage && !('page' in next)) url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: !('payment' in next),
      keepFocus: true,
      noScroll: true,
    });
  }
  const setPeriod = (from: string, to: string) =>
    setParams(from === today && to === today ? { from: null, to: null } : { from, to });

  const exportHref = $derived(
    p && access?.exportCsv
      ? `${publicEnv().PUBLIC_API_BASE}${paymentsExportPath(p.businessId, { from: period.from, to: period.to, status, method })}`
      : '',
  );

  // ── Figures (every one a server aggregate) ──────────────────────────
  const cur = $derived(summary.data?.currency ?? p?.currency ?? 'INR');
  const lead = $derived<Figure>({
    id: 'net',
    label: m.finance_pay_net_takings(),
    title: m.finance_pay_net_title(),
    value: summary.data ? signedMoney(summary.data.netAmount, cur) : null,
    hint: summary.data
      ? m.finance_pay_taken_in({
          amount: money(summary.data.grossAmount, cur),
          count: summary.data.settledCount,
        })
      : null,
    tone: summary.data && summary.data.netAmount < 0 ? 'destructive' : 'default',
  });
  const figures = $derived<Figure[]>(
    summary.data
      ? [
          {
            id: 'refunded',
            label: m.finance_pay_refunded(),
            value:
              summary.data.refundedAmount > 0
                ? minus(summary.data.refundedAmount, cur)
                : money(0, cur),
            hint: m.finance_gst_refund_count({ count: summary.data.refundCount }),
          },
          {
            id: 'pending',
            label: m.finance_pay_pending_self(),
            value: money(summary.data.pendingSelfReportAmount, cur),
            hint:
              summary.data.pendingSelfReportCount > 0
                ? m.finance_pay_awaiting({ count: summary.data.pendingSelfReportCount })
                : m.finance_pay_none_waiting(),
            pending: summary.data.pendingSelfReportCount > 0,
            title: m.finance_pay_self_title(),
          },
          {
            id: 'count',
            label: m.finance_pay_payments(),
            value: String(summary.data.settledCount),
            hint:
              summary.data.failedCount > 0
                ? m.finance_pay_n_failed({ count: summary.data.failedCount })
                : m.finance_pay_none_failed(),
          },
          // QA P0-5: tips are reported apart: never in takings, sales or GST.
          ...((summary.data.tipsAmount ?? 0) > 0
            ? [
                {
                  id: 'tips',
                  label: m.finance_pay_tips(),
                  value: money(summary.data.tipsAmount, cur),
                  hint: m.finance_pay_tips_hint(),
                },
              ]
            : []),
          ...(summary.data.pendingRefundAmount > 0
            ? [
                {
                  id: 'pending-refunds',
                  label: m.finance_pay_refunds_gateway(),
                  value: money(summary.data.pendingRefundAmount, cur),
                  hint: m.finance_pay_refunds_gateway_hint(),
                  pending: true,
                  tone: 'warning' as const,
                },
              ]
            : []),
        ]
      : [
          { id: 'refunded', label: m.finance_pay_refunded(), value: null },
          { id: 'pending', label: m.finance_pay_pending_self(), value: null },
          { id: 'count', label: m.finance_pay_payments(), value: null },
        ],
  );
  const asOf = $derived(
    summary.data && p
      ? m.finance_as_of({ time: formatTime(summary.data.asOf, { timeZone: p.timezone }) })
      : null,
  );

  type MethodRow = { key: string; label: string; mm: PaymentSummary['byMethod']['cash'] };
  const methodRows = $derived.by<MethodRow[]>(() => {
    if (!summary.data) return [];
    const by = summary.data.byMethod as unknown as Record<
      string,
      PaymentSummary['byMethod']['cash']
    >;
    return ORDER_PAYMENT_METHODS.map((k) => ({
      key: k,
      label: k === 'other' ? m.finance_pay_other_incl() : methodLabel(k),
      mm: by[k]!,
    }));
  });
  const activeMethods = $derived(
    methodRows.filter((r) => r.mm.count > 0 || r.mm.refunds > 0 || r.key === 'other'),
  );
  const anyTips = $derived(activeMethods.some((r) => (r.mm.tips ?? 0) > 0));
  const quietMethods = $derived(
    methodRows.filter((r) => !(r.mm.count > 0 || r.mm.refunds > 0 || r.key === 'other')),
  );

  // ── List ──────────────────────────────────────────────────────────────
  const counts = $derived(list.data?.counts);
  const tabHref = (s: string | null) => {
    const url = new URL(page.url);
    url.searchParams.delete('page');
    url.searchParams.delete('payment');
    if (s) url.searchParams.set('status', s);
    else url.searchParams.delete('status');
    return `${url.pathname}${url.search}`;
  };
  const tabs = $derived([
    { href: tabHref(null), label: m.common_all(), count: counts?.all ?? null, current: !status },
    {
      href: tabHref('completed'),
      label: m.finance_pay_status_completed(),
      count: counts?.completed ?? null,
      current: status === 'completed',
    },
    {
      href: tabHref('partially_refunded'),
      label: m.finance_pay_status_partially_refunded(),
      count: counts?.partially_refunded ?? null,
      current: status === 'partially_refunded',
    },
    {
      href: tabHref('refunded'),
      label: m.finance_pay_status_refunded(),
      count: counts?.refunded ?? null,
      current: status === 'refunded',
    },
    {
      href: tabHref('pending'),
      label: m.finance_pay_status_pending(),
      count: counts?.pending ?? null,
      current: status === 'pending',
      attention: (counts?.pending ?? 0) > 0,
    },
    {
      href: tabHref('failed'),
      label: m.finance_pay_status_failed(),
      count: counts?.failed ?? null,
      current: status === 'failed',
    },
  ]);
  const methodOptions = $derived([
    { value: '', label: m.finance_pay_all_methods() },
    ...ORDER_PAYMENT_METHODS.map((pm) => ({ value: pm, label: methodLabel(pm) })),
  ]);
  const total = $derived(list.data?.total ?? 0);
  const firstRow = $derived(total === 0 ? 0 : (pageNo - 1) * PAGE_SIZE + 1);
  const lastRow = $derived(Math.min(total, pageNo * PAGE_SIZE));
  const shiftStart = $derived(
    list.data?.window?.start && p ? clock(list.data.window.start, p.timezone) : null,
  );
</script>

<svelte:head
  ><title
    >{own ? m.finance_pay_your_shift() : m.finance_pay_payments()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !full && !own}
  <StateNotice
    icon="forbidden"
    title={m.finance_pay_forbidden()}
    body={m.finance_pay_forbidden_body()}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {own ? m.finance_pay_your_shift() : m.finance_pay_payments()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {#if own}
            {shiftStart
              ? list.data?.window?.source === 'shift'
                ? m.finance_pay_since({ time: shiftStart })
                : m.finance_pay_today()
              : m.finance_pay_this_shift()}
          {:else}
            {m.finance_pay_lead()}
          {/if}
        </p>
      </div>
      {#if full}
        <div class="flex flex-wrap items-center gap-2">
          <PeriodStepper
            {label}
            from={period.from}
            to={period.to}
            max={today}
            presets={PERIOD_PRESETS}
            activePreset={period.preset === 'custom' ? null : period.preset}
            nextDisabled={!stepPeriod(period, 1, today)}
            onPrev={() => {
              const prev = stepPeriod(period, -1, today);
              if (prev) setPeriod(prev.from, prev.to);
            }}
            onNext={() => {
              const next = stepPeriod(period, 1, today);
              if (next) setPeriod(next.from, next.to);
            }}
            onPreset={(id) => {
              const r = presetPeriod(id as (typeof PERIOD_PRESETS)[number]['id'], today);
              setPeriod(r.from, r.to);
            }}
            onCustom={setPeriod}
          />
          {#if access.upiVerify}
            <!-- OFF-06: UPI the tills took offline, to check against the bank. -->
            <Button href={`${p.tenant}/payments/upi`} variant="outline" data-upi-link
              ><Icon name="qr" size={16} />{m.finance_pay_upi_verify()}</Button
            >
          {/if}
          {#if access.exportCsv}
            <Button href={exportHref} download variant="outline" class="max-sm:hidden"
              ><Icon name="download" size={16} />{m.finance_export()}</Button
            >
            <Button
              href={exportHref}
              download
              variant="outline"
              size="icon"
              aria-label={m.finance_pay_export_aria()}
              class="sm:hidden"
            >
              <Icon name="download" size={16} />
            </Button>
          {/if}
        </div>
      {/if}
    </header>

    {#if full}
      <!-- Summary (its own section: a failure here keeps the list) -->
      {#if summary.isError && !summary.data}
        <ErrorState
          title={m.finance_pay_summary_error()}
          message={summary.error.message}
          onRetry={() => summary.refetch()}
          class="items-start text-left"
        />
      {:else}
        <FigureStrip
          label={m.finance_pay_period({ period: label })}
          caption={[label, asOf].filter(Boolean).join(' · ')}
          loading={summary.isPending}
          {lead}
          {figures}
        />
        {#if summary.data?.receivable && summary.data.receivable.net !== 0}
          <!-- RX-31: put on account in the period: a receivable, never money received. -->
          <p class="text-sm text-muted-foreground tabular-nums" data-on-account-note>
            {m.finance_pay_on_account_note({ amount: money(summary.data.receivable.net, cur) })}
          </p>
        {/if}

        <section aria-labelledby="mix-h" class="flex flex-col gap-3">
          <h2 id="mix-h" class="text-[0.9375rem] font-semibold text-foreground">
            {m.finance_pay_by_method()}
          </h2>
          {#if summary.isPending}
            <Skeleton class="h-2.5 w-full rounded-full" />
            <div class="divide-y border-y">
              {#each [0, 1, 2] as i (i)}<div class="flex justify-between py-3">
                  <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-20" />
                </div>{/each}
            </div>
          {:else if summary.data}
            {#if summary.data.grossAmount > 0}
              <StackedBar
                label={m.finance_pay_by_method_period({ period: label })}
                total={summary.data.grossAmount}
                segments={activeMethods
                  .filter((r) => r.mm.gross > 0)
                  .map((r) => ({
                    id: r.key,
                    label: methodLabel(r.key),
                    value: r.mm.gross,
                    display: money(r.mm.gross, cur),
                    tone: METHOD_TONES[r.key] ?? 8,
                  }))}
              />
            {/if}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
            <div
              class="overflow-x-auto"
              tabindex="0"
              role="region"
              aria-label={m.finance_pay_by_method_aria()}
            >
              <table class="w-full border-collapse text-[0.875rem] tabular-nums">
                <caption class="sr-only"
                  >{m.finance_pay_by_method_period({ period: label })}</caption
                >
                <thead>
                  <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                    <th scope="col" class="py-2 font-medium">{m.finance_payment_method()}</th>
                    <th scope="col" class="py-2 text-right font-medium"
                      >{m.finance_pay_payments()}</th
                    >
                    <th scope="col" class="py-2 text-right font-medium max-sm:hidden"
                      >{m.finance_pay_taken()}</th
                    >
                    <th scope="col" class="py-2 text-right font-medium max-sm:hidden"
                      >{m.finance_pay_refunded()}</th
                    >
                    <th scope="col" class="py-2 text-right font-medium">{m.finance_gst_net()}</th>
                    {#if anyTips}<th scope="col" class="py-2 text-right font-medium"
                        >{m.finance_pay_tips()}</th
                      >{/if}
                  </tr>
                </thead>
                <tbody class="divide-y">
                  {#each activeMethods as r (r.key)}
                    <tr>
                      <th scope="row" class="py-2.5 text-left font-normal text-foreground">
                        <span class="flex items-center gap-2">
                          <span
                            class={cn(
                              'inline-block size-2.5 rounded-[3px] bg-current',
                              chartToneClass(METHOD_TONES[r.key] ?? 8),
                            )}
                            aria-hidden="true"
                          ></span>
                          {r.label}
                        </span>
                      </th>
                      <td class="py-2.5 text-right text-muted-foreground">{r.mm.count}</td>
                      <td class="py-2.5 text-right text-foreground max-sm:hidden"
                        >{money(r.mm.gross, cur)}</td
                      >
                      <td class="py-2.5 text-right text-muted-foreground max-sm:hidden"
                        >{r.mm.refunds > 0 ? minus(r.mm.refunds, cur) : '—'}</td
                      >
                      <td class="py-2.5 text-right font-medium text-foreground"
                        >{signedMoney(r.mm.net, cur)}</td
                      >
                      {#if anyTips}<td class="py-2.5 text-right text-muted-foreground" data-tips
                          >{(r.mm.tips ?? 0) > 0 ? money(r.mm.tips, cur) : '—'}</td
                        >{/if}
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            {#if quietMethods.length > 0}
              <p class="text-[0.8125rem] text-muted-foreground">
                {m.finance_pay_no_methods({
                  methods: listInWords(quietMethods.map((r) => methodLabel(r.key))),
                })}
              </p>
            {/if}
          {/if}
        </section>
      {/if}
    {/if}

    <!-- The list -->
    <section aria-labelledby="list-h" class="flex flex-col gap-3">
      <h2
        id="list-h"
        class={cn('text-[0.9375rem] font-semibold text-foreground', own && 'sr-only')}
      >
        {own ? m.finance_pay_yours() : m.finance_pay_period({ period: label })}
      </h2>
      {#if full}
        <div class="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div class="border-b lg:flex-1">
            <PageTabs label={m.finance_pay_status_tabs()} {tabs} />
          </div>
          <div class="flex items-center gap-2">
            <Select
              value={method ?? ''}
              options={methodOptions}
              onValueChange={(v) => setParams({ method: v || null })}
              aria-label={method
                ? m.finance_pay_method_aria({ method: methodLabel(method) })
                : m.finance_pay_all_methods()}
              class="w-full sm:w-48"
            />
            {#if status || method}
              <Button
                variant="ghost"
                size="sm"
                onclick={() => setParams({ status: null, method: null })}
                >{m.finance_clear_filters()}</Button
              >
            {/if}
          </div>
        </div>
      {/if}

      {#if list.isPending}
        <div aria-busy="true" class="divide-y border-y">
          <span class="sr-only">{m.finance_pay_loading()}</span>
          {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}
            <div class="flex items-center gap-4 py-3.5">
              <Skeleton class="h-4 w-12" /><Skeleton class="h-4 w-28 max-md:hidden" /><Skeleton
                class="h-4 w-20"
              /><Skeleton class="h-5 w-24 rounded-full" /><Skeleton class="ml-auto h-4 w-20" />
            </div>
          {/each}
        </div>
      {:else if list.isError && !list.data}
        <ErrorState
          title={m.finance_pay_error()}
          message={list.error.message}
          onRetry={() => list.refetch()}
          class="items-start text-left"
        />
      {:else if (list.data?.payments.length ?? 0) === 0}
        <EmptyState
          icon="payments"
          align="start"
          title={own
            ? m.finance_pay_none_shift()
            : status || method
              ? m.finance_pay_no_match()
              : m.finance_pay_none_period()}
          description={own ? m.finance_pay_none_shift_desc() : m.finance_pay_no_match_desc()}
        />
      {:else if list.data}
        <!-- Wide: a table. Narrow: two-line rows. -->
        <div class="overflow-x-auto max-md:hidden">
          <table
            class={cn('w-full border-collapse text-[0.875rem]', list.isFetching && 'opacity-70')}
          >
            <caption class="sr-only"
              >{own ? m.finance_pay_yours() : m.finance_pay_period({ period: label })}</caption
            >
            <thead>
              <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_time()}</th>
                <th scope="col" class="py-2 pr-3 font-medium max-xl:hidden"
                  >{m.finance_pay_col_payment()}</th
                >
                <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_order()}</th>
                <th scope="col" class="py-2 pr-3 font-medium">{m.finance_payment_method()}</th>
                <th scope="col" class="py-2 pr-3 font-medium">{m.finance_col_status()}</th>
                <th scope="col" class="py-2 text-right font-medium">{m.finance_col_amount()}</th>
              </tr>
            </thead>
            <tbody class="divide-y">
              {#each list.data.payments as row (row.id)}
                {@const st = paymentStatus(row.status, row.selfReport)}
                <tr
                  class={cn(
                    'group transition-colors hover:bg-muted/50',
                    openId === row.id && 'bg-muted/60',
                  )}
                >
                  <td class="py-3 pr-3 text-muted-foreground tabular-nums"
                    >{clock(row.createdAt, p.timezone)}{#if period.from !== period.to && !own}<span
                        class="block text-xs"
                        >{shortDay(dateKey(row.createdAt, { timeZone: p.timezone }))}</span
                      >{/if}</td
                  >
                  <td class="py-3 pr-3 max-xl:hidden">
                    <Button
                      variant="link"
                      class="min-h-11 px-0 font-medium text-foreground tabular-nums"
                      onclick={() => setParams({ payment: row.id }, false)}
                    >
                      {row.paymentNumber}
                    </Button>
                  </td>
                  <td class="py-3 pr-3">
                    <Button
                      variant="link"
                      href="{p.tenant}/orders/{row.orderId}"
                      class="h-8 min-h-11 px-0 font-medium tabular-nums">#{row.orderNumber}</Button
                    >
                    {#if row.customerName}<span class="block truncate text-xs text-muted-foreground"
                        >{row.customerName}</span
                      >{/if}
                  </td>
                  <td class="py-3 pr-3 text-foreground">{methodLabel(row.method)}</td>
                  <td class="py-3 pr-3"><Badge tone={st.tone}>{st.label}</Badge></td>
                  <td class="py-3 text-right tabular-nums">
                    <Button
                      variant="ghost"
                      class="h-auto min-h-11 flex-col items-end justify-center gap-0 px-2 py-1 font-semibold text-foreground"
                      onclick={() => setParams({ payment: row.id }, false)}
                    >
                      <span
                        ><span class="sr-only"
                          >{m.finance_pay_open({ number: row.paymentNumber })},
                        </span>{money(row.amount, row.currency)}</span
                      >
                      {#if row.refundedAmount > 0 && row.status !== 'refunded'}<span
                          class="text-xs font-normal text-muted-foreground"
                          >{m.finance_pay_amount_refunded({
                            amount: minus(row.refundedAmount, row.currency),
                          })}</span
                        >{/if}
                      {#if row.pendingRefundAmount > 0}<span
                          class="text-xs font-normal text-warning-soft-foreground"
                          >{m.finance_pay_amount_refund_pending({
                            amount: money(row.pendingRefundAmount, row.currency),
                          })}</span
                        >{/if}
                    </Button>
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
        <ul
          class="divide-y border-y md:hidden"
          aria-label={own ? m.finance_pay_yours() : m.finance_pay_payments()}
        >
          {#each list.data.payments as row (row.id)}
            {@const st = paymentStatus(row.status, row.selfReport)}
            <li>
              <Button
                variant="ghost"
                class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                onclick={() => setParams({ payment: row.id }, false)}
              >
                <span class="flex min-w-0 flex-col gap-1">
                  <span class="truncate text-[0.875rem] font-medium text-foreground tabular-nums"
                    >{m.finance_pay_order_line({
                      number: row.orderNumber,
                      method: methodLabel(row.method),
                      time: clock(row.createdAt, p.timezone),
                    })}</span
                  >
                  <Badge tone={st.tone} class="self-start">{st.label}</Badge>
                </span>
                <span class="flex shrink-0 flex-col items-end tabular-nums">
                  <span class="text-[0.9375rem] font-semibold text-foreground"
                    >{money(row.amount, row.currency)}</span
                  >
                  {#if row.refundedAmount > 0 && row.status !== 'refunded'}<span
                      class="text-xs text-muted-foreground"
                      >{m.finance_pay_amount_refunded({
                        amount: minus(row.refundedAmount, row.currency),
                      })}</span
                    >{/if}
                </span>
              </Button>
            </li>
          {/each}
        </ul>
        <nav
          class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
          aria-label={m.finance_pages()}
        >
          <span class="tabular-nums" role="status"
            >{m.finance_rows_of({ first: firstRow, last: lastRow, total })}</span
          >
          <span class="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={pageNo <= 1}
              onclick={() => setParams({ page: pageNo - 1 > 1 ? String(pageNo - 1) : null })}
            >
              <Icon name="chevron-left" size={16} />{m.finance_previous()}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={lastRow >= total}
              onclick={() => setParams({ page: String(pageNo + 1) })}
            >
              {m.finance_next()}<Icon name="chevron-right" size={16} />
            </Button>
          </span>
        </nav>
      {/if}
    </section>
  </div>

  <PaymentSheet
    page={p}
    {client}
    paymentId={openId}
    canRefund={access.refund}
    onClose={() => setParams({ payment: null }, false)}
  />
{/if}

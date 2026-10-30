<script lang="ts">
  import {
    PERIOD_PRESETS,
    callNumber,
    dateKey,
    fetchPaymentList,
    fetchPaymentSummary,
    financeKeys,
    paymentsExportPath,
    periodFromParams,
    periodLabel,
    presetPeriod,
    shortDay,
    stepPeriod,
    formatTime,
    type PaymentListFilters,
    type PaymentListRow,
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
    Button,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    Select,
    actionsColumn,
    cellMoneyText,
    countText,
    createDataTable,
    moneyColumn,
    moneyText,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    type ColumnDef,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { DonutChart, SankeyChart, type FlowLink, type FlowNode } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import {
    METHOD_TONES,
    channelLabel,
    clock,
    methodLabel,
    minus,
    money,
    paymentStatus,
  } from '$lib/finance/format';
  import PaymentSheet from '$lib/finance/PaymentSheet.svelte';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Payments (finance-brief §5.1, PRD 13 FIN-FR-01..13; UI-4d Report).
   * MANAGER+ and ACCOUNTANT: the period's money as one lead (net takings,
   * the server's cash-basis figure: a UPI marked not received is never in
   * it), what needs a look beside it (UPI to verify, customers who say they
   * paid, refunds at the gateway), how customers paid (a donut and the exact
   * per-method table), where the money came from when there is more than one
   * channel (channel → method, UPI still to verify hatched), then every
   * payment on the shared table. A row opens the payment sheet
   * (`?payment=`). STAFF get "Your shift" (D12): their own payments, masked
   * by the server, no totals. The summary and the list are separate: one
   * failing keeps the other.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.payments);
  const client = browserStaffClient();

  const PAGE_SIZE = 20;
  const URL_STATE: TableUrlOptions = { defaultPageSize: PAGE_SIZE };
  const params = $derived(page.url.searchParams);
  const view = $derived(searchParamsToTableState(params, URL_STATE));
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
  const openId = $derived(params.get('payment'));

  const full = $derived(!!access?.full);
  const own = $derived(!!access?.ownShift);
  const offset = $derived(view.pagination.pageIndex * PAGE_SIZE);

  const filters = $derived<PaymentListFilters>(
    own
      ? { scope: 'own_shift', limit: PAGE_SIZE, offset }
      : { from: period.from, to: period.to, status, method, limit: PAGE_SIZE, offset },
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
  const s = $derived(summary.data);
  const cur = $derived(s?.currency ?? p?.currency ?? 'INR');
  const short = (v: number) => cellMoneyText(v, cur)?.short ?? '';
  const asOf = $derived(
    s && p ? m.finance_as_of({ time: formatTime(s.asOf, { timeZone: p.timezone }) }) : null,
  );
  /** Nothing moved in the period: no payment, refund, report or failure. */
  const quiet = $derived(
    !!s &&
      s.settledCount === 0 &&
      s.refundCount === 0 &&
      s.failedCount === 0 &&
      s.pendingSelfReportCount === 0 &&
      s.pendingRefundAmount === 0 &&
      (s.receivable?.count ?? 0) === 0,
  );

  type MethodRow = { key: string; label: string; mm: PaymentSummary['byMethod']['cash'] };
  const methodRows = $derived.by<MethodRow[]>(() => {
    if (!s) return [];
    const by = s.byMethod as unknown as Record<string, PaymentSummary['byMethod']['cash']>;
    return (
      ORDER_PAYMENT_METHODS.map((k) => ({ key: k, label: methodLabel(k), mm: by[k]! }))
        // A method appears only when money moved through it (no "Other ₹0" row).
        .filter((r) => r.mm.count > 0 || r.mm.refunds > 0 || (r.mm.tips ?? 0) > 0)
        .sort((a, b) => b.mm.gross - a.mm.gross)
    );
  });
  const anyTips = $derived(methodRows.some((r) => (r.mm.tips ?? 0) > 0));
  const anyRefunds = $derived(methodRows.some((r) => r.mm.refunds > 0));
  const mix = $derived(
    methodRows
      .filter((r) => r.mm.gross > 0)
      .map((r) => ({
        id: r.key,
        label: r.label,
        value: r.mm.gross,
        display: `${short(r.mm.gross)} · ${m.finance_u4_pay_n_payments({ count: r.mm.count })}`,
        tone: METHOD_TONES[r.key] ?? 8,
      })),
  );

  const methodModel = createDataTable<MethodRow>({
    get data() {
      return methodRows;
    },
    getRowId: (r) => r.key,
    columns: [
      textColumn<MethodRow>({
        id: 'method',
        header: m.finance_payment_method(),
        value: (r) => r.label,
        sub: (r) => m.finance_u4_pay_n_payments({ count: r.mm.count }),
        primary: true,
        def: { enableSorting: false },
      }),
      moneyColumn<MethodRow>({
        id: 'taken',
        header: m.finance_pay_taken(),
        amount: (r) => r.mm.gross,
        currency: () => cur,
        def: { enableSorting: false },
      }),
      moneyColumn<MethodRow>({
        id: 'refunded',
        header: m.finance_pay_refunded(),
        amount: (r) => (r.mm.refunds > 0 ? -r.mm.refunds : 0),
        currency: () => cur,
        def: { enableSorting: false },
      }),
      moneyColumn<MethodRow>({
        id: 'net',
        header: m.finance_gst_net(),
        amount: (r) => r.mm.net,
        currency: () => cur,
        tone: (r) => (r.mm.net < 0 ? 'destructive' : 'default'),
        def: { enableSorting: false },
      }),
      moneyColumn<MethodRow>({
        id: 'tips',
        header: m.finance_pay_tips(),
        amount: (r) => r.mm.tips ?? 0,
        currency: () => cur,
        def: { enableSorting: false },
      }),
    ] as ColumnDef<MethodRow>[],
    state: {
      get columnVisibility() {
        return { tips: anyTips, refunded: anyRefunds };
      },
    },
  });

  // ── Where the money came from (only with more than one channel) ──────
  const flows = $derived(s?.byChannel ?? []);
  const channels = $derived([...new Set(flows.map((f) => f.channel))]);
  const sankeyNodes = $derived.by<FlowNode[]>(() => {
    const nodes: FlowNode[] = channels.map((c) => ({ id: `c-${c}`, label: channelLabel(c) }));
    for (const meth of [...new Set(flows.map((f) => f.method))])
      nodes.push({ id: `m-${meth}`, label: methodLabel(meth), tone: METHOD_TONES[meth] ?? 8 });
    if (flows.some((f) => f.toVerify > 0))
      nodes.push({
        id: 'm-upi-verify',
        label: m.finance_u4_pay_upi_to_verify_node(),
        tone: 'warning',
      });
    return nodes;
  });
  const sankeyLinks = $derived.by<FlowLink[]>(() =>
    flows.flatMap((f) => {
      const settled = Math.round((f.amount - f.toVerify) * 100) / 100;
      const out: FlowLink[] = [];
      if (settled > 0)
        out.push({
          source: `c-${f.channel}`,
          target: `m-${f.method}`,
          value: settled,
          display: short(settled),
        });
      if (f.toVerify > 0)
        out.push({
          source: `c-${f.channel}`,
          target: 'm-upi-verify',
          value: f.toVerify,
          display: short(f.toVerify),
          pending: true,
        });
      return out;
    }),
  );

  // ── The list ─────────────────────────────────────────────────────────
  const counts = $derived(list.data?.counts);
  const STATUS_OPTIONS = [
    { value: '', label: () => m.common_all(), count: () => counts?.all },
    {
      value: 'completed',
      label: () => m.finance_pay_status_completed(),
      count: () => counts?.completed,
    },
    {
      value: 'partially_refunded',
      label: () => m.finance_pay_status_partially_refunded(),
      count: () => counts?.partially_refunded,
    },
    {
      value: 'refunded',
      label: () => m.finance_pay_status_refunded(),
      count: () => counts?.refunded,
    },
    { value: 'pending', label: () => m.finance_pay_status_pending(), count: () => counts?.pending },
    { value: 'failed', label: () => m.finance_pay_status_failed(), count: () => counts?.failed },
  ] as const;
  const statusOptions = $derived(
    STATUS_OPTIONS.map((o) => ({
      value: o.value,
      label: o.count() === undefined ? o.label() : `${o.label()} (${o.count()})`,
    })),
  );
  // The select's name starts with what it shows (axe label-content-name-mismatch).
  const statusShown = $derived(
    statusOptions.find((o) => o.value === (status ?? ''))?.label ?? m.finance_pay_status_tabs(),
  );
  const methodOptions = $derived([
    { value: '', label: m.finance_pay_all_methods() },
    ...ORDER_PAYMENT_METHODS.map((pm) => ({ value: pm, label: methodLabel(pm) })),
  ]);
  const shiftStart = $derived(
    list.data?.window?.start && p ? clock(list.data.window.start, p.timezone) : null,
  );
  /** "#23 · Kavya S.": the number staff call, then who paid. */
  const payRef = (r: PaymentListRow) =>
    [`#${callNumber({ orderNumber: r.orderNumber, dailyNumber: r.dailyNumber })}`, r.customerName]
      .filter(Boolean)
      .join(' · ');
  const when = (r: PaymentListRow) =>
    p
      ? period.from !== period.to && !own
        ? `${shortDay(dateKey(r.createdAt, { timeZone: p.timezone }))}, ${clock(r.createdAt, p.timezone)}`
        : clock(r.createdAt, p.timezone)
      : '';
  /** The status column holds exceptions only; a completed payment is blank. */
  const exception = (r: PaymentListRow): string | null => {
    if (r.verification === 'unverified') return m.finance_u4_pay_to_verify();
    if (r.status === 'completed') return null;
    return paymentStatus(r.status, r.selfReport).label;
  };
  const sheetHref = (r: PaymentListRow) => {
    const url = new URL(page.url);
    url.searchParams.set('payment', r.id);
    return `${url.pathname}${url.search}`;
  };
  const listColumns: ColumnDef<PaymentListRow>[] = [
    textColumn<PaymentListRow>({
      id: 'payment',
      header: m.finance_pay_col_payment(),
      value: payRef,
      sub: (r) => [when(r), own ? null : r.invoiceNumber].filter(Boolean).join(' · '),
      primary: true,
      def: { enableSorting: false, size: 260 },
    }),
    textColumn<PaymentListRow>({
      id: 'method',
      header: m.finance_payment_method(),
      value: (r) => methodLabel(r.method),
      def: { enableSorting: false },
    }),
    textColumn<PaymentListRow>({
      id: 'status',
      header: m.finance_col_status(),
      value: (r) => exception(r) ?? '',
      def: { enableSorting: false, meta: { hideOnMobile: true } },
    }),
    moneyColumn<PaymentListRow>({
      id: 'amount',
      header: m.finance_col_amount(),
      amount: (r) => r.amount,
      currency: (r) => r.currency,
      sub: (r) =>
        r.pendingRefundAmount > 0
          ? m.finance_pay_amount_refund_pending({
              amount: money(r.pendingRefundAmount, r.currency),
            })
          : r.refundedAmount > 0 && r.status !== 'refunded'
            ? m.finance_pay_amount_refunded({ amount: minus(r.refundedAmount, r.currency) })
            : null,
      def: { enableSorting: false },
    }),
    actionsColumn<PaymentListRow>({
      label: payRef,
      actions: (r) => [
        { label: m.finance_u4_pay_open_payment(), href: sheetHref(r) },
        ...(p
          ? [{ label: m.finance_u4_open_order(), href: `${p.tenant}/orders/${r.orderId}` }]
          : []),
      ],
    }),
  ];
  const listModel = createDataTable<PaymentListRow>({
    get data() {
      return list.data?.payments ?? [];
    },
    get rowCount() {
      return list.data?.total ?? 0;
    },
    columns: listColumns,
    getRowId: (r) => r.id,
    mode: 'server',
    features: { pagination: { pageSizes: [PAGE_SIZE] } },
    state: {
      get pagination() {
        return view.pagination;
      },
      // No dead column: Status only when some row on the page is an exception.
      get columnVisibility() {
        return { status: (list.data?.payments ?? []).some((r) => exception(r) !== null) };
      },
    },
    onStateChange: (next) => {
      const qs = tableStateToSearchParams(next, URL_STATE, page.url.searchParams);
      void goto(`?${qs}`, { keepFocus: true, noScroll: true });
    },
  });
  const listStatus = $derived(
    list.isPending ? 'loading' : list.isError && !list.data ? 'error' : 'data',
  );
  const filtered = $derived(!!(status || method));
  const toVerify = $derived(s?.toVerify ?? { count: 0, amount: 0 });
  const checkCount = $derived(toVerify.count + (s?.pendingSelfReportCount ?? 0));
  const checkSub = $derived(
    [
      toVerify.count > 0
        ? m.finance_u4_pay_to_verify_sub({
            count: toVerify.count,
            amount: moneyText(toVerify.amount, cur)?.short ?? '',
          })
        : null,
      s && s.pendingSelfReportCount > 0
        ? m.finance_u4_pay_self_sub({ count: s.pendingSelfReportCount })
        : null,
    ]
      .filter(Boolean)
      .join(' · '),
  );
  const filterHref = (next: Record<string, string>) => {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) url.searchParams.set(k, v);
    url.searchParams.delete('page');
    return `${url.pathname}${url.search}`;
  };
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
  <div class="flex flex-col gap-8">
    <PageHeader title={m.finance_pay_payments()} />
    <PageEmpty
      kind="restricted"
      title={m.finance_pay_forbidden()}
      description={m.finance_pay_forbidden_body()}
    />
  </div>
{:else if own}
  <!-- STAFF: their own payments this shift; the server masks them and sends no totals. -->
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_pay_your_shift()}
      description={shiftStart
        ? list.data?.window?.source === 'shift'
          ? m.finance_pay_since({ time: shiftStart })
          : m.finance_pay_today()
        : m.finance_pay_this_shift()}
    />
    <DataTable
      model={listModel}
      label={m.finance_pay_yours()}
      status={listStatus}
      errorMessage={m.finance_pay_error()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
      rowHref={sheetHref}
      rowLabel={payRef}
      stickyFirstColumn
      skeletonRows={5}
    >
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="payments"
          title={m.finance_pay_none_shift()}
          description={m.finance_pay_none_shift_desc()}
        />
      {/snippet}
    </DataTable>
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={m.finance_pay_payments()} description={m.finance_u4_pay_lead()}>
      {#snippet meta()}{[label, asOf].filter(Boolean).join(' · ')}{/snippet}
      {#snippet actions()}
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
          <Button href={`${p.tenant}/payments/upi`} variant="outline" size="touch" data-upi-link
            ><Icon name="qr" size={16} />{m.finance_pay_upi_verify()}</Button
          >
        {/if}
        {#if access.exportCsv}
          <Button href={exportHref} download variant="outline" size="touch"
            ><Icon name="download" size={16} />{m.finance_export()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    {#if quiet && list.isSuccess && (list.data?.total ?? 0) === 0}
      {#if period.from === today && period.to === today}
        <PageEmpty
          kind="first-run"
          icon="payments"
          title={m.finance_u4_pay_none_today_title()}
          description={m.finance_u4_pay_none_today_body()}
        />
      {:else}
        <PageEmpty kind="filtered" title={m.finance_pay_none_period()} description={label}>
          {#snippet actions()}
            <Button variant="outline" size="touch" onclick={() => setPeriod(today, today)}
              >{m.finance_u4_pay_back_to_today()}</Button
            >
          {/snippet}
        </PageEmpty>
      {/if}
    {:else}
      <KpiGrid
        label={m.finance_pay_period({ period: label })}
        loading={summary.isPending}
        error={summary.isError && !s
          ? {
              message: m.finance_pay_summary_error(),
              onRetry: () => void summary.refetch(),
              retrying: summary.isFetching,
            }
          : null}
      >
        {#snippet lead()}
          <Kpi
            emphasis="lead"
            label={m.finance_pay_net_takings()}
            amount={s?.netAmount ?? null}
            currency={cur}
            tone={s && s.netAmount < 0 ? 'destructive' : 'default'}
            sub={s
              ? m.finance_u4_pay_lead_sub({
                  amount: moneyText(s.grossAmount, cur)?.short ?? '',
                  count: s.settledCount,
                })
              : null}
            loading={summary.isPending}
          >
            {#if mix.length > 1}
              <MiniBar label={m.finance_pay_by_method()} segments={mix} />
            {/if}
          </Kpi>
        {/snippet}
        {#if s}
          {#if s.refundCount > 0}
            <Kpi
              label={m.finance_pay_refunded()}
              value={`−${moneyText(s.refundedAmount, cur)?.short ?? ''}`}
              exact={minus(s.refundedAmount, cur)}
              sub={m.finance_gst_refund_count({ count: s.refundCount })}
              action={{
                href: filterHref({ status: 'refunded' }),
                label: m.finance_u4_pay_see_refunds(),
              }}
            />
          {/if}
          {#if checkCount > 0}
            <!-- OFF-06 UPI taken offline and customers who say they paid: both wait for staff. -->
            <Kpi
              label={m.finance_u4_pay_needs_look()}
              value={countText(checkCount)}
              tone="warning"
              sub={checkSub}
              action={toVerify.count > 0 && access.upiVerify
                ? { href: `${p.tenant}/payments/upi`, label: m.finance_u4_pay_check() }
                : { href: filterHref({ status: 'pending' }), label: m.finance_u4_pay_review() }}
            >
              {#if toVerify.count > 0 && s.pendingSelfReportCount > 0}
                <MiniBar
                  label={m.finance_u4_pay_needs_look()}
                  segments={[
                    {
                      id: 'upi',
                      label: m.finance_pay_upi_verify(),
                      value: toVerify.count,
                      display: countText(toVerify.count),
                      tone: 'warning',
                      hatched: true,
                    },
                    {
                      id: 'self',
                      label: m.finance_u4_pay_self_label(),
                      value: s.pendingSelfReportCount,
                      display: countText(s.pendingSelfReportCount),
                      tone: 'warning',
                    },
                  ]}
                />
              {/if}
            </Kpi>
          {/if}
          {#if s.pendingRefundAmount > 0}
            <Kpi
              label={m.finance_pay_refunds_gateway()}
              amount={s.pendingRefundAmount}
              currency={cur}
              tone="warning"
              sub={m.finance_pay_refunds_gateway_hint()}
            />
          {/if}
          {#if s.receivable && s.receivable.net !== 0}
            <!-- RX-31: put on account in the period: a receivable, never money received. -->
            <Kpi
              label={m.finance_u4_pay_on_account()}
              amount={s.receivable.net}
              currency={cur}
              sub={m.finance_u4_pay_on_account_sub({ count: s.receivable.count })}
            />
          {/if}
          <!-- QA P0-5: tips are reported apart (never in takings, sales or GST): on this tile's line. -->
          <Kpi
            label={m.finance_pay_payments()}
            value={countText(s.settledCount)}
            sub={[
              s.failedCount > 0
                ? m.finance_pay_n_failed({ count: s.failedCount })
                : m.finance_pay_none_failed(),
              (s.tipsAmount ?? 0) > 0
                ? m.finance_u4_pay_tips_line({ amount: moneyText(s.tipsAmount, cur)?.short ?? '' })
                : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            subTone={s.failedCount > 0 ? 'warning' : 'default'}
          />
        {/if}
      </KpiGrid>

      {#if s && s.grossAmount > 0}
        <Section
          title={m.finance_u4_pay_how_paid()}
          description={m.finance_u4_pay_how_paid_lead({ period: label })}
          id="payments-mix"
        >
          <div class="grid gap-8 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] xl:gap-12">
            <DonutChart
              label={m.finance_u4_pay_how_paid()}
              description={m.finance_u4_pay_how_paid_lead({ period: label })}
              data={mix}
              scale={{ kind: 'money', currency: cur }}
              centerLabel={m.finance_pay_taken()}
              centerValue={moneyText(s.grossAmount, cur)?.short ?? ''}
              itemLabel={m.finance_payment_method()}
              valueLabel={m.finance_pay_taken()}
            />
            <DataTable model={methodModel} label={m.finance_pay_by_method_aria()} />
          </div>
        </Section>
      {/if}

      {#if channels.length > 1 && sankeyLinks.length > 0}
        <Section
          title={m.finance_u4_pay_where_title()}
          description={m.finance_u4_pay_where_lead()}
          id="payments-channels"
        >
          <SankeyChart
            label={m.finance_u4_pay_where_title()}
            description={m.finance_u4_pay_where_lead()}
            nodes={sankeyNodes}
            links={sankeyLinks}
            scale={{ kind: 'money', currency: cur }}
            valueLabel={m.finance_pay_taken()}
            linkColour="target"
            pendingLabel={m.finance_u4_pay_upi_to_verify_node()}
            height="h-80"
          />
        </Section>
      {/if}

      <Section
        title={m.finance_pay_period({ period: label })}
        count={list.data?.total ?? null}
        id="payments-list"
      >
        {#snippet actions()}
          <div class="flex flex-wrap items-center gap-2">
            <Select
              value={status ?? ''}
              options={statusOptions}
              onValueChange={(v) => setParams({ status: v || null })}
              aria-label={`${statusShown} · ${m.finance_pay_status_tabs()}`}
              class="w-48"
            />
            <Select
              value={method ?? ''}
              options={methodOptions}
              onValueChange={(v) => setParams({ method: v || null })}
              aria-label={method
                ? m.finance_pay_method_aria({ method: methodLabel(method) })
                : m.finance_pay_all_methods()}
              class="w-44"
            />
          </div>
        {/snippet}
        <DataTable
          model={listModel}
          label={m.finance_pay_period({ period: label })}
          status={listStatus}
          errorMessage={m.finance_pay_error()}
          onRetry={() => list.refetch()}
          retrying={list.isFetching}
          rowHref={sheetHref}
          rowLabel={payRef}
          stickyFirstColumn
          skeletonRows={6}
        >
          {#snippet empty()}
            {#if filtered}
              <PageEmpty
                kind="filtered"
                title={m.finance_pay_no_match()}
                onClear={() => setParams({ status: null, method: null })}
              />
            {:else}
              <PageEmpty kind="filtered" title={m.finance_pay_none_period()} />
            {/if}
          {/snippet}
        </DataTable>
      </Section>
    {/if}
  </div>
{/if}

{#if p && access && (full || own)}
  <PaymentSheet
    page={p}
    {client}
    paymentId={openId}
    canRefund={access.refund}
    onClose={() => setParams({ payment: null }, false)}
  />
{/if}

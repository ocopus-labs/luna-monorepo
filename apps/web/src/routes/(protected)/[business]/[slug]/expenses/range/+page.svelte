<script lang="ts">
  import {
    addDays,
    dateKey,
    expenseKeys,
    expensesExportPath,
    fetchExpenseSummary,
    formatMoney,
    isValidPeriod,
    periodLabel,
    stepPeriod,
    uiDateLocale,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    EmptyState,
    ErrorState,
    FigureStrip,
    PeriodStepper,
    Skeleton,
    type Figure,
  } from '@ocopus/ui';
  import { BarChart } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { money } from '$lib/finance/format';
  import ExpensesShell from '$lib/finance/expenses/ExpensesShell.svelte';
  import CategoryBreakdown from '$lib/finance/expenses/CategoryBreakdown.svelte';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Expenses over a range (finance-brief §5.3, FIN-FR-40): presets 7 / 30 /
   * 90 days and a year, or a custom range up to 366 days; the range's spend
   * by category and a monthly trend (pending hatched on top of approved and
   * paid), every figure from the server summary. No client PDF.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.expenses);
  const client = browserStaffClient();

  const PRESETS = $derived([
    { id: '7d', label: m.finance_preset_7d(), days: 7 },
    { id: '30d', label: m.finance_preset_30d(), days: 30 },
    { id: '90d', label: m.finance_preset_90d(), days: 90 },
    { id: '1y', label: m.finance_preset_1y(), days: 365 },
  ] as const);

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const params = $derived(page.url.searchParams);
  const range = $derived.by(() => {
    const f = params.get('from');
    const t = params.get('to');
    if (today && f && t && isValidPeriod(f, t, today)) return { from: f, to: t };
    return { from: today ? addDays(today, -89) : '', to: today };
  });
  const activePreset = $derived(
    PRESETS.find((x) => range.to === today && range.from === addDays(today, -(x.days - 1)))?.id ??
      null,
  );
  const label = $derived(
    activePreset
      ? (PRESETS.find((x) => x.id === activePreset)?.label ?? '')
      : today
        ? periodLabel(range, today)
        : '',
  );
  const ready = $derived(!!p && !!access?.read && !!access?.summary && !!range.from);

  const summary = createQuery(() => ({
    queryKey: expenseKeys.summary(p?.businessId ?? '', range.from, range.to),
    queryFn: () => fetchExpenseSummary(client, p!.businessId, range.from, range.to),
    enabled: ready,
  }));
  const s = $derived(summary.data ?? null);
  const cur = $derived(s?.currency ?? p?.currency ?? 'INR');

  const lead = $derived<Figure>({
    id: 'spent',
    label: m.finance_fig_spent(),
    title: m.finance_fig_spent_title(),
    value: s ? money(s.totalAmount, cur) : null,
    hint: label,
  });
  const figures = $derived<Figure[]>([
    {
      id: 'pending',
      label: m.finance_expense_status_pending(),
      value: s ? money(s.pendingAmount, cur) : null,
      hint: s ? m.finance_fig_waiting({ count: s.counts.pending }) : null,
      pending: !!s && s.pendingAmount > 0,
    },
    {
      id: 'approved',
      label: m.finance_expense_status_approved(),
      value: s ? money(s.approvedAmount, cur) : null,
    },
    {
      id: 'paid',
      label: m.finance_expense_status_paid(),
      value: s ? money(s.paidAmount, cur) : null,
    },
    {
      id: 'rejected',
      label: m.finance_expense_status_rejected(),
      value: s ? money(s.rejectedAmount, cur) : null,
      hint: m.finance_fig_not_counted(),
      tone: 'muted',
    },
  ]);

  const monthName = (ym: string, long = false) =>
    new Intl.DateTimeFormat(uiDateLocale(), {
      timeZone: 'UTC',
      month: long ? 'long' : 'short',
      ...(long ? { year: 'numeric' } : {}),
    }).format(new Date(`${ym}-01T00:00:00Z`));
  const compact = (n: number) =>
    formatMoney(n, cur).replace(/\.00$/, '').length > 8
      ? new Intl.NumberFormat('en-IN', {
          style: 'currency',
          currency: cur,
          notation: 'compact',
          maximumFractionDigits: 1,
        }).format(n)
      : formatMoney(n, cur).replace(/\.00$/, '');

  const trend = $derived(
    (s?.monthlyTrend ?? []).map((t) => ({
      id: t.month,
      label: monthName(t.month),
      longLabel: monthName(t.month, true),
      values: { paid: t.paidAmount, approved: t.approvedAmount, pending: t.pendingAmount },
      display: {
        paid: money(t.paidAmount, cur),
        approved: money(t.approvedAmount, cur),
        pending: money(t.pendingAmount, cur),
      },
    })),
  );

  const exportHref = $derived(
    p && range.from
      ? `${publicEnv().PUBLIC_API_BASE}${expensesExportPath(p.businessId, { ...range, status: 'approved,paid' })}`
      : null,
  );
</script>

<ExpensesShell
  page={p}
  {access}
  {client}
  current="range"
  {today}
  defaultDate={today}
  lead={m.finance_range_lead()}
  {exportHref}
>
  {#snippet controls()}
    {#if today}
      <PeriodStepper
        {label}
        from={range.from}
        to={range.to}
        max={today}
        presets={PRESETS}
        {activePreset}
        nextDisabled={!stepPeriod({ ...range, preset: 'custom' }, 1, today)}
        onPrev={() => {
          const r = stepPeriod({ ...range, preset: 'custom' }, -1, today);
          if (r) setQuery(page.url, { from: r.from, to: r.to });
        }}
        onNext={() => {
          const r = stepPeriod({ ...range, preset: 'custom' }, 1, today);
          if (r) setQuery(page.url, { from: r.from, to: r.to });
        }}
        onPreset={(id) => {
          const x = PRESETS.find((y) => y.id === id);
          if (x)
            setQuery(
              page.url,
              id === '90d'
                ? { from: null, to: null }
                : { from: addDays(today, -(x.days - 1)), to: today },
            );
        }}
        onCustom={(from, to) => setQuery(page.url, { from, to })}
      />
    {/if}
  {/snippet}

  {#if summary.isError && !summary.data}
    <ErrorState
      title={m.finance_range_error()}
      message={summary.error.message}
      onRetry={() => summary.refetch()}
      class="items-start text-left"
    />
  {:else}
    <FigureStrip
      label={m.finance_expenses_on({ period: label })}
      caption={periodLabel(range, today || range.to)}
      loading={summary.isPending}
      {lead}
      {figures}
    />
  {/if}

  <section aria-labelledby="trend-h" class="flex flex-col gap-3">
    <h2 id="trend-h" class="text-[0.9375rem] font-semibold text-foreground">
      {m.finance_by_month()}
    </h2>
    {#if summary.isPending}
      <Skeleton class="h-56 w-full rounded-lg" />
    {:else if s && trend.length === 0}
      <EmptyState
        icon="receipts"
        align="start"
        title={m.finance_range_empty()}
        description={m.finance_range_empty_desc()}
      />
    {:else if s}
      <BarChart
        label={m.finance_spend_by_month({ period: label })}
        data={trend}
        stacked
        series={[
          { key: 'paid', label: m.finance_expense_status_paid(), tone: 1 },
          { key: 'approved', label: m.finance_expense_status_approved(), tone: 3 },
          {
            key: 'pending',
            label: m.finance_expense_status_pending(),
            tone: 'warning',
            pending: true,
          },
        ]}
        formatTick={compact}
      />
    {/if}
  </section>

  <CategoryBreakdown
    label={m.finance_spend_by_category({ period: label })}
    summary={summary.data}
    pending={summary.isPending}
    error={summary.error}
    onRetry={() => summary.refetch()}
  />
</ExpensesShell>

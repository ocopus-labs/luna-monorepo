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
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { EmptyState, ErrorState, FigureStrip, PeriodStepper, Skeleton, type Figure } from '@ocopus/ui';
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

  const PRESETS = [
    { id: '7d', label: 'Last 7 days', days: 7 },
    { id: '30d', label: 'Last 30 days', days: 30 },
    { id: '90d', label: 'Last 90 days', days: 90 },
    { id: '1y', label: 'Last 12 months', days: 365 },
  ] as const;

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const params = $derived(page.url.searchParams);
  const range = $derived.by(() => {
    const f = params.get('from');
    const t = params.get('to');
    if (today && f && t && isValidPeriod(f, t, today)) return { from: f, to: t };
    return { from: today ? addDays(today, -89) : '', to: today };
  });
  const activePreset = $derived(
    PRESETS.find((x) => range.to === today && range.from === addDays(today, -(x.days - 1)))?.id ?? null,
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
    label: 'Spent',
    title: 'Pending + approved + paid. Rejected spend never counts.',
    value: s ? money(s.totalAmount, cur) : null,
    hint: label,
  });
  const figures = $derived<Figure[]>([
    {
      id: 'pending',
      label: 'Pending',
      value: s ? money(s.pendingAmount, cur) : null,
      hint: s ? `${s.counts.pending} waiting` : null,
      pending: !!s && s.pendingAmount > 0,
    },
    { id: 'approved', label: 'Approved', value: s ? money(s.approvedAmount, cur) : null },
    { id: 'paid', label: 'Paid', value: s ? money(s.paidAmount, cur) : null },
    {
      id: 'rejected',
      label: 'Rejected',
      value: s ? money(s.rejectedAmount, cur) : null,
      hint: 'not counted',
      tone: 'muted',
    },
  ]);

  const monthName = (m: string, long = false) =>
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'UTC',
      month: long ? 'long' : 'short',
      ...(long ? { year: 'numeric' } : {}),
    }).format(new Date(`${m}-01T00:00:00Z`));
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
    (s?.monthlyTrend ?? []).map((m) => ({
      id: m.month,
      label: monthName(m.month),
      longLabel: monthName(m.month, true),
      values: { paid: m.paidAmount, approved: m.approvedAmount, pending: m.pendingAmount },
      display: {
        paid: money(m.paidAmount, cur),
        approved: money(m.approvedAmount, cur),
        pending: money(m.pendingAmount, cur),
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
  lead="Spend over a stretch of time, by category and month."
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
          if (x) setQuery(page.url, id === '90d' ? { from: null, to: null } : { from: addDays(today, -(x.days - 1)), to: today });
        }}
        onCustom={(from, to) => setQuery(page.url, { from, to })}
      />
    {/if}
  {/snippet}

  {#if summary.isError && !summary.data}
    <ErrorState title="Couldn’t load the range" message={summary.error.message} onRetry={() => summary.refetch()} class="items-start text-left" />
  {:else}
    <FigureStrip label="Expenses, {label}" caption={periodLabel(range, today || range.to)} loading={summary.isPending} {lead} {figures} />
  {/if}

  <section aria-labelledby="trend-h" class="flex flex-col gap-3">
    <h2 id="trend-h" class="text-[0.9375rem] font-semibold text-foreground">By month</h2>
    {#if summary.isPending}
      <Skeleton class="h-56 w-full rounded-lg" />
    {:else if s && trend.length === 0}
      <EmptyState icon="receipts" align="start" title="No spend in this range" description="Try a longer range." />
    {:else if s}
      <BarChart
        label="Spend by month, {label}"
        data={trend}
        stacked
        series={[
          { key: 'paid', label: 'Paid', tone: 1 },
          { key: 'approved', label: 'Approved', tone: 3 },
          { key: 'pending', label: 'Pending', tone: 'warning', pending: true },
        ]}
        formatTick={compact}
      />
    {/if}
  </section>

  <CategoryBreakdown
    label="Spend by category, {label}"
    summary={summary.data}
    pending={summary.isPending}
    error={summary.error}
    onRetry={() => summary.refetch()}
  />
</ExpensesShell>

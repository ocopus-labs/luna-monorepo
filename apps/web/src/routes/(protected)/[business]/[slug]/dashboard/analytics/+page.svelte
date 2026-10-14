<script lang="ts">
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ANALYTICS_PRESETS,
    analyticsKeys,
    analyticsPeriodFromParams,
    analyticsPresetPeriod,
    bucketLabel,
    bucketLongLabel,
    canCompareWeek,
    compareFromParams,
    comparisonLabel,
    dateKey,
    deltaView,
    effectiveCompare,
    fetchBreakdown,
    fetchHeatmap,
    fetchSales,
    fetchTrend,
    formatMoney,
    formatMoneyCompact,
    formatTime,
    heatmapView,
    periodLabel,
    pointsWords,
    reportExportPath,
    shortDay,
    stepAnalyticsPeriod,
    toSectionState,
    type BreakdownData,
    type BreakdownRow,
    type CompareMode,
    type HeatmapData,
    type SalesData,
    type TrendData,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    FigureStrip,
    Icon,
    PeriodStepper,
    SegmentedControl,
    Skeleton,
    Table,
    type Figure,
  } from '@ocopus/ui';
  import { cloudImageSrc } from '$lib/media/image';
  import {
    BarList,
    DeltaText,
    Heatmap,
    StackedBar,
    TrendChart,
    chartToneClass,
    type BarListItem,
    type TrendDatum,
  } from '@ocopus/ui/charts';
  import SectionView from '$lib/section/SectionView.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { METHOD_TONES } from '$lib/finance/format';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * Analytics (analytics-brief §6.2, an09–an12; PRD 14 ANL-FR-01..21, -47).
   * The slower question, why: the strip with server deltas and drill-ins,
   * the trend with the comparison period as a ghost, sales by source and
   * the payment mix, items and categories, the weekday × hour heatmap, voids,
   * staff, and expenses / profit / food cost when those features are on.
   *
   * One query per section (each its own Section state); every figure is a
   * server aggregate formatted here, never summed. Ranges are business-zone
   * keys in the URL (`?from&to`, `?compare=prev|week`). MANAGER and above;
   * anyone else gets the forbidden state and no request is made.
   */
  let { data }: PageProps = $props();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const access = $derived(data.analytics);
  const client = browserStaffClient();

  const businessId = $derived(business?.id ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const cur = $derived(business?.currency ?? 'INR');
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const apiBase = $derived(publicEnv().PUBLIC_API_BASE);
  const ordersWord = $derived(access?.labels.orders ?? 'Orders');
  const on = $derived(browser && !!business && !!access?.allowed);

  // ── Range and comparison ─────────────────────────────────────────────
  const params = $derived(page.url.searchParams);
  const today = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');
  const period = $derived(analyticsPeriodFromParams(params, today));
  const compare = $derived<CompareMode | null>(compareFromParams(params, period));
  const compareShown = $derived(effectiveCompare(compare, period, today));
  const presetName = $derived(ANALYTICS_PRESETS.find((p) => p.id === period.preset)?.label ?? null);
  const rangeWords = $derived(today ? periodLabel(period, today) : '');
  const rangeLabel = $derived(
    period.preset === 'last_7_days' || period.preset === 'last_30_days'
      ? `${presetName}, ${rangeWords}`
      : rangeWords,
  );

  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  function setPeriod(from: string, to: string) {
    const keepWeek = compare === 'week' && canCompareWeek({ from, to });
    const def = analyticsPresetPeriod('last_30_days', today);
    setParams({
      from: from === def.from && to === def.to ? null : from,
      to: from === def.from && to === def.to ? null : to,
      compare: compare === 'prev' ? 'prev' : keepWeek ? 'week' : null,
    });
  }

  // ── Queries: one per section ─────────────────────────────────────────
  const sales = createQuery(() => ({
    queryKey: analyticsKeys.sales(businessId, period.from, period.to, compare),
    queryFn: () => fetchSales(client, businessId, period.from, period.to, compare),
    enabled: on,
  }));
  const trend = createQuery(() => ({
    queryKey: analyticsKeys.trend(businessId, period.from, period.to, compare),
    queryFn: () => fetchTrend(client, businessId, period.from, period.to, compare),
    enabled: on && !!access?.sections.trend,
  }));
  const breakdown = (
    by: BreakdownData['by'],
    options: { limit?: number; sort?: 'quantity' | 'value' | null } = {},
  ) => ({
    queryKey: analyticsKeys.breakdown(
      businessId,
      by,
      period.from,
      period.to,
      options.sort ?? null,
      options.limit ?? null,
    ),
    queryFn: () => fetchBreakdown(client, businessId, by, period.from, period.to, options),
    enabled: on && !!access?.sections.breakdown,
  });
  let rank = $state<'quantity' | 'value'>('quantity');
  const sources = createQuery(() => breakdown('source'));
  const methods = createQuery(() => breakdown('method'));
  const items = createQuery(() => breakdown('item', { limit: 10, sort: rank }));
  const categories = createQuery(() => breakdown('category', { limit: 8, sort: rank }));
  const staff = createQuery(() => breakdown('staff', { limit: 50 }));
  const heat = createQuery(() => ({
    queryKey: analyticsKeys.heatmap(businessId, period.from, period.to),
    queryFn: () => fetchHeatmap(client, businessId, period.from, period.to),
    enabled: on && !!access?.sections.heatmap,
  }));

  const salesState = $derived(toSectionState<SalesData>(sales, { isEmpty: () => false }));
  const trendState = $derived(toSectionState<TrendData>(trend, { isEmpty: () => false }));
  const sourcesState = $derived(
    toSectionState<BreakdownData>(sources, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const methodsState = $derived(
    toSectionState<BreakdownData>(methods, {
      isEmpty: (d) => d.rows.every((r) => (r.count ?? 0) === 0 && r.refunds === 0),
    }),
  );
  const itemsState = $derived(
    toSectionState<BreakdownData>(items, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const catsState = $derived(
    toSectionState<BreakdownData>(categories, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const staffState = $derived(
    toSectionState<BreakdownData>(staff, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const heatState = $derived(toSectionState<HeatmapData>(heat, { isEmpty: () => false }));

  // ── Words and formatting (display only) ──────────────────────────────
  const m = (v: number) => formatMoney(v, cur);
  const cmp = $derived(sales.data?.comparison ?? trend.data?.comparison ?? null);
  const cmpWords = $derived(cmp ? comparisonLabel(cmp) : '');
  const asOf = $derived(sales.data ? formatTime(sales.data.asOf, { timeZone: tz }) : null);
  const plural = (n: number, one: string, many: string) =>
    `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
  const historyHref = (status: string) =>
    `${base}/orders/history?date=${period.from}..${period.to}&status=${status}`;

  // ── an09 strip ───────────────────────────────────────────────────────
  const s = $derived(sales.data);
  const lead = $derived<Figure>({
    id: 'net',
    label: 'Net sales',
    title:
      'Bills settled in this period minus refunds made in it, including GST and service charge. Equals the GST return.',
    value: s ? m(s.figures.netSales.value) : null,
    tone: s && s.figures.netSales.value < 0 ? 'destructive' : 'default',
    hint: s && s.figures.refunds.value > 0 ? `${m(s.figures.grossSales.value)} billed` : null,
    // ANL-FR-47: Net sales → the reports hub, same range.
    link: access?.links.reports
      ? {
          href: `${base}/dashboard/reports?from=${period.from}&to=${period.to}`,
          label: 'View report',
        }
      : null,
  });
  const netDelta = $derived(s ? deltaView(s.figures.netSales.compare) : null);
  const withContext = <T extends object>(d: T | null) => (d ? { ...d, context: cmpWords } : null);
  const stripFigures = $derived.by<Figure[]>(() => {
    const f = s?.figures;
    const rate = f?.cancellationRate;
    const rateChange = rate?.compare?.change ?? null;
    return [
      {
        id: 'bills',
        label: 'Bills',
        title: 'Bills settled in this period. A refunded bill still counts.',
        value: f ? f.bills.value.toLocaleString('en-IN') : null,
        delta: f ? withContext(deltaView(f.bills.compare)) : null,
        link: access?.links.orders
          ? { href: historyHref('completed'), label: 'View details' }
          : null,
      },
      {
        id: 'avg',
        label: 'Average bill',
        title: 'Bills settled ÷ the number of bills. Refunds don’t change it.',
        value: f ? (f.averageBill.value === null ? '—' : m(f.averageBill.value)) : null,
        delta: f ? withContext(deltaView(f.averageBill.compare)) : null,
      },
      {
        id: 'refunds',
        label: 'Refunds',
        title: 'Refunds completed in this period, whenever the bill was.',
        value: f ? m(f.refunds.value) : null,
        hint:
          s && s.summary.creditNotes > 0
            ? plural(s.summary.creditNotes, 'credit note', 'credit notes')
            : null,
        delta: f ? withContext(deltaView(f.refunds.compare, { higherIsBetter: false })) : null,
      },
      {
        id: 'cancel',
        label: 'Cancellation rate',
        title: `Cancelled ${ordersWord.toLowerCase()} ÷ every ${ordersWord.toLowerCase().replace(/s$/, '')} placed in this period.`,
        value: rate ? (rate.value === null ? '—' : `${rate.value.toLocaleString('en-IN')}%`) : null,
        hint:
          rate && rate.created > 0
            ? `${rate.cancelled} of ${rate.created.toLocaleString('en-IN')}`
            : null,
        delta:
          rateChange === null
            ? null
            : rateChange === 0
              ? { direction: 'flat', amount: 'no change', tone: 'muted' }
              : {
                  direction: rateChange > 0 ? 'up' : 'down',
                  amount: pointsWords(rateChange),
                  tone: rateChange > 0 ? 'destructive' : 'success',
                  context: cmpWords,
                },
        link:
          access?.links.orders && rate && rate.cancelled > 0
            ? { href: historyHref('cancelled'), label: 'View details' }
            : null,
      },
    ];
  });

  // ── an10 trend ───────────────────────────────────────────────────────
  let trendView = $state<'chart' | 'table'>('chart');
  const t = $derived(trend.data);
  const ghostName = $derived(
    !t
      ? 'Previous period'
      : t.comparison.mode === 'previous_period'
        ? 'Previous period'
        : 'Same days last week',
  );
  const trendData = $derived<TrendDatum[]>(
    (t?.points ?? []).map((p) => ({
      id: p.from,
      label: bucketLabel(p),
      longLabel: bucketLongLabel(p),
      value: p.netSales,
      ghost: p.previous.netSales,
      display: { value: m(p.netSales), ghost: m(p.previous.netSales) },
    })),
  );

  // ── an10 sources and payment mix ─────────────────────────────────────
  const SOURCE_TONES: Record<string, 1 | 2 | 3 | 4 | 5> = {
    pos: 1,
    customer_qr: 2,
    online: 3,
    appointment: 4,
  };
  const toBar = (
    r: BreakdownRow,
    tone: BarListItem['tone'],
    hint?: string | null,
  ): BarListItem => ({
    id: r.key,
    label: r.label,
    value: r.value,
    display: m(r.value),
    tone,
    hint: hint ?? null,
  });
  const showSources = $derived(
    (sources.data?.rows.filter((r) => (r.count ?? 0) > 0 || r.value !== 0).length ?? 0) >= 2,
  );

  // ── an11 items, categories, heatmap ──────────────────────────────────
  const itemBars = (d: BreakdownData, tone: BarListItem['tone']): BarListItem[] =>
    d.rows.map((r) => ({
      id: r.key,
      label: r.label,
      value: rank === 'quantity' ? (r.quantity ?? 0) : r.value,
      display:
        rank === 'quantity' ? `${(r.quantity ?? 0).toLocaleString('en-IN')} sold` : m(r.value),
      hint: rank === 'quantity' ? m(r.value) : `${(r.quantity ?? 0).toLocaleString('en-IN')} sold`,
      // Item rows carry the menu photo; category rows have no key, so no thumbnails.
      ...(r.image !== undefined && { image: cloudImageSrc(r.image, 'thumb') }),
      tone,
    }));
  const itemTotal = (d: BreakdownData) =>
    rank === 'quantity' ? (d.total.quantity ?? 0) : d.total.value;
  const otherWords = (d: BreakdownData, noun: string) =>
    d.other
      ? `And ${plural(d.other.rows, noun, `${noun}s`)}: ${rank === 'quantity' ? `${(d.other.quantity ?? 0).toLocaleString('en-IN')} sold` : m(d.other.value)}`
      : null;

  let heatMode = $state<'orders' | 'sales'>('orders');
  let heatShow = $state<'chart' | 'table'>('chart');
  const heatView = $derived(heat.data ? heatmapView(heat.data) : null);
  const heatCells = $derived.by(() => {
    const h = heat.data;
    const v = heatView;
    if (!h || !v) return [];
    const at = new Map(h.cells.map((c) => [`${c.weekday}:${c.hour}`, c]));
    return v.rows.map((_, r) =>
      v.hours.map((hour) => {
        const c = at.get(`${r + 1}:${hour}`);
        const orders = c?.orders ?? 0;
        return heatMode === 'sales'
          ? { value: c?.value ?? 0, display: m(c?.value ?? 0) }
          : {
              value: orders,
              display: plural(
                orders,
                ordersWord.toLowerCase().replace(/s$/, ''),
                ordersWord.toLowerCase(),
              ),
            };
      }),
    );
  });
  const busiest = $derived.by(() => {
    const h = heat.data;
    if (!h || h.totalOrders === 0 || !h.enoughHistory) return null;
    let top = h.cells[0];
    for (const c of h.cells) if (top && c.orders > top.orders) top = c;
    if (!top) return null;
    const day = [
      'Mondays',
      'Tuesdays',
      'Wednesdays',
      'Thursdays',
      'Fridays',
      'Saturdays',
      'Sundays',
    ][top.weekday - 1];
    return `Busiest: ${day} ${String(top.hour).padStart(2, '0')}:00–${String((top.hour + 1) % 24).padStart(2, '0')}:00`;
  });
  const historyFrom = $derived(
    heat.data?.firstOrderOn
      ? shortDay(
          new Date(Date.parse(`${heat.data.firstOrderOn}T00:00:00Z`) + 13 * 86_400_000)
            .toISOString()
            .slice(0, 10),
        )
      : null,
  );

  // ── an12 costs ───────────────────────────────────────────────────────
  const costs = $derived(s?.costs ?? null);
  const costFigures = $derived.by<Figure[]>(() => {
    const c = costs;
    if (!c) return [];
    const out: Figure[] = [];
    if (c.costOfSales !== null) {
      out.push({
        id: 'cogs',
        label: 'Cost of sales',
        title: 'Stock used by sales at its average cost, from the stock ledger.',
        value: m(c.costOfSales),
        hint: c.costOfSalesPartial ? 'Some items have no cost yet' : null,
        tone: c.costOfSalesPartial ? 'warning' : 'default',
        link: access?.links.variance
          ? {
              href: `${base}/inventory/variance?from=${period.from}&to=${period.to}`,
              label: 'Variance',
            }
          : null,
      });
      out.push({
        id: 'food',
        label: 'Food cost',
        title: 'Cost of sales ÷ net sales before tax.',
        value: c.foodCostPct === null ? '—' : `${c.foodCostPct.toLocaleString('en-IN')}%`,
        hint:
          c.foodCostPct === null && c.costOfSalesPartial
            ? 'Needs costs for every item sold'
            : 'of net sales before tax',
      });
    }
    if (c.wastage !== null) {
      out.push({
        id: 'waste',
        label: 'Wastage',
        title: 'Stock written off as waste, at its average cost.',
        value: m(c.wastage),
        link: access?.links.wastage
          ? {
              href: `${base}/inventory/wastage?from=${period.from}&to=${period.to}`,
              label: 'View details',
            }
          : null,
      });
    }
    if (c.expenses !== null && c.profit !== null) {
      out.unshift({
        id: 'expenses',
        label: 'Expenses',
        title: 'Approved and paid expenses dated in this period.',
        value: m(c.expenses),
        link: access?.links.expenses
          ? {
              href: `${base}/expenses/range?from=${period.from}&to=${period.to}`,
              label: 'View details',
            }
          : null,
      });
    }
    return out;
  });
  const profitLead = $derived<Figure | null>(
    costs && costs.profit !== null
      ? {
          id: 'profit',
          label: costs.profitIncludesStockCost ? 'Profit' : 'Profit before stock cost',
          title: costs.profitIncludesStockCost
            ? 'Net sales before tax, minus approved and paid expenses, minus the cost of sales.'
            : 'Net sales before tax, minus approved and paid expenses. Stock cost isn’t taken off.',
          value: m(costs.profit),
          tone: costs.profit < 0 ? 'destructive' : 'default',
          hint: `on ${m(s?.summary.taxableValue ?? 0)} net sales before tax`,
        }
      : null,
  );
  const costLead = $derived<Figure | null>(
    profitLead ?? (costFigures[0] ? { ...costFigures[0] } : null),
  );
  const costRest = $derived(profitLead ? costFigures : costFigures.slice(1));
</script>

<svelte:head><title>Analytics · {business?.name ?? ''}</title></svelte:head>

{#snippet sectionHead(id: string, title: string, sub: string | null)}
  <div class="flex min-w-0 flex-col gap-0.5">
    <h2 {id} class="text-base font-semibold tracking-tight">{title}</h2>
    {#if sub}<p class="text-[0.8125rem] leading-5 text-muted-foreground">{sub}</p>{/if}
  </div>
{/snippet}

{#snippet listSkeleton(rows: number)}
  <div class="flex flex-col divide-y border-y">
    {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
      <div class="flex flex-col gap-2 py-3">
        <div class="flex justify-between gap-4">
          <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-20" />
        </div>
        <Skeleton class="h-1.5 w-full" />
      </div>
    {/each}
  </div>
{/snippet}

{#snippet quiet(text: string)}
  <p class="border-y py-8 text-center text-sm text-muted-foreground">{text}</p>
{/snippet}

{#if business && access && !access.allowed}
  <StateNotice
    icon="forbidden"
    title="Analytics is for managers and owners"
    body="Your role in this business doesn’t include sales analysis. Ask an owner if you need it."
  />
{:else if business && access}
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-12 pb-24 sm:pb-8" data-analytics>
    <!-- Header: the range, the comparison, nothing else. -->
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          Analytics
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {rangeLabel}{cmpWords ? ` · ${cmpWords}` : ''}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <SegmentedControl
          aria-label="Compare with"
          value={compareShown}
          options={[
            { value: 'prev', label: 'vs previous period' },
            ...(canCompareWeek(period)
              ? [{ value: 'week', label: 'vs same period last week' }]
              : []),
          ]}
          onValueChange={(v) =>
            setParams({ compare: v === 'week' ? 'week' : v === 'prev' ? 'prev' : null })}
        />
        <PeriodStepper
          label={rangeLabel}
          from={period.from}
          to={period.to}
          max={today}
          presets={ANALYTICS_PRESETS}
          activePreset={period.preset === 'custom' ? null : period.preset}
          nextDisabled={!stepAnalyticsPeriod(period, 1, today)}
          onPrev={() => {
            const p = stepAnalyticsPeriod(period, -1, today);
            if (p) setPeriod(p.from, p.to);
          }}
          onNext={() => {
            const p = stepAnalyticsPeriod(period, 1, today);
            if (p) setPeriod(p.from, p.to);
          }}
          onPreset={(id) => {
            const preset = ANALYTICS_PRESETS.find((p) => p.id === id);
            if (!preset) return;
            const p = analyticsPresetPeriod(preset.id, today);
            setPeriod(p.from, p.to);
          }}
          onCustom={(from, to) => setPeriod(from, to)}
        />
        {#if access.links.reportExport}
          <Button
            href="{apiBase}{reportExportPath(business.id, period.from, period.to)}"
            download
            variant="outline"
          >
            <Icon name="download" size={16} />Export
          </Button>
        {/if}
      </div>
    </header>

    <!-- an09: the strip, each figure with its server delta. -->
    <div class="flex flex-col gap-3" data-section="strip">
      <h2 class="sr-only">Sales figures</h2>
      <SectionView state={salesState} noun="sales" onRetry={() => void sales.refetch()}>
        {#snippet loading()}
          <FigureStrip
            label="Sales, {rangeLabel}"
            lead={{ ...lead, value: null }}
            figures={stripFigures}
            loading
          />
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(d)}
          <FigureStrip
            label="Sales, {rangeLabel}"
            caption={asOf ? `as of ${asOf}` : null}
            {lead}
            figures={stripFigures}
          >
            {#snippet delta()}
              {#if netDelta}
                <DeltaText
                  direction={netDelta.direction}
                  amount={netDelta.amount}
                  tone={netDelta.tone}
                  context={cmpWords}
                />
              {/if}
            {/snippet}
          </FigureStrip>
          <p class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span
              >{plural(
                d.orders.orders,
                ordersWord.toLowerCase().replace(/s$/, ''),
                ordersWord.toLowerCase(),
              )} placed</span
            >
            <span>{m(d.summary.tax)} tax included</span>
            {#if d.summary.discounts > 0}<span
                >{m(d.summary.discounts)} in discounts on these bills</span
              >{/if}
            {#if d.summary.serviceCharge > 0}<span>{m(d.summary.serviceCharge)} service charge</span
              >{/if}
          </p>
          {#if d.excluded.count > 0}
            <p class="text-xs text-muted-foreground">
              {plural(d.excluded.count, 'sale', 'sales')} in {d.excluded.currencies.join(', ')}
              {d.excluded.count === 1 ? 'isn’t' : 'aren’t'} included: figures are in {cur} only.
            </p>
          {/if}
        {/snippet}
      </SectionView>
    </div>

    {#if access.planLocked}
      <!-- plans v2: everything below the strip is full analytics (Growth). -->
      <section aria-label="Full analytics" class="border-t pt-2" data-section="plan-locked">
        <PlanLockedNotice
          feature="full-analytics"
          tenant={base}
          owner={access.owner}
          body="Sales trends with comparisons, breakdowns by item, category and payment, the busy-hours heatmap, staff, reports, the report builder and exports."
        />
      </section>
    {/if}

    <!-- an10: the trend with the comparison period as its ghost. -->
    {#if access.sections.trend}
      <section aria-labelledby="trend-title" class="flex flex-col gap-4" data-section="trend">
        <div class="flex flex-wrap items-end justify-between gap-3">
          {@render sectionHead(
            'trend-title',
            t?.grain === 'week' ? 'Net sales by week' : 'Net sales by day',
            t
              ? `Bills settled minus refunds made, incl. GST · ${ghostName.toLowerCase()} hatched`
              : null,
          )}
          <SegmentedControl
            aria-label="Show the trend as"
            value={trendView}
            options={[
              { value: 'chart', label: 'Chart' },
              { value: 'table', label: 'Table' },
            ]}
            onValueChange={(v) => (trendView = v === 'table' ? 'table' : 'chart')}
          />
        </div>
        <SectionView state={trendState} noun="the trend" onRetry={() => void trend.refetch()}>
          {#snippet loading()}<Skeleton class="h-56 w-full rounded-lg" />{/snippet}
          {#snippet empty()}{/snippet}
          {#snippet data(d)}
            {#if d.total.bills === 0 && d.previousTotal.bills === 0}
              {@render quiet('No bills in this period or the one before it.')}
            {:else if trendView === 'chart'}
              <TrendChart
                label="Net sales by {d.grain}, {rangeLabel}, {cmpWords}"
                categoryLabel={d.grain === 'week' ? 'Week' : 'Day'}
                valueLabel="Net sales"
                ghostLabel={ghostName}
                pendingTail={d.open}
                data={trendData}
                formatTick={(v) => formatMoneyCompact(v, cur)}
              />
            {:else}
              <Table.Root caption="Net sales by {d.grain}, {rangeLabel}">
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{d.grain === 'week' ? 'Week' : 'Day'}</Table.Head>
                    <Table.Head numeric>Bills</Table.Head>
                    <Table.Head numeric>Gross sales</Table.Head>
                    <Table.Head numeric>Refunds</Table.Head>
                    <Table.Head numeric>Net sales</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell">{ghostName}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each d.points as p (p.from)}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5">{bucketLongLabel(p)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{p.bills}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{m(p.grossSales)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5 text-muted-foreground"
                        >{p.refunds > 0 ? m(-p.refunds) : '—'}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{m(p.netSales)}</Table.Cell
                      >
                      <Table.Cell
                        numeric
                        class="hidden h-11 py-1.5 text-muted-foreground sm:table-cell"
                        >{m(p.previous.netSales)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                  <Table.Row class="border-t font-medium">
                    <Table.Cell class="h-11 py-1.5">Total</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{d.total.bills}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{m(d.total.grossSales)}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5"
                      >{d.total.refunds > 0 ? m(-d.total.refunds) : '—'}</Table.Cell
                    >
                    <Table.Cell numeric class="h-11 py-1.5">{m(d.total.netSales)}</Table.Cell>
                    <Table.Cell
                      numeric
                      class="hidden h-11 py-1.5 text-muted-foreground sm:table-cell"
                      >{m(d.previousTotal.netSales)}</Table.Cell
                    >
                  </Table.Row>
                </Table.Body>
              </Table.Root>
            {/if}
          {/snippet}
        </SectionView>
      </section>
    {/if}

    {#if access.sections.breakdown}
      <div
        class={sources.isPending || sources.isError || showSources
          ? 'grid gap-12 lg:grid-cols-2 lg:gap-10'
          : 'grid gap-12'}
      >
        <!-- an10: sales by source, only when there is more than one. -->
        {#if sources.isPending || sources.isError || showSources}
          <section
            aria-labelledby="sources-title"
            class="flex flex-col gap-3"
            data-section="sources"
          >
            {@render sectionHead(
              'sources-title',
              'Sales by source',
              'Net sales, adds up to the total above',
            )}
            <SectionView state={sourcesState} noun="sources" onRetry={() => void sources.refetch()}>
              {#snippet loading()}{@render listSkeleton(3)}{/snippet}
              {#snippet empty()}{@render quiet('No bills in this period.')}{/snippet}
              {#snippet data(d)}
                <BarList
                  label="Sales by source, {rangeLabel}"
                  total={d.total.value}
                  items={d.rows.map((r) =>
                    toBar(
                      r,
                      SOURCE_TONES[r.key] ?? 5,
                      r.count !== null ? plural(r.count, 'bill', 'bills') : null,
                    ),
                  )}
                />
              {/snippet}
            </SectionView>
          </section>
        {/if}

        <!-- an10: payment mix, Finance's cash-basis summary. -->
        <section aria-labelledby="methods-title" class="flex flex-col gap-3" data-section="methods">
          <div class="flex items-end justify-between gap-3">
            {@render sectionHead(
              'methods-title',
              'Money taken, by method',
              'Payments taken minus refunds paid out, as on Payments',
            )}
            {#if access.links.payments}
              <Button
                variant="link"
                size="sm"
                class="px-0"
                href="{base}/payments?from={period.from}&to={period.to}">Payments</Button
              >
            {/if}
          </div>
          <SectionView
            state={methodsState}
            noun="the payment mix"
            onRetry={() => void methods.refetch()}
          >
            {#snippet loading()}<Skeleton class="h-2.5 w-full rounded-full" />{@render listSkeleton(
                3,
              )}{/snippet}
            {#snippet empty()}{@render quiet('No payments in this period.')}{/snippet}
            {#snippet data(d)}
              {@const used = d.rows.filter((r) => (r.count ?? 0) > 0 || (r.refunds ?? 0) > 0)}
              {#if (d.total.grossSales ?? 0) > 0}
                <!-- Geometry against the server's gross total (payments taken). -->
                <StackedBar
                  label="Payments taken by method, {rangeLabel}"
                  total={d.total.grossSales ?? 0}
                  segments={used
                    .filter((r) => (r.grossSales ?? 0) > 0)
                    .map((r) => ({
                      id: r.key,
                      label: r.label,
                      value: r.grossSales ?? 0,
                      display: m(r.grossSales ?? 0),
                      tone: METHOD_TONES[r.key] ?? 8,
                    }))}
                />
              {/if}
              <ul
                class="flex flex-col divide-y border-y"
                aria-label="Money taken by method, {rangeLabel}"
              >
                {#each used as r (r.key)}
                  <li class="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
                    <span class="flex min-w-0 items-center gap-2">
                      <span
                        class="inline-block size-2.5 shrink-0 rounded-[3px] bg-current {chartToneClass(
                          METHOD_TONES[r.key] ?? 8,
                        )}"
                        aria-hidden="true"
                      ></span>
                      <span class="truncate">{r.label}</span>
                      <span class="text-xs text-muted-foreground"
                        >{plural(r.count ?? 0, 'payment', 'payments')}</span
                      >
                    </span>
                    <span class="flex items-baseline gap-3 tabular-nums">
                      {#if (r.refunds ?? 0) > 0}<span class="text-xs text-muted-foreground"
                          >{m(-(r.refunds ?? 0))} refunded</span
                        >{/if}
                      <span class="font-medium">{m(r.value)}</span>
                    </span>
                  </li>
                {/each}
              </ul>
            {/snippet}
          </SectionView>
        </section>
      </div>

      <!-- an11: what sold. -->
      <section aria-labelledby="sold-title" class="flex flex-col gap-4" data-section="items">
        <div class="flex flex-wrap items-end justify-between gap-3">
          {@render sectionHead(
            'sold-title',
            'What sold',
            'Item sales are line values before order discounts and refunds, excluding tax',
          )}
          <SegmentedControl
            aria-label="Rank by"
            value={rank}
            options={[
              { value: 'quantity', label: 'Quantity' },
              { value: 'value', label: 'Item sales' },
            ]}
            onValueChange={(v) => (rank = v === 'value' ? 'value' : 'quantity')}
          />
        </div>
        <div class="grid gap-10 lg:grid-cols-2">
          <div class="flex flex-col gap-2">
            <h3 class="text-sm font-medium text-foreground/80">Top items</h3>
            <SectionView
              state={itemsState}
              noun="items"
              level={3}
              onRetry={() => void items.refetch()}
            >
              {#snippet loading()}{@render listSkeleton(6)}{/snippet}
              {#snippet empty()}{@render quiet('Nothing sold in this period.')}{/snippet}
              {#snippet data(d)}
                <BarList
                  label="Top items by {rank === 'quantity'
                    ? 'quantity'
                    : 'item sales'}, {rangeLabel}"
                  items={itemBars(d, 1)}
                  total={itemTotal(d)}
                />
                {#if otherWords(d, 'other item')}<p class="text-xs text-muted-foreground">
                    {otherWords(d, 'other item')}
                  </p>{/if}
              {/snippet}
            </SectionView>
          </div>
          <div class="flex flex-col gap-2">
            <h3 class="text-sm font-medium text-foreground/80">Categories</h3>
            <SectionView
              state={catsState}
              noun="categories"
              level={3}
              onRetry={() => void categories.refetch()}
            >
              {#snippet loading()}{@render listSkeleton(4)}{/snippet}
              {#snippet empty()}{@render quiet('Nothing sold in this period.')}{/snippet}
              {#snippet data(d)}
                <BarList
                  label="Categories by {rank === 'quantity'
                    ? 'quantity'
                    : 'item sales'}, {rangeLabel}"
                  items={itemBars(d, 2)}
                  total={itemTotal(d)}
                />
                {#if otherWords(d, 'other category')}<p class="text-xs text-muted-foreground">
                    {otherWords(d, 'other category')}
                  </p>{/if}
              {/snippet}
            </SectionView>
          </div>
        </div>
        {#if s && s.voids.lines > 0}
          <p class="flex items-center gap-2 text-sm text-muted-foreground" data-voids>
            <Icon name="minus-circle" size={16} />
            {plural(s.voids.lines, 'line', 'lines')} voided from live {ordersWord.toLowerCase()} · {m(
              s.voids.value,
            )}
          </p>
        {/if}
      </section>
    {/if}

    <!-- an11: when it's busy, by time ordered. -->
    {#if access.sections.heatmap}
      <section aria-labelledby="heat-title" class="flex flex-col gap-4" data-section="heatmap">
        <div class="flex flex-wrap items-end justify-between gap-3">
          {@render sectionHead(
            'heat-title',
            'When it’s busy',
            `By time ${ordersWord.toLowerCase().replace(/s$/, '')} placed, in ${tz.split('/').pop()?.replace(/_/g, ' ')} time${busiest ? ` · ${busiest}` : ''}`,
          )}
          {#if heat.data?.enoughHistory && heat.data.totalOrders > 0}
            <div class="flex flex-wrap items-center gap-2">
              <SegmentedControl
                aria-label="Show"
                value={heatMode}
                options={[
                  { value: 'orders', label: ordersWord },
                  { value: 'sales', label: 'Sales' },
                ]}
                onValueChange={(v) => (heatMode = v === 'sales' ? 'sales' : 'orders')}
              />
              <SegmentedControl
                aria-label="Show the busy hours as"
                value={heatShow}
                options={[
                  { value: 'chart', label: 'Chart' },
                  { value: 'table', label: 'Table' },
                ]}
                onValueChange={(v) => (heatShow = v === 'table' ? 'table' : 'chart')}
              />
            </div>
          {/if}
        </div>
        <SectionView state={heatState} noun="the busy hours" onRetry={() => void heat.refetch()}>
          {#snippet loading()}
            <div
              class="grid gap-[3px] pt-5"
              style:grid-template-columns="2.25rem repeat(14, minmax(0, 1fr))"
            >
              {#each Array.from({ length: 7 * 15 }, (_, i) => i) as i (i)}
                <Skeleton class={i % 15 === 0 ? 'h-4 w-7 self-center' : 'h-7 rounded-[3px]'} />
              {/each}
            </div>
          {/snippet}
          {#snippet empty()}{/snippet}
          {#snippet data(d)}
            {#if !d.enoughHistory}
              {@render quiet(
                d.firstOrderOn
                  ? `The weekly pattern needs two weeks of ${ordersWord.toLowerCase()}. It shows here from ${historyFrom}.`
                  : `The weekly pattern needs two weeks of ${ordersWord.toLowerCase()}.`,
              )}
            {:else if d.totalOrders === 0}
              {@render quiet(`No ${ordersWord.toLowerCase()} in this period.`)}
            {:else if heatView && heatShow === 'table'}
              <Table.Root
                caption="{heatMode === 'sales'
                  ? 'Sales'
                  : ordersWord} by weekday and hour, {rangeLabel}"
              >
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>Day</Table.Head>
                    {#each heatView.columns as col (col.id)}
                      <Table.Head numeric aria-label={col.longLabel}>{col.label}</Table.Head>
                    {/each}
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each heatView.rows as row, r (row.id)}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5">{row.label}</Table.Cell>
                      {#each heatView.columns as col, c (col.id)}
                        {@const cell = heatCells[r]?.[c]}
                        <Table.Cell numeric class="h-11 py-1.5">
                          {cell && cell.value > 0
                            ? heatMode === 'sales'
                              ? formatMoneyCompact(cell.value, cur)
                              : cell.value
                            : '—'}
                        </Table.Cell>
                      {/each}
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            {:else if heatView}
              <Heatmap
                label="{heatMode === 'sales'
                  ? 'Sales'
                  : ordersWord} by weekday and hour, {rangeLabel}"
                rows={heatView.rows}
                columns={heatView.columns}
                cells={heatCells}
                emptyLabel="None"
                formatLegend={heatMode === 'sales'
                  ? (v) => formatMoneyCompact(v, cur)
                  : (v) => String(Math.max(1, Math.round(v)))}
              />
              <p class="text-xs text-muted-foreground">
                Totals over {rangeLabel.toLowerCase().startsWith('last')
                  ? rangeLabel.toLowerCase()
                  : rangeLabel}: {plural(
                  d.totalOrders,
                  ordersWord.toLowerCase().replace(/s$/, ''),
                  ordersWord.toLowerCase(),
                )}{heatMode === 'sales' ? ` worth ${m(d.totalValue)} (gross, before refunds)` : ''}.
              </p>
            {/if}
          {/snippet}
        </SectionView>
      </section>
    {/if}

    <!-- an12: people and costs. -->
    {#if access.sections.breakdown}
      <section aria-labelledby="staff-title" class="flex flex-col gap-3" data-section="staff">
        <div class="flex items-end justify-between gap-3">
          {@render sectionHead(
            'staff-title',
            'By staff',
            `Bills each person took. Refunds follow the person who took the ${ordersWord.toLowerCase().replace(/s$/, '')}.`,
          )}
          {#if access.links.team}
            <Button variant="link" size="sm" class="px-0" href="{base}/team">Team</Button>
          {/if}
        </div>
        <SectionView state={staffState} noun="staff" onRetry={() => void staff.refetch()}>
          {#snippet loading()}{@render listSkeleton(4)}{/snippet}
          {#snippet empty()}{@render quiet('No bills in this period.')}{/snippet}
          {#snippet data(d)}
            <Table.Root caption="Sales by staff, {rangeLabel}">
              <Table.Header>
                <tr class="border-b">
                  <Table.Head>Staff</Table.Head>
                  <Table.Head numeric>Bills</Table.Head>
                  <Table.Head numeric class="hidden md:table-cell">Gross sales</Table.Head>
                  <Table.Head numeric class="hidden md:table-cell">Refunds</Table.Head>
                  <Table.Head numeric>Net sales</Table.Head>
                  <Table.Head numeric class="hidden sm:table-cell">Average bill</Table.Head>
                </tr>
              </Table.Header>
              <Table.Body>
                {#each d.rows as r (r.key)}
                  <Table.Row>
                    <Table.Cell class="h-12 py-1.5">
                      <span
                        class={r.key === 'none' || r.label === 'Removed staff'
                          ? 'text-muted-foreground'
                          : ''}>{r.label}</span
                      >
                    </Table.Cell>
                    <Table.Cell numeric class="h-12 py-1.5">{r.count ?? 0}</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 py-1.5 md:table-cell"
                      >{m(r.grossSales ?? 0)}</Table.Cell
                    >
                    <Table.Cell
                      numeric
                      class="hidden h-12 py-1.5 text-muted-foreground md:table-cell"
                      >{(r.refunds ?? 0) > 0 ? m(-(r.refunds ?? 0)) : '—'}</Table.Cell
                    >
                    <Table.Cell numeric class="h-12 py-1.5 font-medium">{m(r.value)}</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 py-1.5 sm:table-cell"
                      >{r.averageBill === null ? '—' : m(r.averageBill)}</Table.Cell
                    >
                  </Table.Row>
                {/each}
                {#if d.other}
                  <Table.Row>
                    <Table.Cell class="h-12 py-1.5 text-muted-foreground"
                      >{plural(d.other.rows, 'other person', 'other people')}</Table.Cell
                    >
                    <Table.Cell numeric class="h-12 py-1.5">—</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 md:table-cell">—</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 md:table-cell">—</Table.Cell>
                    <Table.Cell numeric class="h-12 py-1.5">{m(d.other.value)}</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 sm:table-cell">—</Table.Cell>
                  </Table.Row>
                {/if}
                <Table.Row class="border-t font-medium">
                  <Table.Cell class="h-12 py-1.5">Total</Table.Cell>
                  <Table.Cell numeric class="h-12 py-1.5">{d.total.count ?? 0}</Table.Cell>
                  <Table.Cell numeric class="hidden h-12 md:table-cell"></Table.Cell>
                  <Table.Cell numeric class="hidden h-12 md:table-cell"></Table.Cell>
                  <Table.Cell numeric class="h-12 py-1.5">{m(d.total.value)}</Table.Cell>
                  <Table.Cell numeric class="hidden h-12 sm:table-cell"></Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table.Root>
          {/snippet}
        </SectionView>
        {#if s}
          <p class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" data-customers>
            {#if s.customers.customers > 0}
              <span>{plural(s.customers.customers, 'customer', 'customers')} with a bill</span>
              <span>{s.customers.newCustomers.toLocaleString('en-IN')} new</span>
              <span>{s.customers.returningCustomers.toLocaleString('en-IN')} returning</span>
              <span>{plural(s.customers.walkInBills, 'walk-in bill', 'walk-in bills')}</span>
            {:else}
              <span>
                {plural(s.customers.walkInBills, 'walk-in bill', 'walk-in bills')}: no customer was
                added to a bill in this period
              </span>
            {/if}
          </p>
        {/if}
      </section>
    {/if}

    {#if s && costs && costLead}
      <section aria-labelledby="costs-title" class="flex flex-col gap-3" data-section="costs">
        <h2 id="costs-title" class="text-base font-semibold tracking-tight">Costs and profit</h2>
        <FigureStrip label="Costs and profit, {rangeLabel}" lead={costLead} figures={costRest} />
      </section>
    {/if}
  </div>
{/if}

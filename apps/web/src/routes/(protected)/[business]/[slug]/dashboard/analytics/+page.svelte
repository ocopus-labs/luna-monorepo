<script lang="ts">
  import { tenderLabel } from '$lib/pos/tenders';
  import { businessVertical } from '$lib/i18n/vertical';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ANALYTICS_PRESETS,
    analyticsKeys,
    ANALYTICS_DEFAULT_PRESET,
    analyticsPeriodFromParams,
    analyticsPresetPeriod,
    bucketLabel,
    bucketLongLabel,
    canCompareWeek,
    compareFromParams,
    comparisonLabel,
    dateKey,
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
    reportKeys,
    runReport,
    shortDay,
    stepAnalyticsPeriod,
    toSectionState,
    type BreakdownData,
    type BreakdownRow,
    type CompareMode,
    type HeatmapData,
    type ReportQuery,
    type ReportResult,
    type SalesData,
    type TrendData,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    SegmentedControl,
    Skeleton,
    TableSkeleton,
    countColumn,
    createDataTable,
    deltaText,
    moneyColumn,
    textColumn,
    type KpiDelta,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import {
    BarList,
    CalendarHeatmap,
    DonutChart,
    Heatmap,
    SankeyChart,
    Sparkline,
    TreemapChart,
    TrendChart,
    type BarListItem,
    type FlowLink,
    type FlowNode,
    type TrendDatum,
  } from '@ocopus/ui/charts';
  import SectionView from '$lib/section/SectionView.svelte';
  import { METHOD_TONES } from '$lib/finance/format';
  import {
    resourceCount,
    resourceCountWord,
    resourceNoun,
    resourceNounOne,
  } from '$lib/analytics/labels';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * Analytics (analytics-brief §6.2, an09–an12; PRD 14 ANL-FR-01..21, -47).
   * Report archetype (UI-4h): the range's net sales as the lead with four
   * figures that each carry their server delta, then the trend (line,
   * calendar or table), how customers paid (donut) and where sales came
   * from (channel → payment flow), what sold (ranked items, categories as a
   * map), when it's busy (weekday × hour), staff, and costs / profit when
   * those features are on.
   *
   * One query per section (each its own state); every figure is a server
   * aggregate formatted here, never summed. Ranges are business-zone keys in
   * the URL (`?from&to`, `?compare=prev|week`). MANAGER and above; anyone
   * else gets the restricted state and no request is made.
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
      ? m.dash_an_preset_range({ preset: presetName ?? '', range: rangeWords })
      : rangeWords,
  );
  const isDefaultRange = $derived(period.preset === ANALYTICS_DEFAULT_PRESET);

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
    const def = analyticsPresetPeriod(ANALYTICS_DEFAULT_PRESET, today);
    setParams({
      from: from === def.from && to === def.to ? null : from,
      to: from === def.from && to === def.to ? null : to,
      compare: compare === 'prev' ? 'prev' : keepWeek ? 'week' : null,
    });
  }
  const backToDefault = () => setParams({ from: null, to: null, compare: null });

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
  /** QA P3-4: a payment method in the UI language (the server sends English labels). */
  const methodLabel = (r: { key: string; label: string }) => {
    const word = tenderLabel(r.key);
    return word === r.key ? r.label : word;
  };
  const methods = createQuery(() => breakdown('method'));
  const items = createQuery(() => breakdown('item', { limit: 10, sort: rank }));
  const categories = createQuery(() => breakdown('category', { limit: 8, sort: rank }));
  const staff = createQuery(() => breakdown('staff', { limit: 50 }));
  const heat = createQuery(() => ({
    queryKey: analyticsKeys.heatmap(businessId, period.from, period.to),
    queryFn: () => fetchHeatmap(client, businessId, period.from, period.to),
    enabled: on && !!access?.sections.heatmap,
  }));

  const showSources = $derived(
    (sources.data?.rows.filter((r) => (r.count ?? 0) > 0 || r.value !== 0).length ?? 0) >= 2,
  );
  // UI-4h: where the money came in, by channel and payment method (the
  // report builder's own query; payments split by method server-side).
  const flowQuery = $derived<ReportQuery>({
    dimensions: ['orderSource', 'paymentMethod'],
    metrics: ['grossSales'],
    filters: { from: period.from, to: period.to },
  });
  const flow = createQuery(() => ({
    queryKey: reportKeys.result(businessId, flowQuery),
    queryFn: () => runReport(client, businessId, flowQuery),
    enabled: on && !!access?.sections.flow && showSources,
    retry: false,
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
  const fm = (v: number) => formatMoney(v, cur);
  const n = (v: number) => v.toLocaleString('en-IN');
  const cmp = $derived(sales.data?.comparison ?? trend.data?.comparison ?? null);
  const cmpWords = $derived(cmp ? comparisonLabel(cmp) : '');
  const asOf = $derived(sales.data ? formatTime(sales.data.asOf, { timeZone: tz }) : null);
  const historyHref = (status: string) =>
    `${base}/orders/history?date=${period.from}..${period.to}&status=${status}`;

  // ── an09 summary ─────────────────────────────────────────────────────
  const s = $derived(sales.data);
  /** Nothing billed or refunded in the range or its comparison: no wall of zeros. */
  const noSales = $derived(
    !!s &&
      s.figures.bills.value === 0 &&
      s.figures.refunds.value === 0 &&
      s.figures.bills.compare.previous === 0 &&
      s.figures.refunds.compare.previous === 0,
  );
  const vs = (current: number | null, previous: number | null | undefined, up = true) =>
    deltaText(current, previous ?? null, { vs: cmpWords, higherIsBetter: up });
  const cancelDelta = $derived.by<KpiDelta | null>(() => {
    const change = s?.figures.cancellationRate?.compare?.change ?? null;
    if (change === null) return null;
    if (change === 0) return { text: m.dash_an_no_change(), tone: 'neutral', direction: 'flat' };
    return {
      text: `${change > 0 ? '+' : '−'}${pointsWords(change)} ${cmpWords}`,
      tone: change > 0 ? 'destructive' : 'success',
      direction: change > 0 ? 'up' : 'down',
    };
  });

  // ── an10 trend ───────────────────────────────────────────────────────
  let trendView = $state<'chart' | 'calendar' | 'table'>('chart');
  const t = $derived(trend.data);
  const ghostName = $derived(
    !t
      ? m.dash_previous_period()
      : t.comparison.mode === 'previous_period'
        ? m.dash_previous_period()
        : m.dash_an_same_days_last_week(),
  );
  const trendData = $derived<TrendDatum[]>(
    (t?.points ?? []).map((p) => ({
      id: p.from,
      label: bucketLabel(p),
      longLabel: bucketLongLabel(p),
      value: p.netSales,
      ghost: p.previous.netSales,
      display: { value: fm(p.netSales), ghost: fm(p.previous.netSales) },
    })),
  );
  /** A calendar earns its place on a run of days (which days were strong). */
  const canCalendar = $derived(t?.grain === 'day' && (t?.points.length ?? 0) >= 7);
  const shownTrendView = $derived(trendView === 'calendar' && !canCalendar ? 'chart' : trendView);
  const calendarDays = $derived(
    (t?.points ?? []).map((p) => ({
      date: p.from,
      value: p.netSales,
      display: fm(p.netSales),
      short: formatMoneyCompact(p.netSales, cur),
    })),
  );
  type TrendPoint = TrendData['points'][number];
  const trendModel = createDataTable<TrendPoint>({
    get data() {
      return t?.points ?? [];
    },
    getRowId: (p) => p.from,
    features: { sorting: true },
    columns: [
        textColumn<TrendPoint>({
          id: 'day',
          // Columns are built once: one word for a day or a week.
          header: m.dash_ui4h_an_date(),
          value: (p) => bucketLongLabel(p),
          primary: true,
          def: { sortingFn: (a, b) => a.original.from.localeCompare(b.original.from) },
        }),
        countColumn<TrendPoint>({ id: 'bills', header: m.dash_an_bills(), count: (p) => p.bills }),
        moneyColumn<TrendPoint>({
          id: 'gross',
          header: m.dash_an_gross_sales(),
          amount: (p) => p.grossSales,
          currency: () => cur,
        }),
        moneyColumn<TrendPoint>({
          id: 'refunds',
          header: m.dash_an_refunds(),
          amount: (p) => p.refunds,
          currency: () => cur,
        }),
        moneyColumn<TrendPoint>({
          id: 'net',
          header: m.dash_net_sales(),
          amount: (p) => p.netSales,
          currency: () => cur,
          sub: (p) => m.dash_ui4h_an_was({ amount: fm(p.previous.netSales) }),
        }),
    ],
  });

  // ── an10 payment mix and sources ─────────────────────────────────────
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
    display: fm(r.value),
    tone,
    hint: hint ?? null,
  });
  const methodParts = (d: BreakdownData) =>
    d.rows
      .filter((r) => (r.grossSales ?? 0) > 0)
      .map((r) => ({
        id: r.key,
        label: methodLabel(r),
        value: r.grossSales ?? 0,
        display: fm(r.grossSales ?? 0),
        tone: METHOD_TONES[r.key] ?? 8,
      }));
  const refundWords = (d: BreakdownData) => {
    const rows = d.rows.filter((r) => (r.refunds ?? 0) > 0);
    if (!rows.length) return null;
    return m.dash_ui4h_an_refunded_by({
      list: rows.map((r) => `${methodLabel(r)} ${fm(r.refunds ?? 0)}`).join(', '),
    });
  };
  /** Ids without ":" (a sankey drops a column on one, VIZ-4 known bug). */
  const nodeId = (side: 's' | 'p', key: string) => `${side}-${key.replace(/[^\w-]/g, '_')}`;
  const flowView = $derived.by<{ nodes: FlowNode[]; links: FlowLink[] } | null>(() => {
    const r: ReportResult | undefined = flow.data;
    if (!r) return null;
    const nodes = new Map<string, FlowNode>();
    const links: FlowLink[] = [];
    for (const row of r.rows) {
      const v = row.metrics.grossSales ?? 0;
      if (!(v > 0)) continue;
      const [sk, pk] = row.keys;
      const [sl, pl] = row.labels;
      if (!sk || !pk) continue;
      const a = nodeId('s', sk);
      const b = nodeId('p', pk);
      if (!nodes.has(a)) nodes.set(a, { id: a, label: sl ?? sk, tone: SOURCE_TONES[sk] ?? 5 });
      if (!nodes.has(b))
        nodes.set(b, { id: b, label: methodLabel({ key: pk, label: pl ?? pk }), tone: METHOD_TONES[pk] ?? 8 });
      links.push({ source: a, target: b, value: v, display: fm(v) });
    }
    const sides = [...nodes.keys()];
    const left = sides.filter((x) => x.startsWith('s-')).length;
    const right = sides.length - left;
    // A flow with one channel or one method is just the donut again.
    return left >= 2 && right >= 1 ? { nodes: [...nodes.values()], links } : null;
  });

  // ── an11 items, categories, heatmap ──────────────────────────────────
  const itemBars = (d: BreakdownData, tone: BarListItem['tone']): BarListItem[] =>
    d.rows.map((r) => ({
      id: r.key,
      label: r.label,
      value: rank === 'quantity' ? (r.quantity ?? 0) : r.value,
      display:
        rank === 'quantity' ? m.dash_an_sold({ shown: n(r.quantity ?? 0) }) : fm(r.value),
      hint: rank === 'quantity' ? fm(r.value) : m.dash_an_sold({ shown: n(r.quantity ?? 0) }),
      // Item rows carry the menu photo; category rows have no key, so no thumbnails.
      ...(r.image !== undefined && { image: cloudImage(r.image, 'thumb') }),
      tone,
    }));
  const itemTotal = (d: BreakdownData) =>
    rank === 'quantity' ? (d.total.quantity ?? 0) : d.total.value;
  const otherWords = (d: BreakdownData, kind: 'item' | 'category') =>
    d.other
      ? m.dash_an_and_other({
          others:
            kind === 'item'
              ? m.dash_count_other_items({ count: d.other.rows, shown: n(d.other.rows) })
              : m.dash_count_other_categories({ count: d.other.rows, shown: n(d.other.rows) }),
          amount:
            rank === 'quantity'
              ? m.dash_an_sold({ shown: n(d.other.quantity ?? 0) })
              : fm(d.other.value),
        })
      : null;
  const categoryTiles = (d: BreakdownData) =>
    d.rows
      .map((r, i) => ({
        id: r.key || `cat-${i}`,
        label: r.label,
        value: rank === 'quantity' ? (r.quantity ?? 0) : r.value,
        display:
          rank === 'quantity' ? m.dash_an_sold({ shown: n(r.quantity ?? 0) }) : fm(r.value),
      }))
      .filter((x) => x.value > 0);

  let heatMode = $state<'orders' | 'sales'>('orders');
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
          ? { value: c?.value ?? 0, display: fm(c?.value ?? 0) }
          : { value: orders, display: resourceCount(orders, ordersWord) };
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
      m.dash_an_mondays,
      m.dash_an_tuesdays,
      m.dash_an_wednesdays,
      m.dash_an_thursdays,
      m.dash_an_fridays,
      m.dash_an_saturdays,
      m.dash_an_sundays,
    ][top.weekday - 1];
    return m.dash_an_busiest({
      day: day?.() ?? '',
      from: `${String(top.hour).padStart(2, '0')}:00`,
      to: `${String((top.hour + 1) % 24).padStart(2, '0')}:00`,
    });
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
  const zone = $derived(tz.split('/').pop()?.replace(/_/g, ' ') ?? '');

  // ── an12 staff ───────────────────────────────────────────────────────
  let staffView = $state<'chart' | 'table'>('chart');
  const quietName = (r: BreakdownRow) => r.key === 'none' || r.label === 'Removed staff';
  const staffBars = (d: BreakdownData): BarListItem[] =>
    d.rows
      .filter((r) => r.value > 0)
      .slice(0, 10)
      .map((r, i) => ({
        id: r.key,
        label: r.label,
        value: r.value,
        display: fm(r.value),
        hint: m.dash_ui4h_an_staff_hint({
          bills: m.dash_count_bills({ count: r.count ?? 0, shown: n(r.count ?? 0) }),
          average: r.averageBill === null ? '—' : fm(r.averageBill),
        }),
        tone: quietName(r) ? 8 : i === 0 ? 1 : 2,
      }));
  const staffModel = createDataTable<BreakdownRow>({
    get data() {
      return staff.data?.rows ?? [];
    },
    getRowId: (r) => r.key,
    features: { sorting: true },
    initialState: { sorting: [{ id: 'net', desc: true }] },
    columns: [
      textColumn<BreakdownRow>({
        id: 'name',
        header: m.dash_an_staff(),
        value: (r) => r.label,
        primary: true,
        def: { size: 220 },
      }),
      countColumn<BreakdownRow>({
        id: 'bills',
        header: m.dash_an_bills(),
        count: (r) => r.count ?? 0,
      }),
      moneyColumn<BreakdownRow>({
        id: 'gross',
        header: m.dash_an_gross_sales(),
        amount: (r) => r.grossSales ?? 0,
        currency: () => cur,
        def: { meta: { hideOnMobile: true } },
      }),
      moneyColumn<BreakdownRow>({
        id: 'refunds',
        header: m.dash_an_refunds(),
        amount: (r) => r.refunds ?? 0,
        currency: () => cur,
        def: { meta: { hideOnMobile: true } },
      }),
      moneyColumn<BreakdownRow>({
        id: 'net',
        header: m.dash_net_sales(),
        amount: (r) => r.value,
        currency: () => cur,
      }),
      moneyColumn<BreakdownRow>({
        id: 'avg',
        header: m.dash_avg_bill(),
        amount: (r) => r.averageBill,
        currency: () => cur,
      }),
    ],
  });

  // ── an12 costs ───────────────────────────────────────────────────────
  const costs = $derived(s?.costs ?? null);
  const hasCosts = $derived(
    !!costs &&
      (costs.profit !== null ||
        costs.costOfSales !== null ||
        costs.wastage !== null ||
        costs.expenses !== null),
  );
</script>

<svelte:head><title>{m.dash_an_head_title({ business: business?.name ?? '' })}</title></svelte:head>

{#snippet quiet(text: string)}
  <p class="border-y py-8 text-center text-sm text-muted-foreground">{text}</p>
{/snippet}

{#snippet listSkeleton(rows: number)}
  <div class="flex flex-col gap-4" aria-hidden="true">
    {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
      <div class="flex flex-col gap-2">
        <div class="flex justify-between gap-4">
          <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-20" />
        </div>
        <Skeleton class="h-1.5 w-full" />
      </div>
    {/each}
  </div>
{/snippet}

{#snippet viewSwitch(
  label: string,
  value: string,
  options: { value: string; label: string }[],
  set: (v: string) => void,
)}
  <SegmentedControl size="touch" aria-label={label} {value} {options} onValueChange={set} />
{/snippet}

{#if business && access && !access.allowed}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.dash_an_title()} />
    <PageEmpty
      kind="restricted"
      title={m.dash_an_forbidden_title()}
      description={m.dash_an_forbidden_body()}
    />
  </div>
{:else if business && access}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8" data-analytics>
    <PageHeader title={m.dash_an_title()}>
      {#snippet meta()}
        {cmpWords ? m.dash_an_range_cmp({ range: rangeLabel, comparison: cmpWords }) : rangeLabel}
        {#if asOf}<span aria-hidden="true"> · </span>{m.dash_as_of({ time: asOf })}{/if}
      {/snippet}
      {#snippet actions()}
        <SegmentedControl
          size="touch"
          aria-label={m.dash_an_compare_with()}
          value={compareShown}
          options={[
            { value: 'prev', label: m.dash_an_vs_previous() },
            ...(canCompareWeek(period) ? [{ value: 'week', label: m.dash_an_vs_last_week() }] : []),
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
        {#if access.links.reportExport && !noSales}
          <Button
            href="{apiBase}{reportExportPath(business.id, period.from, period.to)}"
            download
            variant="outline"
          >
            <Icon name="download" size={16} />{m.dash_an_export()}
          </Button>
        {/if}
      {/snippet}
    </PageHeader>

    <!-- an09: the summary, each figure with its server delta. -->
    <div class="flex flex-col gap-3" data-section="strip">
      <SectionView
        state={salesState}
        noun={m.dash_noun_sales()}
        onRetry={() => void sales.refetch()}
        retrying={sales.isFetching}
      >
        {#snippet loading()}
          <KpiGrid label={m.dash_sales_range({ range: rangeLabel })} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.dash_net_sales()} value="" loading>
                <Skeleton class="h-8 w-full" />
              </Kpi>
            {/snippet}
            <Kpi label={m.dash_an_bills()} value="" loading />
            <Kpi label={m.dash_avg_bill()} value="" loading />
            <Kpi label={m.dash_an_refunds()} value="" loading />
            <Kpi label={m.dash_an_cancel_rate()} value="" loading />
          </KpiGrid>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(d)}
          {@const f = d.figures}
          {#if noSales}
            {#if isDefaultRange}
              <PageEmpty
                kind="first-run"
                icon="analytics"
                title={m.dash_ui4h_an_empty_title()}
                description={m.dash_ui4h_an_empty_body({ noun: resourceNounOne(ordersWord) })}
                action={{ label: m.dash_ui4h_an_open_pos(), href: `${base}/pos`, icon: 'pos' }}
              />
            {:else}
              <PageEmpty
                kind="filtered"
                icon="date"
                title={m.dash_ui4h_an_none_title({ range: rangeLabel })}
                description={m.dash_ui4h_an_none_body()}
              >
                {#snippet actions()}
                  <Button variant="outline" onclick={backToDefault}
                    >{m.dash_ui4h_an_back_default()}</Button
                  >
                {/snippet}
              </PageEmpty>
            {/if}
          {:else}
            <KpiGrid label={m.dash_sales_range({ range: rangeLabel })}>
              {#snippet lead()}
                <Kpi
                  emphasis="lead"
                  label={m.dash_net_sales()}
                  amount={f.netSales.value}
                  currency={cur}
                  tone={f.netSales.value < 0 ? 'destructive' : 'default'}
                  delta={vs(f.netSales.value, f.netSales.compare.previous)}
                  sub={f.refunds.value > 0
                    ? m.dash_an_billed({ amount: fm(f.grossSales.value) })
                    : null}
                  action={access.links.reports
                    ? {
                        href: `${base}/dashboard/reports?from=${period.from}&to=${period.to}`,
                        label: m.dash_an_view_report(),
                      }
                    : null}
                >
                  {#if (t?.points.length ?? 0) > 1}
                    <Sparkline values={t?.points.map((p) => p.netSales) ?? []} class="h-10 w-full" />
                  {/if}
                </Kpi>
              {/snippet}
              <Kpi
                label={m.dash_an_bills()}
                value={n(f.bills.value)}
                delta={vs(f.bills.value, f.bills.compare.previous)}
                sub={m.dash_an_placed({ orders: resourceCount(d.orders.orders, ordersWord) })}
                action={access.links.orders
                  ? { href: historyHref('completed'), label: m.dash_ui4h_an_see_bills() }
                  : null}
              />
              <Kpi
                label={m.dash_avg_bill()}
                amount={f.averageBill.value}
                currency={cur}
                value={f.averageBill.value === null ? '—' : undefined}
                delta={f.averageBill.compare
                  ? vs(f.averageBill.value, f.averageBill.compare.previous)
                  : null}
                sub={d.summary.tax > 0 ? m.dash_an_tax_included({ amount: fm(d.summary.tax) }) : null}
              />
              <!-- One tile each; a zero that needs nothing is one quiet line (archetypes §3). -->
              <Kpi
                label={m.dash_an_refunds()}
                amount={f.refunds.value}
                currency={cur}
                quietLine={f.refunds.value > 0 ? null : m.dash_ui4h_an_no_refunds()}
                delta={vs(f.refunds.value, f.refunds.compare.previous, false)}
                sub={d.summary.creditNotes > 0
                  ? m.dash_count_credit_notes({
                      count: d.summary.creditNotes,
                      shown: n(d.summary.creditNotes),
                    })
                  : null}
              />
              {@const rate = f.cancellationRate}
              <Kpi
                label={m.dash_an_cancel_rate()}
                value={rate?.value == null
                  ? '—'
                  : m.dash_an_percent({ value: rate.value.toLocaleString('en-IN') })}
                quietLine={rate && rate.cancelled > 0
                  ? null
                  : m.dash_ui4h_an_no_cancelled({ nouns: resourceNoun(ordersWord) })}
                tone={cancelDelta?.tone === 'destructive' ? 'warning' : 'default'}
                delta={cancelDelta}
                sub={rate
                  ? m.dash_an_of_total({ value: rate.cancelled, total: n(rate.created) })
                  : null}
                action={access.links.orders && rate && rate.cancelled > 0
                  ? { href: historyHref('cancelled'), label: m.dash_ui4h_an_see_cancelled() }
                  : null}
              />
            </KpiGrid>
            {#if d.summary.discounts > 0 || d.summary.serviceCharge > 0 || d.excluded.count > 0}
              <p class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {#if d.summary.discounts > 0}<span
                    >{m.dash_an_discounts({ amount: fm(d.summary.discounts) })}</span
                  >{/if}
                {#if d.summary.serviceCharge > 0}<span
                    >{m.dash_an_service_charge({ amount: fm(d.summary.serviceCharge) })}</span
                  >{/if}
                {#if d.excluded.count > 0}<span
                    >{m.dash_an_excluded({
                      count: d.excluded.count,
                      shown: n(d.excluded.count),
                      currencies: d.excluded.currencies.join(', '),
                      currency: cur,
                    })}</span
                  >{/if}
              </p>
            {/if}
          {/if}
        {/snippet}
      </SectionView>
    </div>

    {#if access.planLocked}
      <!-- plans v2: everything below the summary is full analytics (Growth). -->
      <PageEmpty
        kind="locked"
        title={m.dash_an_full_analytics()}
        description={m.dash_an_locked_body()}
        action={access.owner
          ? { label: m.billing_see_plans(), href: `${base}/settings/billing` }
          : null}
      />
    {/if}

    {#if !noSales}
      <!-- an10: the trend with the comparison period as its ghost. -->
      {#if access.sections.trend}
        <Section
          title={t?.grain === 'week' ? m.dash_an_net_by_week() : m.dash_an_net_by_day()}
          description={t ? m.dash_an_trend_sub({ ghost: ghostName.toLowerCase() }) : undefined}
        >
          {#snippet actions()}
            {@render viewSwitch(
              m.dash_an_trend_as(),
              shownTrendView,
              [
                { value: 'chart', label: m.dash_an_chart() },
                ...(canCalendar ? [{ value: 'calendar', label: m.dash_ui4h_an_calendar() }] : []),
                { value: 'table', label: m.dash_an_table() },
              ],
              (v) => (trendView = v === 'table' ? 'table' : v === 'calendar' ? 'calendar' : 'chart'),
            )}
          {/snippet}
          <div data-section="trend">
            <SectionView
              state={trendState}
              noun={m.dash_noun_trend()}
              onRetry={() => void trend.refetch()}
            >
              {#snippet loading()}<Skeleton class="h-56 w-full rounded-lg" />{/snippet}
              {#snippet empty()}{/snippet}
              {#snippet data(d)}
                {#if d.total.bills === 0 && d.previousTotal.bills === 0}
                  {@render quiet(m.dash_an_no_bills_both())}
                {:else if shownTrendView === 'calendar'}
                  <CalendarHeatmap
                    label={m.dash_ui4h_an_calendar_label({ range: rangeLabel })}
                    description={m.dash_ui4h_an_calendar_sub()}
                    days={calendarDays}
                    timeZone={tz}
                    from={period.from}
                    to={period.to}
                    layout={d.points.length <= 42 ? 'month' : 'weeks'}
                    valueLabel={m.dash_net_sales()}
                    scale={{ kind: 'money', currency: cur }}
                  />
                {:else if shownTrendView === 'table'}
                  <DataTable
                    model={trendModel}
                    label={d.grain === 'week'
                      ? m.dash_an_trend_week_caption({ range: rangeLabel })
                      : m.dash_an_trend_day_caption({ range: rangeLabel })}
                    stickyFirstColumn
                  />
                  <p class="mt-3 text-xs text-muted-foreground">
                    {m.dash_ui4h_an_total_line({
                      bills: m.dash_count_bills({ count: d.total.bills, shown: n(d.total.bills) }),
                      amount: fm(d.total.netSales),
                      previous: fm(d.previousTotal.netSales),
                    })}
                  </p>
                {:else}
                  <TrendChart
                    label={d.grain === 'week'
                      ? m.dash_an_trend_week_label({ range: rangeLabel, comparison: cmpWords })
                      : m.dash_an_trend_day_label({ range: rangeLabel, comparison: cmpWords })}
                    categoryLabel={d.grain === 'week' ? m.dash_an_week() : m.dash_an_day()}
                    valueLabel={m.dash_net_sales()}
                    ghostLabel={ghostName}
                    pendingTail={d.open}
                    data={trendData}
                    formatTick={(v) => formatMoneyCompact(v, cur)}
                  />
                {/if}
              {/snippet}
            </SectionView>
          </div>
        </Section>
      {/if}

      {#if access.sections.breakdown}
        <div class="grid gap-10 xl:grid-cols-2">
          <!-- an10: payment mix, Finance's cash-basis summary. -->
          <Section title={m.dash_an_by_method()} description={m.dash_an_by_method_sub()}>
            {#snippet actions()}
              {#if access.links.payments}
                <Button
                  variant="ghost"
                  href="{base}/payments?from={period.from}&to={period.to}"
                  >{m.dash_an_payments()}<Icon name="chevron-right" size={16} /></Button
                >
              {/if}
            {/snippet}
            <div data-section="methods">
              <SectionView
                state={methodsState}
                noun={m.dash_noun_payment_mix()}
                onRetry={() => void methods.refetch()}
              >
                {#snippet loading()}<Skeleton class="h-56 w-full rounded-lg" />{/snippet}
                {#snippet empty()}{@render quiet(m.dash_an_no_payments())}{/snippet}
                {#snippet data(d)}
                  <DonutChart
                    label={m.dash_an_taken_by_method_label({ range: rangeLabel })}
                    data={methodParts(d)}
                    scale={{ kind: 'money', currency: cur }}
                    centerLabel={m.dash_ui4h_an_taken()}
                    itemLabel={m.dash_rep_method()}
                    valueLabel={m.dash_ui4h_an_taken()}
                  />
                  {#if refundWords(d)}
                    <p class="mt-3 text-xs text-muted-foreground">{refundWords(d)}</p>
                  {/if}
                {/snippet}
              </SectionView>
            </div>
          </Section>

          <!-- an10: where sales came from; a flow into how it was paid. -->
          {#if sources.isPending || sources.isError || showSources}
            <Section
              title={flowView ? m.dash_ui4h_an_flow_title() : m.dash_an_by_source()}
              description={flowView ? m.dash_ui4h_an_flow_sub() : m.dash_an_by_source_sub()}
            >
              <div data-section="sources">
                <SectionView
                  state={sourcesState}
                  noun={m.dash_noun_sources()}
                  onRetry={() => void sources.refetch()}
                >
                  {#snippet loading()}{@render listSkeleton(3)}{/snippet}
                  {#snippet empty()}{@render quiet(m.dash_an_no_bills())}{/snippet}
                  {#snippet data(d)}
                    {#if flowView}
                      <SankeyChart
                        label={m.dash_ui4h_an_flow_label({ range: rangeLabel })}
                        nodes={flowView.nodes}
                        links={flowView.links}
                        scale={{ kind: 'money', currency: cur }}
                        valueLabel={m.dash_ui4h_an_taken()}
                      />
                    {:else}
                      <BarList
                        label={m.dash_an_by_source_label({ range: rangeLabel })}
                        total={d.total.value}
                        items={d.rows.map((r) =>
                          toBar(
                            r,
                            SOURCE_TONES[r.key] ?? 5,
                            r.count !== null
                              ? m.dash_count_bills({ count: r.count, shown: n(r.count) })
                              : null,
                          ),
                        )}
                      />
                    {/if}
                  {/snippet}
                </SectionView>
              </div>
            </Section>
          {/if}
        </div>

        <!-- an11: what sold. -->
        <Section title={m.dash_an_what_sold()} description={m.dash_an_what_sold_sub()}>
          {#snippet actions()}
            {@render viewSwitch(
              m.dash_an_rank_by(),
              rank,
              [
                { value: 'quantity', label: m.dash_an_quantity() },
                { value: 'value', label: m.dash_item_sales() },
              ],
              (v) => (rank = v === 'value' ? 'value' : 'quantity'),
            )}
          {/snippet}
          <div class="grid gap-10 xl:grid-cols-2" data-section="items">
            <div class="flex min-w-0 flex-col gap-3">
              <h3 class="text-sm font-medium text-foreground">{m.dash_top_items()}</h3>
              <SectionView
                state={itemsState}
                noun={m.dash_noun_items()}
                level={3}
                onRetry={() => void items.refetch()}
              >
                {#snippet loading()}{@render listSkeleton(6)}{/snippet}
                {#snippet empty()}{@render quiet(m.dash_an_nothing_sold())}{/snippet}
                {#snippet data(d)}
                  <BarList
                    label={rank === 'quantity'
                      ? m.dash_an_top_items_qty({ range: rangeLabel })
                      : m.dash_an_top_items_value({ range: rangeLabel })}
                    items={itemBars(d, 1)}
                    total={itemTotal(d)}
                  />
                  {#if otherWords(d, 'item')}<p class="text-xs text-muted-foreground">
                      {otherWords(d, 'item')}
                    </p>{/if}
                {/snippet}
              </SectionView>
            </div>
            <div class="flex min-w-0 flex-col gap-3">
              <h3 class="text-sm font-medium text-foreground">{m.dash_categories()}</h3>
              <SectionView
                state={catsState}
                noun={m.dash_noun_categories()}
                level={3}
                onRetry={() => void categories.refetch()}
              >
                {#snippet loading()}<Skeleton class="h-64 w-full rounded-lg" />{/snippet}
                {#snippet empty()}{@render quiet(m.dash_an_nothing_sold())}{/snippet}
                {#snippet data(d)}
                  <TreemapChart
                    label={rank === 'quantity'
                      ? m.dash_an_cats_qty({ range: rangeLabel })
                      : m.dash_an_cats_value({ range: rangeLabel })}
                    items={categoryTiles(d)}
                    scale={rank === 'quantity' ? { kind: 'count' } : { kind: 'money', currency: cur }}
                    tone={2}
                    itemLabel={m.dash_rep_category()}
                    valueLabel={rank === 'quantity' ? m.dash_an_quantity() : m.dash_item_sales()}
                    height="h-64"
                  />
                  {#if otherWords(d, 'category')}<p class="text-xs text-muted-foreground">
                      {otherWords(d, 'category')}
                    </p>{/if}
                {/snippet}
              </SectionView>
            </div>
          </div>
          {#snippet footnote()}
            {#if s && s.voids.lines > 0}
              <span class="flex items-center gap-2" data-voids>
                <Icon name="minus-circle" size={16} />
                {m.dash_an_voided({
                  lines: m.dash_count_lines({ count: s.voids.lines, shown: n(s.voids.lines) }),
                  noun: resourceNoun(ordersWord),
                  amount: fm(s.voids.value),
                })}
              </span>
            {/if}
          {/snippet}
        </Section>
      {/if}

      <!-- an11: when it's busy, by time ordered. -->
      {#if access.sections.heatmap}
        <Section
          title={m.dash_an_busy()}
          description={busiest
            ? m.dash_an_busy_sub_busiest({ noun: resourceNounOne(ordersWord), zone, busiest })
            : m.dash_an_busy_sub({ noun: resourceNounOne(ordersWord), zone })}
        >
          {#snippet actions()}
            {#if heat.data?.enoughHistory && heat.data.totalOrders > 0}
              {@render viewSwitch(
                m.dash_chart_show(),
                heatMode,
                [
                  { value: 'orders', label: resourceCountWord(ordersWord) },
                  { value: 'sales', label: m.dash_sales() },
                ],
                (v) => (heatMode = v === 'sales' ? 'sales' : 'orders'),
              )}
            {/if}
          {/snippet}
          <div data-section="heatmap">
            <SectionView
              state={heatState}
              noun={m.dash_noun_busy_hours()}
              onRetry={() => void heat.refetch()}
            >
              {#snippet loading()}
                <div
                  class="grid gap-[3px] pt-5"
                  style:grid-template-columns="2.25rem repeat(14, minmax(0, 1fr))"
                  aria-hidden="true"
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
                      ? m.dash_an_needs_history_from({
                          noun: resourceNoun(ordersWord),
                          date: historyFrom ?? '',
                        })
                      : m.dash_an_needs_history({ noun: resourceNoun(ordersWord) }),
                  )}
                {:else if d.totalOrders === 0}
                  {@render quiet(m.dash_no_noun_period({ noun: resourceNoun(ordersWord) }))}
                {:else if heatView}
                  <Heatmap
                    label={m.dash_an_weekday_hour({
                      noun: heatMode === 'sales' ? m.dash_sales() : resourceCountWord(ordersWord),
                      range: rangeLabel,
                    })}
                    rows={heatView.rows}
                    columns={heatView.columns}
                    cells={heatCells}
                    emptyLabel={m.ui_heatmap_none()}
                    formatLegend={heatMode === 'sales'
                      ? (v) => formatMoneyCompact(v, cur)
                      : (v) => String(Math.max(1, Math.round(v)))}
                  />
                  <p class="mt-3 text-xs text-muted-foreground">
                    {heatMode === 'sales'
                      ? m.dash_an_totals_over_worth({
                          range: rangeLabel.toLowerCase().startsWith('last')
                            ? rangeLabel.toLowerCase()
                            : rangeLabel,
                          orders: resourceCount(d.totalOrders, ordersWord),
                          amount: fm(d.totalValue),
                        })
                      : m.dash_an_totals_over({
                          range: rangeLabel.toLowerCase().startsWith('last')
                            ? rangeLabel.toLowerCase()
                            : rangeLabel,
                          orders: resourceCount(d.totalOrders, ordersWord),
                        })}
                  </p>
                {/if}
              {/snippet}
            </SectionView>
          </div>
        </Section>
      {/if}

      <!-- an12: people. -->
      {#if access.sections.breakdown}
        <Section
          title={m.dash_an_by_staff()}
          description={m.dash_an_by_staff_sub({ noun: resourceNounOne(ordersWord) })}
        >
          {#snippet actions()}
            {@render viewSwitch(
              m.dash_ui4h_an_staff_as(),
              staffView,
              [
                { value: 'chart', label: m.dash_an_chart() },
                { value: 'table', label: m.dash_an_table() },
              ],
              (v) => (staffView = v === 'table' ? 'table' : 'chart'),
            )}
            {#if access.links.team}
              <Button variant="ghost" href="{base}/team"
                >{m.dash_an_team()}<Icon name="chevron-right" size={16} /></Button
              >
            {/if}
          {/snippet}
          <div data-section="staff">
            <SectionView
              state={staffState}
              noun={m.dash_noun_staff()}
              onRetry={() => void staff.refetch()}
            >
              {#snippet loading()}
                <TableSkeleton
                  columns={[{}, { numeric: true }, { numeric: true }, { numeric: true }]}
                  rows={4}
                  label={m.dash_an_by_staff()}
                />
              {/snippet}
              {#snippet empty()}{@render quiet(m.dash_an_no_bills())}{/snippet}
              {#snippet data(d)}
                {#if staffView === 'chart'}
                  <BarList
                    label={m.dash_an_by_staff_caption({ range: rangeLabel })}
                    items={staffBars(d)}
                    total={d.total.value}
                  />
                {:else}
                  <DataTable
                    model={staffModel}
                    label={m.dash_an_by_staff_caption({ range: rangeLabel })}
                    stickyFirstColumn
                  />
                {/if}
                <p class="mt-3 text-xs text-muted-foreground">
                  {m.dash_ui4h_an_staff_total({
                    bills: m.dash_count_bills({ count: d.total.count ?? 0, shown: n(d.total.count ?? 0) }),
                    amount: fm(d.total.value),
                  })}
                  {#if d.other}
                    {' '}{m.dash_ui4h_an_staff_other({
                      people: m.dash_count_other_people({ count: d.other.rows, shown: n(d.other.rows) }),
                      amount: fm(d.other.value),
                    })}
                  {/if}
                </p>
              {/snippet}
            </SectionView>
          </div>
          {#snippet footnote()}
            {#if s}
              <span class="flex flex-wrap gap-x-4 gap-y-1" data-customers>
                {#if s.customers.customers > 0}
                  <span
                    >{m.dash_an_with_bill({
                      customers: m.dash_count_customers({
                        count: s.customers.customers,
                        shown: n(s.customers.customers),
                      }),
                    })}</span
                  >
                  <span>{m.dash_an_new({ shown: n(s.customers.newCustomers) })}</span>
                  <span>{m.dash_an_returning({ shown: n(s.customers.returningCustomers) })}</span>
                  <span
                    >{m.dash_count_walk_in_bills({
                      count: s.customers.walkInBills,
                      shown: n(s.customers.walkInBills),
                    })}</span
                  >
                {:else}
                  <span>
                    {m.dash_an_no_customer({
                      bills: m.dash_count_walk_in_bills({
                        count: s.customers.walkInBills,
                        shown: n(s.customers.walkInBills),
                      }),
                    })}
                  </span>
                {/if}
              </span>
            {/if}
          {/snippet}
        </Section>
      {/if}

      {#if s && costs && hasCosts}
        <Section title={m.dash_an_costs_profit()}>
          <div data-section="costs">
            <KpiGrid label={m.dash_an_costs_profit_range({ range: rangeLabel })} plain>
              {#if costs.profit !== null}
                  <Kpi
                    label={costs.profitIncludesStockCost
                      ? m.dash_an_profit()
                      : m.dash_an_profit_before_stock()}
                    amount={costs.profit}
                    currency={cur}
                    tone={costs.profit < 0 ? 'destructive' : 'default'}
                    sub={m.dash_an_profit_on({ amount: fm(s.summary.taxableValue) })}
                  />
              {/if}
              {#if costs.expenses !== null && costs.profit !== null}
                <Kpi
                  label={m.dash_an_expenses()}
                  amount={costs.expenses}
                  currency={cur}
                  sub={m.dash_an_expenses_title()}
                  action={access.links.expenses
                    ? {
                        href: `${base}/expenses/range?from=${period.from}&to=${period.to}`,
                        label: m.dash_an_view_details(),
                      }
                    : null}
                />
              {/if}
              {#if costs.costOfSales !== null}
                <Kpi
                  label={m.dash_an_cost_of_sales()}
                  amount={costs.costOfSales}
                  currency={cur}
                  sub={costs.costOfSalesPartial
                    ? m.dash_an_some_no_cost()
                    : m.dash_an_cost_of_sales_title()}
                  subTone={costs.costOfSalesPartial ? 'warning' : 'default'}
                  action={access.links.variance
                    ? {
                        href: `${base}/inventory/variance?from=${period.from}&to=${period.to}`,
                        label: m.dash_an_variance(),
                      }
                    : null}
                />
                <Kpi
                  label={m.dash_an_food_cost({ vertical: businessVertical() })}
                  value={costs.foodCostPct === null
                    ? '—'
                    : m.dash_an_percent({ value: costs.foodCostPct.toLocaleString('en-IN') })}
                  sub={costs.foodCostPct === null && costs.costOfSalesPartial
                    ? m.dash_an_needs_costs()
                    : m.dash_an_of_net_sales()}
                />
              {/if}
              {#if costs.wastage !== null && costs.wastage > 0}
                  <Kpi
                    label={m.dash_an_wastage()}
                    amount={costs.wastage}
                    currency={cur}
                    sub={m.dash_an_wastage_title()}
                    action={access.links.wastage
                      ? {
                          href: `${base}/inventory/wastage?from=${period.from}&to=${period.to}`,
                          label: m.dash_an_view_details(),
                        }
                      : null}
                  />
              {/if}
            </KpiGrid>
          </div>
        </Section>
      {/if}
    {/if}
  </div>
{/if}

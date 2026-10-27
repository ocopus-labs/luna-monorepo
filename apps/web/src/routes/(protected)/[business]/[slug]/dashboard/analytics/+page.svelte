<script lang="ts">
  import { tenderLabel } from '$lib/pos/tenders';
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
  import { m } from '@ocopus/i18n/messages';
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
  import { cloudImage } from '$lib/media/image';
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
      ? m.dash_an_preset_range({ preset: presetName ?? '', range: rangeWords })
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
  const cmp = $derived(sales.data?.comparison ?? trend.data?.comparison ?? null);
  const cmpWords = $derived(cmp ? comparisonLabel(cmp) : '');
  const asOf = $derived(sales.data ? formatTime(sales.data.asOf, { timeZone: tz }) : null);
  const historyHref = (status: string) =>
    `${base}/orders/history?date=${period.from}..${period.to}&status=${status}`;

  // ── an09 strip ───────────────────────────────────────────────────────
  const s = $derived(sales.data);
  const lead = $derived<Figure>({
    id: 'net',
    label: m.dash_net_sales(),
    title: m.dash_an_net_sales_title(),
    value: s ? fm(s.figures.netSales.value) : null,
    tone: s && s.figures.netSales.value < 0 ? 'destructive' : 'default',
    hint:
      s && s.figures.refunds.value > 0
        ? m.dash_an_billed({ amount: fm(s.figures.grossSales.value) })
        : null,
    // ANL-FR-47: Net sales → the reports hub, same range.
    link: access?.links.reports
      ? {
          href: `${base}/dashboard/reports?from=${period.from}&to=${period.to}`,
          label: m.dash_an_view_report(),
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
        label: m.dash_an_bills(),
        title: m.dash_an_bills_title(),
        value: f ? f.bills.value.toLocaleString('en-IN') : null,
        delta: f ? withContext(deltaView(f.bills.compare)) : null,
        link: access?.links.orders
          ? { href: historyHref('completed'), label: m.dash_an_view_details() }
          : null,
      },
      {
        id: 'avg',
        label: m.dash_avg_bill(),
        title: m.dash_owner_avg_bill_title(),
        value: f ? (f.averageBill.value === null ? '—' : fm(f.averageBill.value)) : null,
        delta: f ? withContext(deltaView(f.averageBill.compare)) : null,
      },
      {
        id: 'refunds',
        label: m.dash_an_refunds(),
        title: m.dash_an_refunds_title(),
        value: f ? fm(f.refunds.value) : null,
        hint:
          s && s.summary.creditNotes > 0
            ? m.dash_count_credit_notes({
                count: s.summary.creditNotes,
                shown: s.summary.creditNotes.toLocaleString('en-IN'),
              })
            : null,
        delta: f ? withContext(deltaView(f.refunds.compare, { higherIsBetter: false })) : null,
      },
      {
        id: 'cancel',
        label: m.dash_an_cancel_rate(),
        title: m.dash_an_cancel_rate_title({
          nouns: resourceNoun(ordersWord),
          noun: resourceNounOne(ordersWord),
        }),
        value: rate
          ? rate.value === null
            ? '—'
            : m.dash_an_percent({ value: rate.value.toLocaleString('en-IN') })
          : null,
        hint:
          rate && rate.created > 0
            ? m.dash_an_of_total({
                value: rate.cancelled,
                total: rate.created.toLocaleString('en-IN'),
              })
            : null,
        delta:
          rateChange === null
            ? null
            : rateChange === 0
              ? { direction: 'flat', amount: m.dash_an_no_change(), tone: 'muted' }
              : {
                  direction: rateChange > 0 ? 'up' : 'down',
                  amount: pointsWords(rateChange),
                  tone: rateChange > 0 ? 'destructive' : 'success',
                  context: cmpWords,
                },
        link:
          access?.links.orders && rate && rate.cancelled > 0
            ? { href: historyHref('cancelled'), label: m.dash_an_view_details() }
            : null,
      },
    ];
  });

  // ── an10 trend ───────────────────────────────────────────────────────
  let trendView = $state<'chart' | 'table'>('chart');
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
    display: fm(r.value),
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
        rank === 'quantity'
          ? m.dash_an_sold({ shown: (r.quantity ?? 0).toLocaleString('en-IN') })
          : fm(r.value),
      hint:
        rank === 'quantity'
          ? fm(r.value)
          : m.dash_an_sold({ shown: (r.quantity ?? 0).toLocaleString('en-IN') }),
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
              ? m.dash_count_other_items({
                  count: d.other.rows,
                  shown: d.other.rows.toLocaleString('en-IN'),
                })
              : m.dash_count_other_categories({
                  count: d.other.rows,
                  shown: d.other.rows.toLocaleString('en-IN'),
                }),
          amount:
            rank === 'quantity'
              ? m.dash_an_sold({ shown: (d.other.quantity ?? 0).toLocaleString('en-IN') })
              : fm(d.other.value),
        })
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
          ? { value: c?.value ?? 0, display: fm(c?.value ?? 0) }
          : {
              value: orders,
              display: resourceCount(orders, ordersWord),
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

  // ── an12 costs ───────────────────────────────────────────────────────
  const costs = $derived(s?.costs ?? null);
  const costFigures = $derived.by<Figure[]>(() => {
    const c = costs;
    if (!c) return [];
    const out: Figure[] = [];
    if (c.costOfSales !== null) {
      out.push({
        id: 'cogs',
        label: m.dash_an_cost_of_sales(),
        title: m.dash_an_cost_of_sales_title(),
        value: fm(c.costOfSales),
        hint: c.costOfSalesPartial ? m.dash_an_some_no_cost() : null,
        tone: c.costOfSalesPartial ? 'warning' : 'default',
        link: access?.links.variance
          ? {
              href: `${base}/inventory/variance?from=${period.from}&to=${period.to}`,
              label: m.dash_an_variance(),
            }
          : null,
      });
      out.push({
        id: 'food',
        label: m.dash_an_food_cost(),
        title: m.dash_an_food_cost_title(),
        value:
          c.foodCostPct === null
            ? '—'
            : m.dash_an_percent({ value: c.foodCostPct.toLocaleString('en-IN') }),
        hint:
          c.foodCostPct === null && c.costOfSalesPartial
            ? m.dash_an_needs_costs()
            : m.dash_an_of_net_sales(),
      });
    }
    if (c.wastage !== null) {
      out.push({
        id: 'waste',
        label: m.dash_an_wastage(),
        title: m.dash_an_wastage_title(),
        value: fm(c.wastage),
        link: access?.links.wastage
          ? {
              href: `${base}/inventory/wastage?from=${period.from}&to=${period.to}`,
              label: m.dash_an_view_details(),
            }
          : null,
      });
    }
    if (c.expenses !== null && c.profit !== null) {
      out.unshift({
        id: 'expenses',
        label: m.dash_an_expenses(),
        title: m.dash_an_expenses_title(),
        value: fm(c.expenses),
        link: access?.links.expenses
          ? {
              href: `${base}/expenses/range?from=${period.from}&to=${period.to}`,
              label: m.dash_an_view_details(),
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
          label: costs.profitIncludesStockCost
            ? m.dash_an_profit()
            : m.dash_an_profit_before_stock(),
          title: costs.profitIncludesStockCost
            ? m.dash_an_profit_title()
            : m.dash_an_profit_before_stock_title(),
          value: fm(costs.profit),
          tone: costs.profit < 0 ? 'destructive' : 'default',
          hint: m.dash_an_profit_on({ amount: fm(s?.summary.taxableValue ?? 0) }),
        }
      : null,
  );
  const costLead = $derived<Figure | null>(
    profitLead ?? (costFigures[0] ? { ...costFigures[0] } : null),
  );
  const costRest = $derived(profitLead ? costFigures : costFigures.slice(1));
</script>

<svelte:head><title>{m.dash_an_head_title({ business: business?.name ?? '' })}</title></svelte:head>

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
    title={m.dash_an_forbidden_title()}
    body={m.dash_an_forbidden_body()}
  />
{:else if business && access}
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-12 pb-24 sm:pb-8" data-analytics>
    <!-- Header: the range, the comparison, nothing else. -->
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.dash_an_title()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {cmpWords ? m.dash_an_range_cmp({ range: rangeLabel, comparison: cmpWords }) : rangeLabel}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <SegmentedControl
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
        {#if access.links.reportExport}
          <Button
            href="{apiBase}{reportExportPath(business.id, period.from, period.to)}"
            download
            variant="outline"
          >
            <Icon name="download" size={16} />{m.dash_an_export()}
          </Button>
        {/if}
      </div>
    </header>

    <!-- an09: the strip, each figure with its server delta. -->
    <div class="flex flex-col gap-3" data-section="strip">
      <h2 class="sr-only">{m.dash_an_sales_figures()}</h2>
      <SectionView
        state={salesState}
        noun={m.dash_noun_sales()}
        onRetry={() => void sales.refetch()}
      >
        {#snippet loading()}
          <FigureStrip
            label={m.dash_sales_range({ range: rangeLabel })}
            lead={{ ...lead, value: null }}
            figures={stripFigures}
            loading
          />
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(d)}
          <FigureStrip
            label={m.dash_sales_range({ range: rangeLabel })}
            caption={asOf ? m.dash_as_of({ time: asOf }) : null}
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
            <span>{m.dash_an_placed({ orders: resourceCount(d.orders.orders, ordersWord) })}</span>
            <span>{m.dash_an_tax_included({ amount: fm(d.summary.tax) })}</span>
            {#if d.summary.discounts > 0}<span
                >{m.dash_an_discounts({ amount: fm(d.summary.discounts) })}</span
              >{/if}
            {#if d.summary.serviceCharge > 0}<span
                >{m.dash_an_service_charge({ amount: fm(d.summary.serviceCharge) })}</span
              >{/if}
          </p>
          {#if d.excluded.count > 0}
            <p class="text-xs text-muted-foreground">
              {m.dash_an_excluded({
                count: d.excluded.count,
                shown: d.excluded.count.toLocaleString('en-IN'),
                currencies: d.excluded.currencies.join(', '),
                currency: cur,
              })}
            </p>
          {/if}
        {/snippet}
      </SectionView>
    </div>

    {#if access.planLocked}
      <!-- plans v2: everything below the strip is full analytics (Growth). -->
      <section
        aria-label={m.dash_an_full_analytics()}
        class="border-t pt-2"
        data-section="plan-locked"
      >
        <PlanLockedNotice
          feature="full-analytics"
          tenant={base}
          owner={access.owner}
          body={m.dash_an_locked_body()}
        />
      </section>
    {/if}

    <!-- an10: the trend with the comparison period as its ghost. -->
    {#if access.sections.trend}
      <section aria-labelledby="trend-title" class="flex flex-col gap-4" data-section="trend">
        <div class="flex flex-wrap items-end justify-between gap-3">
          {@render sectionHead(
            'trend-title',
            t?.grain === 'week' ? m.dash_an_net_by_week() : m.dash_an_net_by_day(),
            t ? m.dash_an_trend_sub({ ghost: ghostName.toLowerCase() }) : null,
          )}
          <SegmentedControl
            aria-label={m.dash_an_trend_as()}
            value={trendView}
            options={[
              { value: 'chart', label: m.dash_an_chart() },
              { value: 'table', label: m.dash_an_table() },
            ]}
            onValueChange={(v) => (trendView = v === 'table' ? 'table' : 'chart')}
          />
        </div>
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
            {:else if trendView === 'chart'}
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
            {:else}
              <Table.Root
                caption={d.grain === 'week'
                  ? m.dash_an_trend_week_caption({ range: rangeLabel })
                  : m.dash_an_trend_day_caption({ range: rangeLabel })}
              >
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head
                      >{d.grain === 'week' ? m.dash_an_week() : m.dash_an_day()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_an_bills()}</Table.Head>
                    <Table.Head numeric>{m.dash_an_gross_sales()}</Table.Head>
                    <Table.Head numeric>{m.dash_an_refunds()}</Table.Head>
                    <Table.Head numeric>{m.dash_net_sales()}</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell">{ghostName}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each d.points as p (p.from)}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5">{bucketLongLabel(p)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{p.bills}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{fm(p.grossSales)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5 text-muted-foreground"
                        >{p.refunds > 0 ? fm(-p.refunds) : '—'}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{fm(p.netSales)}</Table.Cell
                      >
                      <Table.Cell
                        numeric
                        class="hidden h-11 py-1.5 text-muted-foreground sm:table-cell"
                        >{fm(p.previous.netSales)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                  <Table.Row class="border-t font-medium">
                    <Table.Cell class="h-11 py-1.5">{m.dash_an_total()}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{d.total.bills}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{fm(d.total.grossSales)}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5"
                      >{d.total.refunds > 0 ? fm(-d.total.refunds) : '—'}</Table.Cell
                    >
                    <Table.Cell numeric class="h-11 py-1.5">{fm(d.total.netSales)}</Table.Cell>
                    <Table.Cell
                      numeric
                      class="hidden h-11 py-1.5 text-muted-foreground sm:table-cell"
                      >{fm(d.previousTotal.netSales)}</Table.Cell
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
            {@render sectionHead('sources-title', m.dash_an_by_source(), m.dash_an_by_source_sub())}
            <SectionView
              state={sourcesState}
              noun={m.dash_noun_sources()}
              onRetry={() => void sources.refetch()}
            >
              {#snippet loading()}{@render listSkeleton(3)}{/snippet}
              {#snippet empty()}{@render quiet(m.dash_an_no_bills())}{/snippet}
              {#snippet data(d)}
                <BarList
                  label={m.dash_an_by_source_label({ range: rangeLabel })}
                  total={d.total.value}
                  items={d.rows.map((r) =>
                    toBar(
                      r,
                      SOURCE_TONES[r.key] ?? 5,
                      r.count !== null
                        ? m.dash_count_bills({
                            count: r.count,
                            shown: r.count.toLocaleString('en-IN'),
                          })
                        : null,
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
            {@render sectionHead('methods-title', m.dash_an_by_method(), m.dash_an_by_method_sub())}
            {#if access.links.payments}
              <Button
                variant="link"
                size="sm"
                class="px-0"
                href="{base}/payments?from={period.from}&to={period.to}"
                >{m.dash_an_payments()}</Button
              >
            {/if}
          </div>
          <SectionView
            state={methodsState}
            noun={m.dash_noun_payment_mix()}
            onRetry={() => void methods.refetch()}
          >
            {#snippet loading()}<Skeleton class="h-2.5 w-full rounded-full" />{@render listSkeleton(
                3,
              )}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_an_no_payments())}{/snippet}
            {#snippet data(d)}
              {@const used = d.rows.filter((r) => (r.count ?? 0) > 0 || (r.refunds ?? 0) > 0)}
              {#if (d.total.grossSales ?? 0) > 0}
                <!-- Geometry against the server's gross total (payments taken). -->
                <StackedBar
                  label={m.dash_an_taken_by_method_label({ range: rangeLabel })}
                  total={d.total.grossSales ?? 0}
                  segments={used
                    .filter((r) => (r.grossSales ?? 0) > 0)
                    .map((r) => ({
                      id: r.key,
                      label: methodLabel(r),
                      value: r.grossSales ?? 0,
                      display: fm(r.grossSales ?? 0),
                      tone: METHOD_TONES[r.key] ?? 8,
                    }))}
                />
              {/if}
              <ul
                class="flex flex-col divide-y border-y"
                aria-label={m.dash_an_money_by_method_label({ range: rangeLabel })}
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
                      <span class="truncate">{methodLabel(r)}</span>
                      <span class="text-xs text-muted-foreground"
                        >{m.dash_count_payments({
                          count: r.count ?? 0,
                          shown: (r.count ?? 0).toLocaleString('en-IN'),
                        })}</span
                      >
                    </span>
                    <span class="flex items-baseline gap-3 tabular-nums">
                      {#if (r.refunds ?? 0) > 0}<span class="text-xs text-muted-foreground"
                          >{m.dash_an_refunded({ amount: fm(-(r.refunds ?? 0)) })}</span
                        >{/if}
                      <span class="font-medium">{fm(r.value)}</span>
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
          {@render sectionHead('sold-title', m.dash_an_what_sold(), m.dash_an_what_sold_sub())}
          <SegmentedControl
            aria-label={m.dash_an_rank_by()}
            value={rank}
            options={[
              { value: 'quantity', label: m.dash_an_quantity() },
              { value: 'value', label: m.dash_item_sales() },
            ]}
            onValueChange={(v) => (rank = v === 'value' ? 'value' : 'quantity')}
          />
        </div>
        <div class="grid gap-10 lg:grid-cols-2">
          <div class="flex flex-col gap-2">
            <h3 class="text-sm font-medium text-foreground/80">{m.dash_top_items()}</h3>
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
          <div class="flex flex-col gap-2">
            <h3 class="text-sm font-medium text-foreground/80">{m.dash_categories()}</h3>
            <SectionView
              state={catsState}
              noun={m.dash_noun_categories()}
              level={3}
              onRetry={() => void categories.refetch()}
            >
              {#snippet loading()}{@render listSkeleton(4)}{/snippet}
              {#snippet empty()}{@render quiet(m.dash_an_nothing_sold())}{/snippet}
              {#snippet data(d)}
                <BarList
                  label={rank === 'quantity'
                    ? m.dash_an_cats_qty({ range: rangeLabel })
                    : m.dash_an_cats_value({ range: rangeLabel })}
                  items={itemBars(d, 2)}
                  total={itemTotal(d)}
                />
                {#if otherWords(d, 'category')}<p class="text-xs text-muted-foreground">
                    {otherWords(d, 'category')}
                  </p>{/if}
              {/snippet}
            </SectionView>
          </div>
        </div>
        {#if s && s.voids.lines > 0}
          <p class="flex items-center gap-2 text-sm text-muted-foreground" data-voids>
            <Icon name="minus-circle" size={16} />
            {m.dash_an_voided({
              lines: m.dash_count_lines({
                count: s.voids.lines,
                shown: s.voids.lines.toLocaleString('en-IN'),
              }),
              noun: resourceNoun(ordersWord),
              amount: fm(s.voids.value),
            })}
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
            m.dash_an_busy(),
            busiest
              ? m.dash_an_busy_sub_busiest({
                  noun: resourceNounOne(ordersWord),
                  zone: tz.split('/').pop()?.replace(/_/g, ' ') ?? '',
                  busiest,
                })
              : m.dash_an_busy_sub({
                  noun: resourceNounOne(ordersWord),
                  zone: tz.split('/').pop()?.replace(/_/g, ' ') ?? '',
                }),
          )}
          {#if heat.data?.enoughHistory && heat.data.totalOrders > 0}
            <div class="flex flex-wrap items-center gap-2">
              <SegmentedControl
                aria-label={m.dash_chart_show()}
                value={heatMode}
                options={[
                  { value: 'orders', label: resourceCountWord(ordersWord) },
                  { value: 'sales', label: m.dash_sales() },
                ]}
                onValueChange={(v) => (heatMode = v === 'sales' ? 'sales' : 'orders')}
              />
              <SegmentedControl
                aria-label={m.dash_an_busy_as()}
                value={heatShow}
                options={[
                  { value: 'chart', label: m.dash_an_chart() },
                  { value: 'table', label: m.dash_an_table() },
                ]}
                onValueChange={(v) => (heatShow = v === 'table' ? 'table' : 'chart')}
              />
            </div>
          {/if}
        </div>
        <SectionView
          state={heatState}
          noun={m.dash_noun_busy_hours()}
          onRetry={() => void heat.refetch()}
        >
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
                  ? m.dash_an_needs_history_from({
                      noun: resourceNoun(ordersWord),
                      date: historyFrom ?? '',
                    })
                  : m.dash_an_needs_history({ noun: resourceNoun(ordersWord) }),
              )}
            {:else if d.totalOrders === 0}
              {@render quiet(m.dash_no_noun_period({ noun: resourceNoun(ordersWord) }))}
            {:else if heatView && heatShow === 'table'}
              <Table.Root
                caption={m.dash_an_weekday_hour({
                  noun: heatMode === 'sales' ? m.dash_sales() : resourceCountWord(ordersWord),
                  range: rangeLabel,
                })}
              >
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{m.dash_an_day()}</Table.Head>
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
              <p class="text-xs text-muted-foreground">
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
      </section>
    {/if}

    <!-- an12: people and costs. -->
    {#if access.sections.breakdown}
      <section aria-labelledby="staff-title" class="flex flex-col gap-3" data-section="staff">
        <div class="flex items-end justify-between gap-3">
          {@render sectionHead(
            'staff-title',
            m.dash_an_by_staff(),
            m.dash_an_by_staff_sub({ noun: resourceNounOne(ordersWord) }),
          )}
          {#if access.links.team}
            <Button variant="link" size="sm" class="px-0" href="{base}/team"
              >{m.dash_an_team()}</Button
            >
          {/if}
        </div>
        <SectionView
          state={staffState}
          noun={m.dash_noun_staff()}
          onRetry={() => void staff.refetch()}
        >
          {#snippet loading()}{@render listSkeleton(4)}{/snippet}
          {#snippet empty()}{@render quiet(m.dash_an_no_bills())}{/snippet}
          {#snippet data(d)}
            <Table.Root caption={m.dash_an_by_staff_caption({ range: rangeLabel })}>
              <Table.Header>
                <tr class="border-b">
                  <Table.Head>{m.dash_an_staff()}</Table.Head>
                  <Table.Head numeric>{m.dash_an_bills()}</Table.Head>
                  <Table.Head numeric class="hidden md:table-cell"
                    >{m.dash_an_gross_sales()}</Table.Head
                  >
                  <Table.Head numeric class="hidden md:table-cell">{m.dash_an_refunds()}</Table.Head
                  >
                  <Table.Head numeric>{m.dash_net_sales()}</Table.Head>
                  <Table.Head numeric class="hidden sm:table-cell">{m.dash_avg_bill()}</Table.Head>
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
                      >{fm(r.grossSales ?? 0)}</Table.Cell
                    >
                    <Table.Cell
                      numeric
                      class="hidden h-12 py-1.5 text-muted-foreground md:table-cell"
                      >{(r.refunds ?? 0) > 0 ? fm(-(r.refunds ?? 0)) : '—'}</Table.Cell
                    >
                    <Table.Cell numeric class="h-12 py-1.5 font-medium">{fm(r.value)}</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 py-1.5 sm:table-cell"
                      >{r.averageBill === null ? '—' : fm(r.averageBill)}</Table.Cell
                    >
                  </Table.Row>
                {/each}
                {#if d.other}
                  <Table.Row>
                    <Table.Cell class="h-12 py-1.5 text-muted-foreground"
                      >{m.dash_count_other_people({
                        count: d.other.rows,
                        shown: d.other.rows.toLocaleString('en-IN'),
                      })}</Table.Cell
                    >
                    <Table.Cell numeric class="h-12 py-1.5">—</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 md:table-cell">—</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 md:table-cell">—</Table.Cell>
                    <Table.Cell numeric class="h-12 py-1.5">{fm(d.other.value)}</Table.Cell>
                    <Table.Cell numeric class="hidden h-12 sm:table-cell">—</Table.Cell>
                  </Table.Row>
                {/if}
                <Table.Row class="border-t font-medium">
                  <Table.Cell class="h-12 py-1.5">{m.dash_an_total()}</Table.Cell>
                  <Table.Cell numeric class="h-12 py-1.5">{d.total.count ?? 0}</Table.Cell>
                  <Table.Cell numeric class="hidden h-12 md:table-cell"></Table.Cell>
                  <Table.Cell numeric class="hidden h-12 md:table-cell"></Table.Cell>
                  <Table.Cell numeric class="h-12 py-1.5">{fm(d.total.value)}</Table.Cell>
                  <Table.Cell numeric class="hidden h-12 sm:table-cell"></Table.Cell>
                </Table.Row>
              </Table.Body>
            </Table.Root>
          {/snippet}
        </SectionView>
        {#if s}
          <p class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" data-customers>
            {#if s.customers.customers > 0}
              <span
                >{m.dash_an_with_bill({
                  customers: m.dash_count_customers({
                    count: s.customers.customers,
                    shown: s.customers.customers.toLocaleString('en-IN'),
                  }),
                })}</span
              >
              <span
                >{m.dash_an_new({ shown: s.customers.newCustomers.toLocaleString('en-IN') })}</span
              >
              <span
                >{m.dash_an_returning({
                  shown: s.customers.returningCustomers.toLocaleString('en-IN'),
                })}</span
              >
              <span
                >{m.dash_count_walk_in_bills({
                  count: s.customers.walkInBills,
                  shown: s.customers.walkInBills.toLocaleString('en-IN'),
                })}</span
              >
            {:else}
              <span>
                {m.dash_an_no_customer({
                  bills: m.dash_count_walk_in_bills({
                    count: s.customers.walkInBills,
                    shown: s.customers.walkInBills.toLocaleString('en-IN'),
                  }),
                })}
              </span>
            {/if}
          </p>
        {/if}
      </section>
    {/if}

    {#if s && costs && costLead}
      <section aria-labelledby="costs-title" class="flex flex-col gap-3" data-section="costs">
        <h2 id="costs-title" class="text-base font-semibold tracking-tight">
          {m.dash_an_costs_profit()}
        </h2>
        <FigureStrip
          label={m.dash_an_costs_profit_range({ range: rangeLabel })}
          lead={costLead}
          figures={costRest}
        />
      </section>
    {/if}
  </div>
{/if}

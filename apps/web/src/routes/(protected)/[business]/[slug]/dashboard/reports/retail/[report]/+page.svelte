<script lang="ts">
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ANALYTICS_PRESETS,
    RETAIL_REPORTS,
    analyticsPeriodFromParams,
    analyticsPresetPeriod,
    dateKey,
    fetchRetailAbc,
    fetchRetailAgeing,
    fetchRetailGmroi,
    fetchRetailOptions,
    fetchRetailSellThrough,
    fetchRetailSizeCurve,
    fetchRetailValuation,
    formatCount,
    formatMoney,
    periodLabel,
    retailExportPath,
    retailKeys,
    stepAnalyticsPeriod,
    toSectionState,
    type RetailAbcData,
    type RetailAgeingData,
    type RetailGmroiData,
    type RetailGrouping,
    type RetailParams,
    type RetailReportId,
    type RetailSellThroughData,
    type RetailSizeCurveData,
    type RetailValuationData,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    BucketBar,
    Button,
    FactList,
    Field,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    PageTabs,
    PeriodStepper,
    Section,
    SegmentedControl,
    Select,
    TableSkeleton,
    countColumn,
    moneyColumn,
    textColumn,
    type Bucket,
    type ColumnDef,
  } from '@ocopus/ui';
  import { TreemapChart } from '@ocopus/ui/charts';
  import RetailTable from '$lib/reports/retail/RetailTable.svelte';
  import { figureColumn, nameColumn, retailName } from '$lib/reports/retail/columns';
  import { publicEnv } from '$lib/env';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import {
    ABC_PRESETS,
    AGE_PRESETS,
    REPORT_GROUPINGS,
    groupingLabel,
    pct,
    pts,
    reportLead,
    reportTitle,
    usesPeriod,
  } from '$lib/reports/retail/labels';
  import type { PageProps } from './$types';

  /**
   * RX-46 Reports › Retail: size curve, sell-through, stock ageing, ABC,
   * stock valuation and GMROI for this outlet (MANAGER+ and ACCOUNTANT).
   * Every figure is the server's, one currency at a time; nothing is summed
   * here. Filters live in the URL (`?from&to&by&category&collection&item&
   * measure&a&b&edges&currency`); the CSV is the server's file with every row.
   */
  let { data }: PageProps = $props();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const access = $derived(data.retail);
  const report = $derived(data.report as RetailReportId);
  const client = browserStaffClient();

  const businessId = $derived(business?.id ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const api = $derived(publicEnv().PUBLIC_API_BASE);
  const on = $derived(browser && !!business && !!access?.figures);

  const params = $derived(page.url.searchParams);
  const today = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');
  const period = $derived(analyticsPeriodFromParams(params, today, 'last_30_days'));
  const rangeLabel = $derived(today ? periodLabel(period, today) : '');
  const withPeriod = $derived(usesPeriod(report));

  const groupings = $derived(REPORT_GROUPINGS[report]);
  const by = $derived.by((): RetailGrouping | undefined => {
    const want = params.get('by') as RetailGrouping | null;
    return want && groupings.includes(want) ? want : groupings[0];
  });
  const query = $derived.by((): RetailParams => {
    const p: RetailParams = {
      by,
      category: params.get('category') ?? undefined,
      collection: params.get('collection') ?? undefined,
    };
    if (withPeriod) Object.assign(p, { from: period.from, to: period.to });
    if (report === 'size-curve') p.item = params.get('item') ?? undefined;
    if (report === 'abc') {
      const m2 = params.get('measure');
      p.measure = m2 === 'margin' ? 'margin' : undefined;
      p.a = params.get('a') ?? undefined;
      p.b = params.get('b') ?? undefined;
    }
    if (report === 'ageing') p.edges = params.get('edges') ?? undefined;
    if (report === 'size-curve') delete p.by;
    if (report === 'size-curve') delete p.collection;
    return p;
  });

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
    const def = analyticsPresetPeriod('last_30_days', today);
    const same = from === def.from && to === def.to;
    setParams({ from: same ? null : from, to: same ? null : to });
  }

  /** Keep the period and shared filters when switching report. */
  function tabHref(id: RetailReportId): string {
    const s = ['from', 'to', 'category', 'collection']
      .flatMap((k) => {
        const v = params.get(k);
        return v ? [`${k}=${encodeURIComponent(v)}`] : [];
      })
      .join('&');
    return `${base}/dashboard/reports/retail/${id}${s ? `?${s}` : ''}`;
  }
  const reportTabs = $derived(
    RETAIL_REPORTS.map((id) => ({
      href: tabHref(id),
      label: reportTitle(id),
      current: id === report,
    })),
  );

  const options = createQuery(() => ({
    queryKey: retailKeys.options(businessId),
    queryFn: () => fetchRetailOptions(client, businessId),
    enabled: on,
    staleTime: 60_000,
  }));
  const q = (id: RetailReportId) => on && report === id;
  const sellThrough = createQuery(() => ({
    queryKey: retailKeys.report(businessId, 'sell-through', query),
    queryFn: () => fetchRetailSellThrough(client, businessId, query),
    enabled: q('sell-through'),
  }));
  const sizeCurve = createQuery(() => ({
    queryKey: retailKeys.report(businessId, 'size-curve', query),
    queryFn: () => fetchRetailSizeCurve(client, businessId, query),
    enabled: q('size-curve'),
  }));
  const ageing = createQuery(() => ({
    queryKey: retailKeys.report(businessId, 'ageing', query),
    queryFn: () => fetchRetailAgeing(client, businessId, query),
    enabled: q('ageing'),
  }));
  const abc = createQuery(() => ({
    queryKey: retailKeys.report(businessId, 'abc', query),
    queryFn: () => fetchRetailAbc(client, businessId, query),
    enabled: q('abc'),
  }));
  const valuation = createQuery(() => ({
    queryKey: retailKeys.report(businessId, 'valuation', query),
    queryFn: () => fetchRetailValuation(client, businessId, query),
    enabled: q('valuation'),
  }));
  const gmroi = createQuery(() => ({
    queryKey: retailKeys.report(businessId, 'gmroi', query),
    queryFn: () => fetchRetailGmroi(client, businessId, query),
    enabled: q('gmroi'),
  }));

  const stState = $derived(
    toSectionState<RetailSellThroughData>(sellThrough, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const sizeState = $derived(
    toSectionState<RetailSizeCurveData>(sizeCurve, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const ageState = $derived(
    toSectionState<RetailAgeingData>(ageing, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const abcState = $derived(
    toSectionState<RetailAbcData>(abc, { isEmpty: (d) => d.currencies.length === 0 }),
  );
  const valState = $derived(
    toSectionState<RetailValuationData>(valuation, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const gmState = $derived(
    toSectionState<RetailGmroiData>(gmroi, { isEmpty: (d) => d.rows.length === 0 }),
  );

  const stockCurrency = $derived(business?.currency ?? 'INR');
  const fm = (v: number, c: string = stockCurrency) => formatMoney(v, c);
  const n = (v: number) => formatCount(v);

  const abcCurrencies = $derived(abc.data?.currencies.map((c) => c.currency) ?? []);
  const abcCurrency = $derived.by(() => {
    const want = params.get('currency');
    if (want && abcCurrencies.includes(want)) return want;
    return abcCurrencies[0] ?? stockCurrency;
  });
  const abcBucket = $derived(abc.data?.currencies.find((c) => c.currency === abcCurrency) ?? null);

  const categoryOptions = $derived([
    { value: '', label: m.dash_rr_all_categories() },
    ...(options.data?.categories ?? []).map((c) => ({ value: c.id, label: c.name })),
  ]);
  const collectionOptions = $derived([
    { value: '', label: m.dash_rr_all_collections() },
    ...(options.data?.collections ?? []).map((c) => ({ value: c.id, label: c.name })),
  ]);
  const styleOptions = $derived([
    { value: '', label: m.dash_rr_all_styles() },
    ...(options.data?.styles ?? [])
      .filter((s) => !query.category || s.categoryId === query.category)
      .map((s) => ({ value: s.id, label: s.styleCode ? `${s.name} · ${s.styleCode}` : s.name })),
  ]);
  const abcPreset = $derived(
    ABC_PRESETS.find((p) => p.a === (query.a ?? '80') && p.b === (query.b ?? '15'))?.id ??
      ABC_PRESETS[0].id,
  );
  const agePreset = $derived(
    AGE_PRESETS.find((p) => p.edges === (query.edges ?? AGE_PRESETS[0].edges))?.edges ??
      AGE_PRESETS[0].edges,
  );

  /** Size-curve bars scaled to the largest share, so the shape is readable. */
  const curveMax = $derived(
    Math.max(
      0.0001,
      ...(sizeCurve.data?.rows ?? []).flatMap((r) => [r.soldShare ?? 0, r.stockShare ?? 0]),
    ),
  );
  const barW = (s: number | null) => (s ? `${(s / curveMax) * 100}%` : '0');
  const csvHref = $derived(`${api}${retailExportPath(businessId, report, query)}`);

  // ── UI-4h: tables on the shared DataTable, a summary per report ──────
  type StRow = RetailSellThroughData['rows'][number];
  type SizeRow = RetailSizeCurveData['rows'][number];
  type AgeRow = RetailAgeingData['rows'][number];
  type AbcRow = RetailAbcData['currencies'][number]['rows'][number];
  type ValRow = RetailValuationData['rows'][number];
  type GmRow = RetailGmroiData['rows'][number];
  const units = (v: number) => m.dash_rr_units({ count: n(v) });
  const stColumns = (g: RetailGrouping, received: boolean): ColumnDef<StRow>[] => [
    nameColumn<StRow>(groupingLabel(g)),
    countColumn<StRow>({ id: 'opening', header: m.dash_rr_col_opening(), count: (r) => r.opening }),
    ...(received
      ? [
          countColumn<StRow>({
            id: 'received',
            header: m.dash_rr_col_received(),
            count: (r) => r.received,
          }),
        ]
      : []),
    countColumn<StRow>({ id: 'sold', header: m.dash_rr_col_sold(), count: (r) => r.sold }),
    countColumn<StRow>({ id: 'closing', header: m.dash_rr_col_closing(), count: (r) => r.closing }),
    figureColumn<StRow>({
      id: 'st',
      header: m.dash_rr_col_sell_through(),
      text: (r) => pct(r.sellThrough),
      sort: (r) => r.sellThrough,
    }),
  ];
  const sizeColumns: ColumnDef<SizeRow>[] = [
    textColumn<SizeRow>({
      id: 'size',
      header: m.dash_rr_col_size(),
      value: (r) => r.size,
      primary: true,
      def: { enableSorting: false },
    }),
    countColumn<SizeRow>({
      id: 'sold',
      header: m.dash_rr_col_sold(),
      count: (r) => r.sold,
      sub: (r) => pct(r.soldShare),
      def: { enableSorting: false },
    }),
    countColumn<SizeRow>({
      id: 'onHand',
      header: m.dash_rr_col_on_hand(),
      count: (r) => r.onHand,
      sub: (r) => pct(r.stockShare),
      def: { enableSorting: false },
    }),
    figureColumn<SizeRow>({
      id: 'gap',
      header: m.dash_rr_col_gap(),
      text: (r) => pts(r.gapPts),
      sort: (r) => r.gapPts,
      tone: (r) =>
        r.gapPts !== null && r.gapPts > 5
          ? 'warning'
          : r.gapPts !== null && r.gapPts < -5
            ? 'destructive'
            : 'default',
      def: { enableSorting: false },
    }),
  ];
  const ageColumns = (
    g: RetailGrouping,
    buckets: readonly string[],
    unknown: boolean,
    live: readonly boolean[],
  ): ColumnDef<AgeRow>[] => [
    nameColumn<AgeRow>(groupingLabel(g)),
    moneyColumn<AgeRow>({
      id: 'value',
      header: m.dash_rr_col_value(),
      amount: (r) => r.value,
      currency: () => stockCurrency,
      sub: (r) => units(r.onHand),
    }),
    ...buckets.flatMap((b, i) =>
      // A bucket empty on every row is a dead column: its zero is said by the bar.
      !live[i]
        ? []
        : moneyColumn<AgeRow>({
        id: `b${i}`,
        header: m.dash_rr_col_days({ range: b }),
        amount: (r) => r.bucketValue[i] ?? 0,
        currency: () => stockCurrency,
        sub: (r) => ((r.bucketQty[i] ?? 0) !== 0 ? units(r.bucketQty[i] ?? 0) : null),
      }),
    ),
    // No stock of unknown age anywhere: the column goes (archetypes §4, no dead columns).
    ...(unknown
      ? [
          moneyColumn<AgeRow>({
            id: 'unknown',
            header: m.dash_rr_col_unknown(),
            amount: (r) => r.unknownValue,
            currency: () => stockCurrency,
          }),
        ]
      : []),
  ];
  const abcColumns = (g: RetailGrouping, measure: string, currency: string): ColumnDef<AbcRow>[] => [
    nameColumn<AbcRow>(groupingLabel(g)),
    textColumn<AbcRow>({
      id: 'class',
      header: m.dash_rr_col_class(),
      value: (r) => r.abc,
      sub: (r) => m.dash_ui4h_rr_rank({ rank: n(r.rank) }),
      def: { size: 96 },
    }),
    countColumn<AbcRow>({ id: 'units', header: m.dash_rr_col_units(), count: (r) => r.units }),
    moneyColumn<AbcRow>({
      id: 'value',
      header: measure === 'margin' ? m.dash_rr_col_margin() : m.dash_rr_col_revenue(),
      amount: (r) => r.value,
      currency: () => currency,
      sub: (r) => m.dash_ui4h_rr_share_cum({ share: pct(r.share), cum: pct(r.cumulative) }),
    }),
  ];
  const valColumns = (g: RetailGrouping, currency: string): ColumnDef<ValRow>[] => [
    nameColumn<ValRow>(groupingLabel(g)),
    countColumn<ValRow>({ id: 'items', header: m.dash_rr_col_items(), count: (r) => r.items }),
    countColumn<ValRow>({
      id: 'onHand',
      header: m.dash_rr_col_on_hand(),
      count: (r) => r.onHand,
      sub: (r) => (r.negativeItems > 0 ? m.dash_rr_negative({ count: n(r.negativeItems) }) : null),
      tone: (r) => (r.negativeItems > 0 ? 'warning' : 'default'),
    }),
    moneyColumn<ValRow>({
      id: 'value',
      header: m.dash_rr_col_value(),
      amount: (r) => r.value,
      currency: () => currency,
    }),
  ];
  const ratio = (v: number | null) => (v === null ? '—' : v.toFixed(2));
  const gmColumns = (g: RetailGrouping, currency: string): ColumnDef<GmRow>[] => [
    nameColumn<GmRow>(groupingLabel(g)),
    moneyColumn<GmRow>({
      id: 'revenue',
      header: m.dash_rr_col_revenue(),
      amount: (r) => r.revenue,
      currency: () => currency,
      sub: (r) => m.dash_ui4h_rr_cost({ amount: fm(r.cogs, currency) }),
    }),
    moneyColumn<GmRow>({
      id: 'margin',
      header: m.dash_rr_col_margin(),
      amount: (r) => r.margin,
      currency: () => currency,
      sub: (r) => pct(r.marginPct),
    }),
    moneyColumn<GmRow>({
      id: 'avgInv',
      header: m.dash_rr_col_avg_inventory(),
      amount: (r) => r.averageInventory,
      currency: () => currency,
    }),
    figureColumn<GmRow>({
      id: 'gmroi',
      header: m.dash_ui4h_rr_col_return(),
      text: (r) => ratio(r.gmroi),
      sort: (r) => r.gmroi,
      sub: (r) =>
        r.gmroiAnnualised === null
          ? null
          : m.dash_ui4h_rr_per_year({ value: ratio(r.gmroiAnnualised) }),
    }),
  ];
  /** Stock value by age, the bucket bar's parts: newest solid, older warmer. */
  const ageBuckets = (d: RetailAgeingData): Bucket[] => {
    const last = d.buckets.length - 1;
    return [
      ...d.buckets.map((b, i) => ({
        id: `b${i}`,
        label: m.dash_rr_col_days({ range: b }),
        value: d.total.bucketValue[i] ?? 0,
        display: fm(d.total.bucketValue[i] ?? 0),
        tone: (i === 0 ? 1 : i >= last ? 'destructive' : i >= last - 1 ? 'warning' : 3) as Bucket['tone'],
      })),
      {
        id: 'unknown',
        label: m.dash_rr_col_unknown(),
        value: d.total.unknownValue,
        display: fm(d.total.unknownValue),
        tone: 8 as Bucket['tone'],
        hatched: true,
      },
    ];
  };
</script>

{#snippet tableSkeleton(rows: number, cols: number)}
  <TableSkeleton
    columns={[{}, ...Array.from({ length: cols }, () => ({ numeric: true }))]}
    {rows}
    label={reportTitle(report)}
  />
{/snippet}

{#snippet quiet(text: string)}
  <p class="border-y py-8 text-center text-sm text-muted-foreground">{text}</p>
{/snippet}

{#snippet more(shown: number, count: number)}
  {#if count > shown}
    <p class="text-[0.8125rem] text-muted-foreground">
      {m.dash_rr_more({ shown: n(shown), count: n(count) })}
    </p>
  {/if}
{/snippet}

{#snippet note(text: string)}
  <p class="max-w-3xl text-[0.8125rem] leading-6 text-muted-foreground">{text}</p>
{/snippet}

{#if business && access && !access.allowed}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={reportTitle(report)}
      back={{ href: `${base}/dashboard/reports`, label: m.dash_rep_title() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.dash_rr_forbidden_title()}
      description={m.dash_rr_forbidden_body()}
    />
  </div>
{:else if business && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8" data-retail-report={report}>
    <PageHeader
      title={reportTitle(report)}
      description={reportLead(report)}
      back={{
        href: `${base}/dashboard/reports?from=${period.from}&to=${period.to}`,
        label: m.dash_rep_title(),
      }}
    >
      {#snippet actions()}
        {#if !access.planLocked}
          <Button href={csvHref} download variant="outline" data-export
            ><Icon name="download" size={16} />{m.dash_rep_download_csv()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}<PageTabs label={m.dash_rr_tabs_label()} tabs={reportTabs} />{/snippet}
    </PageHeader>

    {#if access.planLocked}
      <PageEmpty
        kind="locked"
        title={m.dash_ui_rr_locked_title()}
        description={m.dash_rr_locked_body()}
        action={access.owner
          ? { label: m.billing_see_plans(), href: `${base}/settings/billing` }
          : null}
      />
    {:else}
      <div class="flex flex-wrap items-end gap-3" data-filters>
        {#if withPeriod}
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
        {/if}
        {#if groupings.length > 1}
          <Field.Root>
            <Field.Label>{m.dash_rr_by()}</Field.Label>
            <SegmentedControl
              size="touch"
              value={by ?? groupings[0]}
              options={groupings.map((g) => ({ value: g, label: groupingLabel(g) }))}
              onValueChange={(v) => setParams({ by: v === groupings[0] ? null : v })}
            />
          </Field.Root>
        {/if}
        {#if report === 'abc'}
          <Field.Root>
            <Field.Label>{m.dash_rr_measure()}</Field.Label>
            <SegmentedControl
              size="touch"
              value={query.measure ?? 'revenue'}
              options={[
                { value: 'revenue', label: m.dash_rr_measure_revenue() },
                { value: 'margin', label: m.dash_rr_measure_margin() },
              ]}
              onValueChange={(v) =>
                setParams({ measure: v === 'revenue' ? null : v, currency: null })}
            />
          </Field.Root>
        {/if}
      </div>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" data-filters-more>
        <Field.Root>
          <Field.Label>{m.dash_rr_category()}</Field.Label>
          <Select
            value={query.category ?? ''}
            options={categoryOptions}
            onValueChange={(v) => setParams({ category: v || null, item: null })}
          />
        </Field.Root>
        {#if report !== 'size-curve'}
          <Field.Root>
            <Field.Label>{m.dash_rr_collection()}</Field.Label>
            <Select
              value={query.collection ?? ''}
              options={collectionOptions}
              onValueChange={(v) => setParams({ collection: v || null })}
            />
          </Field.Root>
        {:else}
          <Field.Root>
            <Field.Label>{m.dash_rr_style()}</Field.Label>
            <Select
              value={query.item ?? ''}
              options={styleOptions}
              onValueChange={(v) => setParams({ item: v || null })}
            />
          </Field.Root>
        {/if}
        {#if report === 'abc'}
          <Field.Root>
            <Field.Label>{m.dash_rr_thresholds()}</Field.Label>
            <Select
              value={abcPreset}
              options={ABC_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
              onValueChange={(v) => {
                const p = ABC_PRESETS.find((x) => x.id === v) ?? ABC_PRESETS[0];
                setParams({
                  a: p.id === ABC_PRESETS[0].id ? null : p.a,
                  b: p.id === ABC_PRESETS[0].id ? null : p.b,
                });
              }}
            />
          </Field.Root>
        {/if}
        {#if report === 'ageing'}
          <Field.Root>
            <Field.Label>{m.dash_rr_buckets()}</Field.Label>
            <Select
              value={agePreset}
              options={AGE_PRESETS.map((p) => ({ value: p.edges, label: p.label }))}
              onValueChange={(v) => setParams({ edges: v === AGE_PRESETS[0].edges ? null : v })}
            />
          </Field.Root>
        {/if}
      </div>

      <section aria-labelledby="report-title" class="flex flex-col gap-6" data-section="report">
        <h2 id="report-title" class="sr-only">{reportTitle(report)}</h2>

        {#if report === 'sell-through'}
          <SectionView
            state={stState}
            noun={m.dash_rr_noun()}
            onRetry={() => void sellThrough.refetch()}
          >
            {#snippet loading()}{@render tableSkeleton(8, 5)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none())}{/snippet}
            {#snippet data(d)}
              <KpiGrid label={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}>
                {#snippet lead()}
                  <Kpi
                    emphasis="lead"
                    label={m.dash_rr_col_sell_through()}
                    value={pct(d.total.sellThrough)}
                    sub={m.dash_ui4h_rr_st_sub({ sold: n(d.total.sold), opening: n(d.total.opening + d.total.received) })}
                  />
                {/snippet}
                <Kpi label={m.dash_rr_col_sold()} value={n(d.total.sold)} sub={rangeLabel} />
                <Kpi label={m.dash_rr_col_closing()} value={n(d.total.closing)} sub={m.dash_ui4h_rr_left_now()} />
              </KpiGrid>
              {#key `${d.by}|${d.total.received !== 0}`}
                <RetailTable
                  rows={d.rows}
                  columns={stColumns(d.by, d.total.received !== 0)}
                  getRowId={(r) => r.key}
                  label={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
                  sortBy="sold"
                />
              {/key}
              {@render more(d.rows.length, d.count)}
              {@render note(
                d.total.received === 0
                  ? `${m.dash_rr_st_note()} ${m.dash_ui_rr_none_received()}`
                  : m.dash_rr_st_note(),
              )}
            {/snippet}
          </SectionView>
        {:else if report === 'size-curve'}
          <SectionView
            state={sizeState}
            noun={m.dash_rr_noun()}
            onRetry={() => void sizeCurve.refetch()}
          >
            {#snippet loading()}{@render tableSkeleton(7, 3)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none())}{/snippet}
            {#snippet data(d)}
              <ul class="flex flex-col gap-2" aria-hidden="true" data-curve>
                {#each d.rows as r (r.size)}
                  <li class="grid grid-cols-[4rem_1fr] items-center gap-3 text-[0.8125rem]">
                    <span class="font-medium text-foreground">{r.size}</span>
                    <span class="flex flex-col gap-1">
                      <span class="h-2 rounded-full bg-primary" style="width: {barW(r.soldShare)}"
                      ></span>
                      <span
                        class="hatch h-2 rounded-full text-muted-foreground/60"
                        style="width: {barW(r.stockShare)}"
                      ></span>
                    </span>
                  </li>
                {/each}
              </ul>
              <p
                class="flex flex-wrap gap-4 text-[0.75rem] text-muted-foreground"
                aria-hidden="true"
              >
                <span class="flex items-center gap-1.5"
                  ><span class="h-2 w-4 rounded-full bg-primary"
                  ></span>{m.dash_rr_col_sold_share()}</span
                >
                <span class="flex items-center gap-1.5"
                  ><span class="hatch h-2 w-4 rounded-full text-muted-foreground/60"
                  ></span>{m.dash_rr_col_stock_share()}</span
                >
              </p>
              <RetailTable
                rows={d.rows}
                columns={sizeColumns}
                getRowId={(r) => r.size}
                label={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
              />
              {@render note(
                m.dash_ui4h_rr_size_total({ sold: n(d.totalSold), onHand: n(d.totalOnHand) }),
              )}
              {#if d.unsizedSold > 0 || d.unsizedOnHand > 0}
                {@render note(
                  m.dash_rr_unsized({ sold: n(d.unsizedSold), onHand: n(d.unsizedOnHand) }),
                )}
              {/if}
              {@render note(m.dash_rr_size_note())}
            {/snippet}
          </SectionView>
        {:else if report === 'ageing'}
          <SectionView
            state={ageState}
            noun={m.dash_rr_noun()}
            onRetry={() => void ageing.refetch()}
          >
            {#snippet loading()}{@render tableSkeleton(6, 6)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none_stock())}{/snippet}
            {#snippet data(d)}
              <KpiGrid label={m.dash_rr_caption_now({ report: reportTitle(report) })}>
                {#snippet lead()}
                  <Kpi
                    emphasis="lead"
                    label={m.dash_ui4h_rr_stock_value()}
                    amount={d.total.value}
                    currency={stockCurrency}
                    sub={ageBuckets(d).filter((b) => b.value > 0).length === 1
                      ? m.dash_ui4h_rr_all_in({
                          units: units(d.total.onHand),
                          bucket: ageBuckets(d).find((b) => b.value > 0)?.label ?? '',
                        })
                      : units(d.total.onHand)}
                  >
                    <BucketBar
                      label={m.dash_ui4h_rr_by_age()}
                      buckets={ageBuckets(d)}
                      total={d.total.value}
                    />
                  </Kpi>
                {/snippet}
              </KpiGrid>
              {@const live = d.buckets.map((_, i) => (d.total.bucketValue[i] ?? 0) !== 0)}
              {#key `${d.by}|${d.buckets.join(',')}|${d.total.unknownValue !== 0}|${live.join(',')}`}
                <RetailTable
                  rows={d.rows}
                  columns={ageColumns(d.by, d.buckets, d.total.unknownValue !== 0, live)}
                  getRowId={(r) => r.key}
                  label={m.dash_rr_caption_now({ report: reportTitle(report) })}
                  sortBy="value"
                />
              {/key}
              {@render note(m.dash_rr_ageing_note())}
            {/snippet}
          </SectionView>
        {:else if report === 'abc'}
          <SectionView state={abcState} noun={m.dash_rr_noun()} onRetry={() => void abc.refetch()}>
            {#snippet loading()}{@render tableSkeleton(8, 3)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none())}{/snippet}
            {#snippet data(d)}
              {#if abcCurrencies.length > 1}
                <SegmentedControl
                  size="touch"
                  aria-label={m.dash_rr_currency()}
                  value={abcCurrency}
                  options={abcCurrencies.map((c) => ({ value: c, label: c }))}
                  onValueChange={(v) => setParams({ currency: v })}
                />
              {/if}
              {#if abcBucket}
                <div data-abc-classes>
                <KpiGrid label={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}>
                  {#each abcBucket.classes as c (c.abc)}
                    <Kpi
                      label={m.dash_rr_class({ abc: c.abc, count: n(c.count) })}
                      amount={c.value}
                      currency={abcBucket.currency}
                      sub={m.dash_ui4h_rr_class_share({ share: pct(c.share) })}
                    />
                  {/each}
                </KpiGrid>
                </div>
                {#key `${d.by}|${d.measure}|${abcBucket.currency}`}
                  <RetailTable
                    rows={abcBucket.rows}
                    columns={abcColumns(d.by, d.measure, abcBucket.currency)}
                    getRowId={(r) => r.key}
                    label={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
                  />
                {/key}
                {@render more(abcBucket.rows.length, abcBucket.count)}
              {/if}
              {@render note(m.dash_rr_abc_note())}
            {/snippet}
          </SectionView>
        {:else if report === 'valuation'}
          <SectionView
            state={valState}
            noun={m.dash_rr_noun()}
            onRetry={() => void valuation.refetch()}
          >
            {#snippet loading()}{@render tableSkeleton(6, 3)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none_stock())}{/snippet}
            {#snippet data(d)}
              <KpiGrid label={m.dash_rr_caption_now({ report: reportTitle(report) })}>
                {#snippet lead()}
                  <Kpi
                    emphasis="lead"
                    label={m.dash_ui4h_rr_stock_value()}
                    amount={d.totalValue}
                    currency={d.currency}
                    sub={m.dash_ui4h_rr_val_sub({ items: n(d.totalItems), units: units(d.totalOnHand) })}
                  />
                {/snippet}
              </KpiGrid>
              {#if d.rows.filter((r) => r.value > 0).length >= 3}
                <TreemapChart
                  label={m.dash_ui4h_rr_val_map({ by: groupingLabel(d.by).toLowerCase() })}
                  items={d.rows
                    .filter((r) => r.value > 0)
                    .map((r) => ({ id: r.key, label: retailName(r), value: r.value, display: fm(r.value, d.currency) }))}
                  scale={{ kind: 'money', currency: d.currency }}
                  tone={3}
                  itemLabel={groupingLabel(d.by)}
                  valueLabel={m.dash_rr_col_value()}
                  height="h-64"
                />
              {/if}
              {#key d.by}
                <RetailTable
                  rows={d.rows}
                  columns={valColumns(d.by, d.currency)}
                  getRowId={(r) => r.key}
                  label={m.dash_rr_caption_now({ report: reportTitle(report) })}
                  sortBy="value"
                />
              {/key}
              {@render more(d.rows.length, d.count)}
              <Section title={m.dash_rr_parity_title()} level={3}>
                <div data-parity>
                  {#if !d.parity.complete}
                    {@render note(m.dash_rr_parity_filtered())}
                  {:else}
                    <FactList
                      label={m.dash_rr_parity_title()}
                      facts={[
                        { id: 'val', label: m.dash_rr_parity_valuation(), value: fm(d.parity.valuation, d.currency) },
                        { id: 'ledger', label: m.dash_rr_parity_ledger(), value: fm(d.parity.stockLedger, d.currency) },
                        {
                          id: 'books',
                          label: m.dash_rr_parity_books(),
                          value: d.parity.books === null ? '—' : fm(d.parity.books, d.currency),
                        },
                      ]}
                    />
                    {#if d.parity.offLedgerItems > 0}
                      {@render note(
                        m.dash_rr_parity_off_ledger({
                          count: n(d.parity.offLedgerItems),
                          amount: fm(d.parity.offLedgerDifference, d.currency),
                        }),
                      )}
                    {/if}
                    {#if d.parity.roundingDifference !== 0}
                      {@render note(
                        m.dash_rr_parity_rounding({
                          amount: fm(d.parity.roundingDifference, d.currency),
                        }),
                      )}
                    {/if}
                    {#if d.parity.books === null}
                      {@render note(m.dash_rr_parity_no_books())}
                    {:else if d.parity.booksDifference === 0}
                      <p
                        class="mt-3 flex items-center gap-1.5 text-[0.8125rem] text-success"
                        data-parity-ok
                      >
                        <Icon name="check-circle" size={16} />{m.dash_rr_parity_match()}
                      </p>
                    {:else}
                      <p class="mt-3 text-[0.8125rem] text-warning-ink" data-parity-gap>
                        {m.dash_rr_parity_gap({
                          amount: fm(d.parity.booksDifference ?? 0, d.currency),
                        })}
                        {#if d.parity.pendingDocuments > 0}
                          {m.dash_rr_parity_pending({ count: n(d.parity.pendingDocuments) })}
                        {/if}
                      </p>
                    {/if}
                  {/if}
                </div>
              </Section>
            {/snippet}
          </SectionView>
        {:else if report === 'gmroi'}
          <SectionView state={gmState} noun={m.dash_rr_noun()} onRetry={() => void gmroi.refetch()}>
            {#snippet loading()}{@render tableSkeleton(6, 4)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none())}{/snippet}
            {#snippet data(d)}
              <KpiGrid label={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}>
                {#snippet lead()}
                  <Kpi
                    emphasis="lead"
                    label={m.dash_ui4h_rr_col_return()}
                    value={ratio(d.total.gmroi)}
                    sub={d.total.gmroiAnnualised === null
                      ? null
                      : m.dash_ui4h_rr_per_year({ value: ratio(d.total.gmroiAnnualised) })}
                  />
                {/snippet}
                <Kpi
                  label={m.dash_rr_col_margin()}
                  amount={d.total.margin}
                  currency={d.currency}
                  sub={pct(d.total.marginPct)}
                />
                <Kpi
                  label={m.dash_rr_col_avg_inventory()}
                  amount={d.total.averageInventory}
                  currency={d.currency}
                  sub={m.dash_ui4h_rr_cost({ amount: fm(d.total.cogs, d.currency) })}
                />
              </KpiGrid>
              {#key `${d.by}|${d.currency}`}
                <RetailTable
                  rows={d.rows}
                  columns={gmColumns(d.by, d.currency)}
                  getRowId={(r) => r.key}
                  label={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
                  sortBy="margin"
                />
              {/key}
              {@render more(d.rows.length, d.count)}
              {@render note(m.dash_rr_gmroi_note())}
              {#if d.otherCurrencies.length}
                {@render note(
                  m.dash_rr_other_currencies({ currencies: d.otherCurrencies.join(', ') }),
                )}
              {/if}
              {#if d.unmatchedRevenue !== 0}
                {@render note(m.dash_rr_unmatched({ amount: fm(d.unmatchedRevenue, d.currency) }))}
              {/if}
            {/snippet}
          </SectionView>
        {/if}
      </section>
    {/if}
  </div>
{/if}

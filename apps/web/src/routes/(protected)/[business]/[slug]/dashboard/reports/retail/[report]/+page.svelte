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
    Badge,
    Button,
    Field,
    Icon,
    PageTabs,
    PeriodStepper,
    SegmentedControl,
    Select,
    Skeleton,
    Table,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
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
  const period = $derived(analyticsPeriodFromParams(params, today));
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
  const tabs = $derived(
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
  const nameOf = (r: { name: string; linked: boolean; key: string }) =>
    r.name || (r.key === 'none' ? m.dash_rr_uncategorised() : m.dash_rr_unnamed());
</script>

{#snippet tableSkeleton(rows: number, cols: number)}
  <div class="flex flex-col divide-y border-y">
    {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
      <div class="flex items-center justify-between gap-4 py-3">
        <Skeleton class="h-4 w-40" />
        <div class="flex gap-6">
          {#each Array.from({ length: cols }, (_, j) => j) as j (j)}
            <Skeleton class="h-4 w-16 {j >= 2 ? 'hidden sm:block' : ''}" />
          {/each}
        </div>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet quiet(text: string)}
  <p class="border-y py-8 text-center text-sm text-muted-foreground">{text}</p>
{/snippet}

{#snippet nameCell(r: { name: string; code: string | null; linked: boolean; key: string })}
  <Table.Cell class="h-11 min-w-32 py-1.5 sm:min-w-40">
    <span class="flex flex-col">
      <span class="flex items-center gap-2">
        <span class={r.name ? 'text-foreground' : 'text-muted-foreground'}>{nameOf(r)}</span>
        {#if !r.linked && r.key !== 'none'}
          <Badge tone="neutral">{m.dash_rr_unlinked()}</Badge>
        {/if}
      </span>
      {#if r.code}
        <span class="font-mono text-[0.75rem] text-muted-foreground">{r.code}</span>
      {/if}
    </span>
  </Table.Cell>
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
  <StateNotice
    icon="forbidden"
    title={m.dash_rr_forbidden_title()}
    body={m.dash_rr_forbidden_body()}
  />
{:else if business && access}
  <div
    class="mx-auto flex w-full max-w-6xl flex-col gap-8 pb-24 sm:pb-8"
    data-retail-report={report}
  >
    <header class="flex flex-col gap-4">
      <div class="flex min-w-0 flex-col gap-1">
        <Button
          href="{base}/dashboard/reports?from={period.from}&to={period.to}"
          variant="ghost"
          size="sm"
          class="-ml-2 self-start"><Icon name="arrow-left" size={16} />{m.dash_rep_title()}</Button
        >
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {reportTitle(report)}
        </h1>
        <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">
          {reportLead(report)}
        </p>
      </div>
      <PageTabs label={m.dash_rr_tabs_label()} {tabs} />
    </header>

    {#if access.planLocked}
      <section class="border-t pt-2" data-section="plan-locked">
        <PlanLockedNotice
          feature="full-analytics"
          tenant={base}
          owner={access.owner}
          body={m.dash_rr_locked_body()}
        />
      </section>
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
        <div class="flex items-end">
          <Button href={csvHref} download variant="outline" data-export
            ><Icon name="download" size={16} />{m.dash_rep_download_csv()}</Button
          >
        </div>
      </div>

      <section aria-labelledby="report-title" class="flex flex-col gap-4" data-section="report">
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
              <Table.Root
                caption={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
              >
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{groupingLabel(d.by)}</Table.Head>
                    <Table.Head numeric class="hidden md:table-cell"
                      >{m.dash_rr_col_opening()}</Table.Head
                    >
                    <Table.Head numeric class="hidden md:table-cell"
                      >{m.dash_rr_col_received()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_rr_col_sold()}</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell"
                      >{m.dash_rr_col_closing()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_rr_col_sell_through()}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each d.rows as r (r.key)}
                    <Table.Row>
                      {@render nameCell(r)}
                      <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                        >{n(r.opening)}</Table.Cell
                      >
                      <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                        >{n(r.received)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">{n(r.sold)}</Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{n(r.closing)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{pct(r.sellThrough)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                  <Table.Row class="border-t font-medium" data-total>
                    <Table.Cell class="h-11 py-1.5">{m.dash_rr_total()}</Table.Cell>
                    <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                      >{n(d.total.opening)}</Table.Cell
                    >
                    <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                      >{n(d.total.received)}</Table.Cell
                    >
                    <Table.Cell numeric class="h-11 py-1.5">{n(d.total.sold)}</Table.Cell>
                    <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                      >{n(d.total.closing)}</Table.Cell
                    >
                    <Table.Cell numeric class="h-11 py-1.5">{pct(d.total.sellThrough)}</Table.Cell>
                  </Table.Row>
                </Table.Body>
              </Table.Root>
              {@render more(d.rows.length, d.count)}
              {@render note(m.dash_rr_st_note())}
            {/snippet}
          </SectionView>
        {:else if report === 'size-curve'}
          <SectionView
            state={sizeState}
            noun={m.dash_rr_noun()}
            onRetry={() => void sizeCurve.refetch()}
          >
            {#snippet loading()}{@render tableSkeleton(7, 5)}{/snippet}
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
                        class="h-2 rounded-full bg-muted-foreground/40"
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
                  ><span class="h-2 w-4 rounded-full bg-muted-foreground/40"
                  ></span>{m.dash_rr_col_stock_share()}</span
                >
              </p>
              <Table.Root
                caption={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
              >
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{m.dash_rr_col_size()}</Table.Head>
                    <Table.Head numeric>{m.dash_rr_col_sold()}</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell"
                      >{m.dash_rr_col_sold_share()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_rr_col_on_hand()}</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell"
                      >{m.dash_rr_col_stock_share()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_rr_col_gap()}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each d.rows as r (r.size)}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5 font-medium">{r.size}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{n(r.sold)}</Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{pct(r.soldShare)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">{n(r.onHand)}</Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{pct(r.stockShare)}</Table.Cell
                      >
                      <Table.Cell
                        numeric
                        class="h-11 py-1.5 {r.gapPts !== null && r.gapPts > 5
                          ? 'text-warning-soft-foreground'
                          : r.gapPts !== null && r.gapPts < -5
                            ? 'text-destructive'
                            : ''}">{pts(r.gapPts)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                  <Table.Row class="border-t font-medium" data-total>
                    <Table.Cell class="h-11 py-1.5">{m.dash_rr_total()}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{n(d.totalSold)}</Table.Cell>
                    <Table.Cell class="hidden sm:table-cell"></Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{n(d.totalOnHand)}</Table.Cell>
                    <Table.Cell class="hidden sm:table-cell"></Table.Cell>
                    <Table.Cell></Table.Cell>
                  </Table.Row>
                </Table.Body>
              </Table.Root>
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
              <Table.Root caption={m.dash_rr_caption_now({ report: reportTitle(report) })}>
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{groupingLabel(d.by)}</Table.Head>
                    <Table.Head numeric>{m.dash_rr_col_value()}</Table.Head>
                    {#each d.buckets as b (b)}
                      <Table.Head numeric>{m.dash_rr_col_days({ range: b })}</Table.Head>
                    {/each}
                    <Table.Head numeric>{m.dash_rr_col_unknown()}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each [...d.rows, { ...d.total, name: m.dash_rr_total(), key: 'total' }] as r (r.key)}
                    <Table.Row class={r.key === 'total' ? 'border-t font-medium' : ''}>
                      {#if r.key === 'total'}
                        <Table.Cell class="h-11 py-1.5">{m.dash_rr_total()}</Table.Cell>
                      {:else}
                        {@render nameCell(r)}
                      {/if}
                      <Table.Cell numeric class="h-11 py-1.5 font-medium">
                        <span class="flex flex-col items-end">
                          <span>{fm(r.value)}</span>
                          <span class="text-[0.75rem] font-normal text-muted-foreground"
                            >{m.dash_rr_units({ count: n(r.onHand) })}</span
                          >
                        </span>
                      </Table.Cell>
                      {#each r.bucketValue as v, i (i)}
                        <Table.Cell numeric class="h-11 py-1.5">
                          <span class="flex flex-col items-end">
                            <span class={v === 0 ? 'text-muted-foreground' : ''}
                              >{v === 0 ? '—' : fm(v)}</span
                            >
                            {#if r.bucketQty[i] !== 0}
                              <span class="text-[0.75rem] text-muted-foreground"
                                >{m.dash_rr_units({ count: n(r.bucketQty[i] ?? 0) })}</span
                              >
                            {/if}
                          </span>
                        </Table.Cell>
                      {/each}
                      <Table.Cell numeric class="h-11 py-1.5">
                        {r.unknownValue === 0 ? '—' : fm(r.unknownValue)}
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
              {@render note(m.dash_rr_ageing_note())}
            {/snippet}
          </SectionView>
        {:else if report === 'abc'}
          <SectionView state={abcState} noun={m.dash_rr_noun()} onRetry={() => void abc.refetch()}>
            {#snippet loading()}{@render tableSkeleton(8, 4)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none())}{/snippet}
            {#snippet data(d)}
              {#if abcCurrencies.length > 1}
                <SegmentedControl
                  aria-label={m.dash_rr_currency()}
                  value={abcCurrency}
                  options={abcCurrencies.map((c) => ({ value: c, label: c }))}
                  onValueChange={(v) => setParams({ currency: v })}
                />
              {/if}
              {#if abcBucket}
                <dl
                  class="grid grid-cols-1 divide-y border-y sm:grid-cols-3 sm:divide-x sm:divide-y-0"
                  data-abc-classes
                >
                  {#each abcBucket.classes as c (c.abc)}
                    <div class="flex min-w-0 flex-col gap-0.5 py-3 sm:px-3 sm:first:pl-0">
                      <dt class="text-[0.8125rem] text-muted-foreground">
                        {m.dash_rr_class({ abc: c.abc, count: n(c.count) })}
                      </dt>
                      <dd class="text-lg font-semibold text-foreground tabular-nums">
                        {fm(c.value, abcBucket.currency)}
                      </dd>
                      <dd class="text-[0.75rem] text-muted-foreground tabular-nums">
                        {pct(c.share)}
                      </dd>
                    </div>
                  {/each}
                </dl>
                <Table.Root
                  caption={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
                >
                  <Table.Header>
                    <tr class="border-b">
                      <Table.Head numeric class="hidden w-12 sm:table-cell"
                        >{m.dash_rr_col_rank()}</Table.Head
                      >
                      <Table.Head>{groupingLabel(d.by)}</Table.Head>
                      <Table.Head>{m.dash_rr_col_class()}</Table.Head>
                      <Table.Head numeric class="hidden sm:table-cell"
                        >{m.dash_rr_col_units()}</Table.Head
                      >
                      <Table.Head numeric
                        >{d.measure === 'margin'
                          ? m.dash_rr_col_margin()
                          : m.dash_rr_col_revenue()}</Table.Head
                      >
                      <Table.Head numeric class="hidden md:table-cell"
                        >{m.dash_rr_col_share()}</Table.Head
                      >
                      <Table.Head numeric class="hidden md:table-cell"
                        >{m.dash_rr_col_cumulative()}</Table.Head
                      >
                    </tr>
                  </Table.Header>
                  <Table.Body>
                    {#each abcBucket.rows as r (r.key)}
                      <Table.Row>
                        <Table.Cell
                          numeric
                          class="hidden h-11 py-1.5 text-muted-foreground sm:table-cell"
                          >{r.rank}</Table.Cell
                        >
                        {@render nameCell(r)}
                        <Table.Cell class="h-11 py-1.5">
                          <Badge
                            tone={r.abc === 'A' ? 'success' : r.abc === 'B' ? 'warning' : 'neutral'}
                            >{r.abc}</Badge
                          >
                        </Table.Cell>
                        <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                          >{n(r.units)}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5 font-medium"
                          >{fm(r.value, abcBucket.currency)}</Table.Cell
                        >
                        <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                          >{pct(r.share)}</Table.Cell
                        >
                        <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                          >{pct(r.cumulative)}</Table.Cell
                        >
                      </Table.Row>
                    {/each}
                  </Table.Body>
                </Table.Root>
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
              <Table.Root caption={m.dash_rr_caption_now({ report: reportTitle(report) })}>
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{groupingLabel(d.by)}</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell"
                      >{m.dash_rr_col_items()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_rr_col_on_hand()}</Table.Head>
                    <Table.Head numeric>{m.dash_rr_col_value()}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each d.rows as r (r.key)}
                    <Table.Row>
                      {@render nameCell(r)}
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{n(r.items)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">
                        <span class="flex flex-col items-end">
                          <span>{n(r.onHand)}</span>
                          {#if r.negativeItems > 0}
                            <span class="text-[0.75rem] text-warning-soft-foreground"
                              >{m.dash_rr_negative({ count: n(r.negativeItems) })}</span
                            >
                          {/if}
                        </span>
                      </Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{fm(r.value, d.currency)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                  <Table.Row class="border-t font-medium" data-total>
                    <Table.Cell class="h-11 py-1.5">{m.dash_rr_total()}</Table.Cell>
                    <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                      >{n(d.totalItems)}</Table.Cell
                    >
                    <Table.Cell numeric class="h-11 py-1.5">{n(d.totalOnHand)}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5"
                      >{fm(d.totalValue, d.currency)}</Table.Cell
                    >
                  </Table.Row>
                </Table.Body>
              </Table.Root>
              {@render more(d.rows.length, d.count)}
              <section
                class="flex flex-col gap-2 border-t pt-6"
                aria-labelledby="parity-title"
                data-parity
              >
                <h3 id="parity-title" class="text-base font-semibold text-foreground">
                  {m.dash_rr_parity_title()}
                </h3>
                {#if !d.parity.complete}
                  {@render note(m.dash_rr_parity_filtered())}
                {:else}
                  <dl class="flex max-w-xl flex-col text-[0.875rem] leading-7">
                    <div class="flex justify-between gap-6">
                      <dt class="text-muted-foreground">{m.dash_rr_parity_valuation()}</dt>
                      <dd class="tabular-nums">{fm(d.parity.valuation, d.currency)}</dd>
                    </div>
                    <div class="flex justify-between gap-6">
                      <dt class="text-muted-foreground">{m.dash_rr_parity_ledger()}</dt>
                      <dd class="tabular-nums">{fm(d.parity.stockLedger, d.currency)}</dd>
                    </div>
                    <div class="flex justify-between gap-6">
                      <dt class="text-muted-foreground">{m.dash_rr_parity_books()}</dt>
                      <dd class="tabular-nums">
                        {d.parity.books === null ? '—' : fm(d.parity.books, d.currency)}
                      </dd>
                    </div>
                  </dl>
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
                      class="flex items-center gap-1.5 text-[0.8125rem] text-success"
                      data-parity-ok
                    >
                      <Icon name="check-circle" size={16} />{m.dash_rr_parity_match()}
                    </p>
                  {:else}
                    <p class="text-[0.8125rem] text-warning-soft-foreground" data-parity-gap>
                      {m.dash_rr_parity_gap({
                        amount: fm(d.parity.booksDifference ?? 0, d.currency),
                      })}
                      {#if d.parity.pendingDocuments > 0}
                        {m.dash_rr_parity_pending({ count: n(d.parity.pendingDocuments) })}
                      {/if}
                    </p>
                  {/if}
                {/if}
              </section>
            {/snippet}
          </SectionView>
        {:else if report === 'gmroi'}
          <SectionView state={gmState} noun={m.dash_rr_noun()} onRetry={() => void gmroi.refetch()}>
            {#snippet loading()}{@render tableSkeleton(6, 5)}{/snippet}
            {#snippet empty()}{@render quiet(m.dash_rr_none())}{/snippet}
            {#snippet data(d)}
              <Table.Root
                caption={m.dash_rr_caption({ report: reportTitle(report), range: rangeLabel })}
              >
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{groupingLabel(d.by)}</Table.Head>
                    <Table.Head numeric class="hidden md:table-cell"
                      >{m.dash_rr_col_revenue()}</Table.Head
                    >
                    <Table.Head numeric class="hidden lg:table-cell"
                      >{m.dash_rr_col_cogs()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_rr_col_margin()}</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell"
                      >{m.dash_rr_col_avg_inventory()}</Table.Head
                    >
                    <Table.Head numeric>{m.dash_rr_col_gmroi()}</Table.Head>
                    <Table.Head numeric class="hidden md:table-cell"
                      >{m.dash_rr_col_gmroi_year()}</Table.Head
                    >
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each [...d.rows, { ...d.total, key: 'total' }] as r (r.key)}
                    <Table.Row class={r.key === 'total' ? 'border-t font-medium' : ''}>
                      {#if r.key === 'total'}
                        <Table.Cell class="h-11 py-1.5">{m.dash_rr_total()}</Table.Cell>
                      {:else}
                        {@render nameCell(r)}
                      {/if}
                      <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                        >{fm(r.revenue, d.currency)}</Table.Cell
                      >
                      <Table.Cell numeric class="hidden h-11 py-1.5 lg:table-cell"
                        >{fm(r.cogs, d.currency)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">
                        <span class="flex flex-col items-end">
                          <span>{fm(r.margin, d.currency)}</span>
                          <span class="text-[0.75rem] text-muted-foreground"
                            >{pct(r.marginPct)}</span
                          >
                        </span>
                      </Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{fm(r.averageInventory, d.currency)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{r.gmroi === null ? '—' : r.gmroi.toFixed(2)}</Table.Cell
                      >
                      <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                        >{r.gmroiAnnualised === null
                          ? '—'
                          : r.gmroiAnnualised.toFixed(2)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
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

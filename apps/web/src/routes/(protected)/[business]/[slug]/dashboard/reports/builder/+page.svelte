<script lang="ts">
  import { saveFile } from '$lib/files/save';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { untrack } from 'svelte';
  import {
    ANALYTICS_PRESETS,
    REPORT_MAX_DIMENSIONS,
    analyticsPresetPeriod,
    catalogKeys,
    classifyAnalyticsPeriod,
    dateKey,
    exportReportResult,
    fetchCatalogCategories,
    fetchReportDimensions,
    fetchSavedReports,
    fetchWholeTeam,
    formatMoney,
    formatTime,
    periodLabel,
    reportKeys,
    runReport,
    saveReport,
    savedReportQuery,
    stepAnalyticsPeriod,
    teamKeys,
    toPresentedError,
    toSectionState,
    type ReportColumn,
    type ReportDimensionsData,
    type ReportQuery,
    type ReportResult,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { ORDER_PAYMENT_METHODS, ORDER_SOURCES, ORDER_STATUSES } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    EmptyState,
    Field,
    Icon,
    Input,
    PeriodStepper,
    Select,
    Skeleton,
    Switch,
    Table,
  } from '@ocopus/ui';
  import { methodLabel } from '$lib/finance/format';
  import { orderSourceLabel } from '$lib/i18n/labels';
  import SectionView from '$lib/section/SectionView.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * The report builder (analytics-brief §6.4 an17/an18; PRD 14 ANL-FR-31..36,
   * -48). Pick up to two dimensions and the figures, filter, run: the server
   * returns the rows (≤ 1,000), totals over every row and whether the result
   * was cut. Nothing is added up here: the TOTAL row is the server's, shown
   * for additive figures only. Save and Export are server calls too.
   */
  let { data }: PageProps = $props();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const access = $derived(data.builder);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const businessId = $derived(business?.id ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const cur = $derived(business?.currency ?? 'INR');
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const on = $derived(browser && !!business && !!access?.allowed);
  const today = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');

  // ── Catalogue of dimensions and figures (from the API) ──────────────
  const catalogue = createQuery(() => ({
    queryKey: reportKeys.dimensions(businessId),
    queryFn: () => fetchReportDimensions(client, businessId),
    enabled: on,
    staleTime: Infinity,
  }));
  const catalogueState = $derived(
    toSectionState<ReportDimensionsData>(catalogue, { isEmpty: () => false }),
  );
  const team = createQuery(() => ({
    queryKey: teamKeys.list(businessId, { status: 'active' }),
    queryFn: () => fetchWholeTeam(client, businessId, { status: 'active' }),
    enabled: on && !!access?.staffPicker,
  }));
  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
    enabled: on && !!access?.categoryPicker,
  }));

  // ── The form ─────────────────────────────────────────────────────────
  let from = $state('');
  let to = $state('');
  let dim1 = $state('date');
  let dim2 = $state('');
  let metrics = $state<string[]>(['netSales', 'bills']);
  let staffId = $state('');
  let category = $state('');
  let paymentMethod = $state('');
  let orderSource = $state('');
  let orderStatus = $state('');

  $effect(() => {
    if (today && !from) {
      const p = analyticsPresetPeriod('last_30_days', today);
      untrack(() => {
        from = p.from;
        to = p.to;
      });
    }
  });

  const dims = $derived(catalogue.data?.dimensions ?? []);
  const metricDefs = $derived(catalogue.data?.metrics ?? []);
  const familyOf = (key: string) => dims.find((d) => d.key === key)?.family ?? 'order';
  const chosenDims = $derived([dim1, dim2].filter(Boolean).slice(0, REPORT_MAX_DIMENSIONS));
  const itemRows = $derived(chosenDims.some((d) => familyOf(d) === 'item'));
  const splitByMethod = $derived(chosenDims.includes('paymentMethod') || !!paymentMethod);
  const metricDisabled = (family: string) =>
    (itemRows && family !== 'item') || (splitByMethod && family === 'item');
  const usableMetrics = $derived(
    metrics.filter((k) => !metricDisabled(metricDefs.find((x) => x.key === k)?.family ?? 'order')),
  );
  const figuresHint = $derived(
    itemRows ? m.dash_bld_hint_items() : splitByMethod ? m.dash_bld_hint_method() : null,
  );
  const hasOrderFigures = $derived(
    usableMetrics.some((k) => metricDefs.find((x) => x.key === k)?.family === 'order'),
  );

  const draft = $derived<ReportQuery>({
    dimensions: chosenDims,
    metrics: usableMetrics,
    filters: {
      from,
      to,
      ...(staffId ? { staffId } : {}),
      ...(category ? { category } : {}),
      ...(paymentMethod ? { paymentMethod: paymentMethod as never } : {}),
      ...(orderSource ? { orderSource: orderSource as never } : {}),
      ...(orderStatus ? { orderStatus: orderStatus as never } : {}),
    },
  });

  const dimOptions = $derived(dims.map((d) => ({ value: d.key, label: d.label })));
  const dim2Options = $derived([
    { value: '', label: m.common_none() },
    ...dims.filter((d) => d.key !== dim1).map((d) => ({ value: d.key, label: d.label })),
  ]);
  const staffOptions = $derived([
    { value: '', label: m.dash_bld_everyone() },
    ...(team.data?.members ?? []).map((mb) => ({
      value: mb.userId,
      label: mb.user?.name?.trim() || mb.user?.email || m.dash_bld_member(),
    })),
  ]);
  const categoryOptions = $derived([
    { value: '', label: m.dash_bld_every_category() },
    ...(categories.data ?? []).map((c) => ({ value: c.id, label: c.name })),
  ]);
  const methodOptions = $derived([
    { value: '', label: m.finance_export_every_method() },
    ...ORDER_PAYMENT_METHODS.map((mth) => ({ value: mth, label: methodLabel(mth) })),
  ]);
  const sourceOptions = $derived([
    { value: '', label: m.dash_bld_every_source() },
    ...ORDER_SOURCES.map((s) => ({ value: s, label: orderSourceLabel(s) ?? s })),
  ]);
  // Message functions, called when the options are built (in a `$derived`).
  const STATUS_WORDS: Record<string, () => string> = {
    active: m.dash_bld_status_active,
    pending_approval: m.dash_bld_status_pending_approval,
    preparing: m.dash_bld_status_preparing,
    ready: m.dash_bld_status_ready,
    serving: m.dash_bld_status_serving,
    completed: m.dash_bld_status_completed,
    cancelled: m.dash_bld_status_cancelled,
    refunded: m.dash_bld_status_refunded,
  };
  const statusOptions = $derived([
    { value: '', label: m.finance_export_every_status() },
    ...ORDER_STATUSES.map((s) => ({ value: s, label: STATUS_WORDS[s]?.() ?? s })),
  ]);

  // ── Run: the submitted query is the key ──────────────────────────────
  let submitted = $state<ReportQuery | null>(null);
  const result = createQuery(() => ({
    queryKey: reportKeys.result(businessId, submitted ?? { dimensions: [], metrics: [] }),
    queryFn: () => runReport(client, businessId, submitted as ReportQuery),
    enabled: on && !!submitted,
    retry: false,
  }));
  const resultState = $derived(
    toSectionState<ReportResult>(result, { isEmpty: (d) => d.rows.length === 0 }),
  );
  const canRun = $derived(!!from && !!to && chosenDims.length > 0 && usableMetrics.length > 0);
  function run() {
    if (!canRun) return;
    submitted = JSON.parse(JSON.stringify(draft)) as ReportQuery;
  }

  // ── A saved report (?saved=:id): fill the form and run it ────────────
  const savedId = $derived(page.url.searchParams.get('saved'));
  const savedList = createQuery(() => ({
    queryKey: reportKeys.saved(businessId),
    queryFn: () => fetchSavedReports(client, businessId),
    enabled: on && !!savedId && !!access?.saved,
  }));
  let loadedSaved = $state<string | null>(null);
  const savedReport = $derived(savedList.data?.find((x) => x.id === savedId) ?? null);
  $effect(() => {
    const rep = savedReport;
    if (!rep || loadedSaved === rep.id) return;
    untrack(() => {
      const q = savedReportQuery(rep);
      dim1 = q.dimensions[0] ?? 'date';
      dim2 = q.dimensions[1] ?? '';
      metrics = [...q.metrics];
      from = q.filters?.from ?? from;
      to = q.filters?.to ?? to;
      staffId = q.filters?.staffId ?? '';
      category = q.filters?.category ?? '';
      paymentMethod = q.filters?.paymentMethod ?? '';
      orderSource = q.filters?.orderSource ?? '';
      orderStatus = q.filters?.orderStatus ?? '';
      loadedSaved = rep.id;
      submitted = { ...q, filters: { ...q.filters, from, to } };
    });
  });
  const savedMissing = $derived(
    !!savedId && savedList.isSuccess && !savedReport ? m.dash_bld_saved_missing() : null,
  );

  // ── Range stepper ────────────────────────────────────────────────────
  const period = $derived(
    from && to && today
      ? { from, to, preset: classifyAnalyticsPeriod(from, to, today) }
      : { from: today, to: today, preset: 'today' as const },
  );
  const rangeWords = $derived(today && from ? periodLabel(period, today) : '');
  const setRange = (f: string, t: string) => {
    from = f;
    to = t;
  };

  // ── Result display ───────────────────────────────────────────────────
  const res = $derived(result.data);
  const cell = (c: ReportColumn, v: number | null | undefined) =>
    v === null || v === undefined
      ? '—'
      : c.format === 'currency'
        ? formatMoney(v, res?.meta.currency ?? cur)
        : v.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  const dimCols = $derived(res?.columns.filter((c) => c.kind === 'dimension') ?? []);
  const metCols = $derived(res?.columns.filter((c) => c.kind === 'metric') ?? []);
  const errorText = $derived(result.isError ? toPresentedError(result.error).message : null);

  // ── Export (server CSV of the shown result) ──────────────────────────
  let exporting = $state(false);
  let exportError = $state<string | null>(null);
  async function exportCsv() {
    if (!submitted) return;
    exporting = true;
    exportError = null;
    try {
      const blob = await exportReportResult(client, businessId, submitted);
      await saveFile(
        blob,
        `report-${submitted.filters?.from ?? ''}-to-${submitted.filters?.to ?? ''}.csv`,
      );
    } catch (e) {
      exportError = toPresentedError(e).message;
    } finally {
      exporting = false;
    }
  }

  // ── Save ─────────────────────────────────────────────────────────────
  let saveOpen = $state(false);
  let saveName = $state('');
  let saveShared = $state(false);
  let saveBusy = $state(false);
  let saveError = $state<string | null>(null);
  let savedNote = $state<string | null>(null);
  const nameError = $derived(saveName.trim().length > 100 ? m.dash_bld_name_too_long() : null);
  async function save() {
    if (!submitted || !saveName.trim() || nameError) return;
    saveBusy = true;
    saveError = null;
    try {
      const rep = await saveReport(client, businessId, {
        name: saveName.trim(),
        isShared: saveShared,
        config: submitted,
      });
      saveOpen = false;
      savedNote = m.dash_bld_saved_as({ name: rep.name });
      await queryClient.invalidateQueries({ queryKey: reportKeys.saved(businessId) });
      void goto(`${page.url.pathname}?saved=${rep.id}`, {
        replaceState: true,
        keepFocus: true,
        noScroll: true,
      });
      loadedSaved = rep.id;
    } catch (e) {
      saveError = toPresentedError(e).message;
    } finally {
      saveBusy = false;
    }
  }
  const executedAt = $derived(res ? formatTime(res.meta.executedAt, { timeZone: tz }) : null);
</script>

<svelte:head><title>{m.dash_bld_head_title({ business: business?.name ?? '' })}</title></svelte:head
>

{#snippet groupHead(title: string, sub: string | null = null)}
  <div class="flex flex-col gap-0.5">
    <h2 class="text-[0.9375rem] font-semibold text-foreground">{title}</h2>
    {#if sub}<p class="text-[0.8125rem] leading-5 text-muted-foreground">{sub}</p>{/if}
  </div>
{/snippet}

{#if business && access && access.planLocked}
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-2 pb-24 sm:pb-8" data-builder>
    <a
      href="{base}/dashboard/reports"
      class="inline-flex min-h-11 items-center gap-1 self-start rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      ><Icon name="arrow-left" size={16} />{m.dash_reports()}</a
    >
    <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
      {m.dash_bld_title()}
    </h1>
    <PlanLockedNotice
      feature="full-analytics"
      tenant={base}
      owner={access.owner}
      body={m.dash_bld_locked_body()}
    />
  </div>
{:else if business && access && !access.allowed}
  <StateNotice
    icon="forbidden"
    title={m.dash_bld_forbidden_title()}
    body={m.dash_bld_forbidden_body()}
  />
{:else if business && access}
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-8 pb-24 sm:pb-8" data-builder>
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <a
          href="{base}/dashboard/reports"
          class="inline-flex min-h-11 items-center gap-1 self-start rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          ><Icon name="arrow-left" size={16} />{m.dash_reports()}</a
        >
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {savedReport ? savedReport.name : m.dash_bld_title()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {m.dash_bld_intro()}
        </p>
      </div>
      {#if access.readOnly}
        <p class="text-[0.8125rem] text-muted-foreground">
          {m.dash_bld_support_view()}
        </p>
      {/if}
    </header>

    {#if savedMissing}<Alert tone="warning">{savedMissing}</Alert>{/if}

    <SectionView
      state={catalogueState}
      noun={m.dash_noun_report_options()}
      onRetry={() => void catalogue.refetch()}
    >
      {#snippet loading()}
        <div class="grid gap-10 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <div class="flex flex-col gap-4">
            {#each [0, 1, 2, 3, 4] as i (i)}<Skeleton class="h-11 w-full" />{/each}
          </div>
          <Skeleton class="h-72 w-full rounded-lg" />
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data()}
        <div class="grid gap-10 lg:grid-cols-[20rem_minmax(0,1fr)] lg:gap-12">
          <!-- an17 left: the question. -->
          <form
            class="flex flex-col divide-y border-y"
            aria-label={m.dash_bld_report()}
            onsubmit={(e) => {
              e.preventDefault();
              run();
            }}
          >
            <div class="flex flex-col gap-3 py-5">
              {@render groupHead(m.dash_bld_range(), rangeWords)}
              <PeriodStepper
                label={rangeWords}
                {from}
                {to}
                max={today}
                presets={ANALYTICS_PRESETS}
                activePreset={period.preset === 'custom' ? null : period.preset}
                nextDisabled={!stepAnalyticsPeriod(period, 1, today)}
                onPrev={() => {
                  const p = stepAnalyticsPeriod(period, -1, today);
                  if (p) setRange(p.from, p.to);
                }}
                onNext={() => {
                  const p = stepAnalyticsPeriod(period, 1, today);
                  if (p) setRange(p.from, p.to);
                }}
                onPreset={(id) => {
                  const preset = ANALYTICS_PRESETS.find((p) => p.id === id);
                  if (!preset) return;
                  const p = analyticsPresetPeriod(preset.id, today);
                  setRange(p.from, p.to);
                }}
                onCustom={(f, t) => setRange(f, t)}
              />
            </div>

            <div class="flex flex-col gap-3 py-5">
              {@render groupHead(m.dash_bld_rows())}
              <Field.Root>
                <Field.Label>{m.dash_bld_group_by()}</Field.Label>
                <Select
                  value={dim1}
                  options={dimOptions}
                  onValueChange={(v) => {
                    dim1 = v;
                    if (dim2 === v) dim2 = '';
                  }}
                />
              </Field.Root>
              <Field.Root>
                <Field.Label>{m.dash_bld_then_by()}</Field.Label>
                <Select bind:value={dim2} options={dim2Options} />
              </Field.Root>
            </div>

            <fieldset
              class="flex flex-col gap-3 py-5"
              aria-describedby={figuresHint ? 'figures-hint' : undefined}
            >
              <legend class="p-0">
                <h2 class="text-[0.9375rem] font-semibold text-foreground">
                  {m.dash_bld_figures()}
                </h2>
              </legend>
              {#if figuresHint}
                <p id="figures-hint" class="text-[0.8125rem] leading-5 text-muted-foreground">
                  {figuresHint}
                </p>
              {/if}
              <div class="flex flex-col">
                {#each metricDefs as mt (mt.key)}
                  {@const off = metricDisabled(mt.family)}
                  <Field.Root
                    orientation="horizontal"
                    disabled={off}
                    class="min-h-11 flex-nowrap items-start gap-3 py-1.5"
                  >
                    <Checkbox
                      class="mt-0.5 shrink-0"
                      checked={metrics.includes(mt.key) && !off}
                      onCheckedChange={(v) => {
                        metrics = v
                          ? [...metrics.filter((k) => k !== mt.key), mt.key]
                          : metrics.filter((k) => k !== mt.key);
                      }}
                    />
                    <div class="flex min-w-0 flex-1 flex-col">
                      <Field.Label>{mt.label}</Field.Label>
                      <Field.Description>{mt.description}</Field.Description>
                    </div>
                  </Field.Root>
                {/each}
              </div>
            </fieldset>

            <div class="flex flex-col gap-3 py-5">
              {@render groupHead(m.dash_bld_filters())}
              {#if access.staffPicker}
                <Field.Root>
                  <Field.Label>{m.dash_bld_staff()}</Field.Label>
                  <Select bind:value={staffId} options={staffOptions} />
                </Field.Root>
              {/if}
              {#if access.categoryPicker}
                <Field.Root>
                  <Field.Label>{m.dash_bld_category()}</Field.Label>
                  <Select bind:value={category} options={categoryOptions} />
                  {#if category && hasOrderFigures}
                    <Field.Description>{m.dash_bld_category_hint()}</Field.Description>
                  {/if}
                </Field.Root>
              {/if}
              <Field.Root>
                <Field.Label>{m.dash_bld_payment_method()}</Field.Label>
                <Select bind:value={paymentMethod} options={methodOptions} />
              </Field.Root>
              <Field.Root>
                <Field.Label>{m.dash_bld_source()}</Field.Label>
                <Select bind:value={orderSource} options={sourceOptions} />
              </Field.Root>
              <Field.Root>
                <Field.Label>{m.dash_bld_status()}</Field.Label>
                <Select bind:value={orderStatus} options={statusOptions} />
              </Field.Root>
            </div>

            <div class="flex flex-wrap gap-2 py-5">
              <Button type="submit" disabled={!canRun} loading={result.isFetching && !!submitted}>
                <Icon name="start" size={16} />{m.dash_bld_run()}
              </Button>
            </div>
          </form>

          <!-- an17 right: the answer. -->
          <section aria-labelledby="result-title" class="flex min-w-0 flex-col gap-4" data-result>
            <div class="flex flex-wrap items-end justify-between gap-3">
              <div class="flex flex-col gap-0.5">
                <h2 id="result-title" class="text-base font-semibold tracking-tight">
                  {m.dash_bld_result()}
                </h2>
                {#if res}
                  <p class="text-[0.8125rem] text-muted-foreground">
                    {m.dash_bld_meta({
                      rows: m.dash_bld_rows_count({
                        count: res.meta.totalRows,
                        shown: res.meta.totalRows.toLocaleString('en-IN'),
                      }),
                      range:
                        res.meta.from === res.meta.to
                          ? res.meta.from
                          : m.dash_bld_date_range({ from: res.meta.from, to: res.meta.to }),
                      time: executedAt ?? '',
                    })}
                  </p>
                {/if}
              </div>
              {#if res && res.rows.length > 0}
                <div class="flex flex-wrap gap-2">
                  {#if access.exportCsv}
                    <Button variant="outline" loading={exporting} onclick={exportCsv}>
                      <Icon name="download" size={16} />{m.dash_bld_export_csv()}
                    </Button>
                  {/if}
                  {#if access.save}
                    <Button
                      variant="outline"
                      onclick={() => {
                        saveError = null;
                        saveName = savedReport?.name ?? '';
                        saveOpen = true;
                      }}><Icon name="favourite" size={16} />{m.common_save()}</Button
                    >
                  {/if}
                </div>
              {/if}
            </div>
            {#if savedNote}<Alert tone="success">{savedNote}</Alert>{/if}
            {#if exportError}<Alert tone="destructive">{exportError}</Alert>{/if}

            {#if !submitted}
              <EmptyState
                icon="reports"
                align="start"
                level={3}
                title={m.dash_bld_empty_title()}
                description={m.dash_bld_empty_body()}
              />
            {:else if result.isError && errorText}
              <Alert tone="destructive" title={m.dash_bld_cant_run()}>{errorText}</Alert>
            {:else}
              <SectionView
                level={3}
                state={resultState}
                noun={m.dash_noun_report()}
                onRetry={() => void result.refetch()}
              >
                {#snippet loading()}
                  <div class="flex flex-col divide-y border-y">
                    {#each [0, 1, 2, 3, 4, 5] as i (i)}
                      <div class="flex justify-between gap-4 py-3">
                        <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-24" />
                      </div>
                    {/each}
                  </div>
                {/snippet}
                {#snippet empty()}
                  <p class="border-y py-8 text-center text-sm text-muted-foreground">
                    {m.dash_bld_no_rows()}
                  </p>
                {/snippet}
                {#snippet data(d)}
                  {#if d.meta.truncated}
                    <Alert tone="info">
                      {m.dash_bld_truncated({
                        shown: d.meta.rowCount.toLocaleString('en-IN'),
                        total: d.meta.totalRows.toLocaleString('en-IN'),
                      })}
                    </Alert>
                  {/if}
                  {#if d.meta.excluded.count > 0}
                    <p class="text-xs text-muted-foreground">
                      {m.dash_bld_excluded({
                        count: d.meta.excluded.count.toLocaleString('en-IN'),
                        currencies: d.meta.excluded.currencies.join(', '),
                        currency: d.meta.currency,
                      })}
                    </p>
                  {/if}
                  <Table.Root caption={m.dash_bld_result_caption()}>
                    <Table.Header>
                      <tr class="border-b">
                        {#each dimCols as c (c.key)}<Table.Head>{c.label}</Table.Head>{/each}
                        {#each metCols as c (c.key)}<Table.Head numeric>{c.label}</Table.Head
                          >{/each}
                      </tr>
                    </Table.Header>
                    <Table.Body>
                      {#each d.rows as row, i (row.keys.join('|') || i)}
                        <Table.Row>
                          {#each row.labels as label, j (j)}
                            <Table.Cell class="h-11 max-w-56 truncate py-1.5">{label}</Table.Cell>
                          {/each}
                          {#each metCols as c (c.key)}
                            <Table.Cell numeric class="h-11 py-1.5"
                              >{cell(c, row.metrics[c.key])}</Table.Cell
                            >
                          {/each}
                        </Table.Row>
                      {/each}
                      <Table.Row class="border-t font-medium">
                        {#each dimCols as c, j (c.key)}
                          <Table.Cell class="h-11 py-1.5"
                            >{j === 0 ? m.dash_an_total() : ''}</Table.Cell
                          >
                        {/each}
                        {#each metCols as c (c.key)}
                          <Table.Cell numeric class="h-11 py-1.5"
                            >{c.additive ? cell(c, d.totals[c.key]) : ''}</Table.Cell
                          >
                        {/each}
                      </Table.Row>
                    </Table.Body>
                  </Table.Root>
                {/snippet}
              </SectionView>
            {/if}
          </section>
        </div>
      {/snippet}
    </SectionView>
  </div>

  <Dialog.Root bind:open={saveOpen}>
    <Dialog.Content class="max-w-md">
      <Dialog.Header>
        <Dialog.Title>{m.dash_bld_save_title()}</Dialog.Title>
        <Dialog.Description>{m.dash_bld_save_body()}</Dialog.Description>
      </Dialog.Header>
      <form
        class="flex flex-col gap-5"
        onsubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field.Root required>
          <Field.Label>{m.common_name()}</Field.Label>
          <Input bind:value={saveName} maxlength={100} autocomplete="off" />
          <Field.Error message={nameError} />
        </Field.Root>
        <Field.Root orientation="horizontal" class="items-center justify-between gap-4">
          <div class="flex flex-col">
            <Field.Label>{m.dash_bld_share()}</Field.Label>
            <Field.Description>{m.dash_bld_share_hint()}</Field.Description>
          </div>
          <Switch bind:checked={saveShared} />
        </Field.Root>
        {#if saveError}<Alert tone="destructive">{saveError}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" type="button" onclick={() => (saveOpen = false)}
            >{m.common_cancel()}</Button
          >
          <Button type="submit" loading={saveBusy} disabled={!saveName.trim() || !!nameError}
            >{m.dash_bld_save_report()}</Button
          >
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
{/if}

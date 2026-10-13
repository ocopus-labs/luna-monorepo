<script lang="ts">
  import AskPrompt from '$lib/assistant/AskPrompt.svelte';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ANALYTICS_PRESETS,
    accountingDownloadPath,
    analyticsPeriodFromParams,
    analyticsPresetPeriod,
    customersExportPath,
    dateKey,
    deleteSavedReport,
    expensesExportPath,
    fetchAccountingExports,
    fetchReport,
    fetchSavedReports,
    formatMoney,
    formatMoneyCompact,
    formatTime,
    inventoryExportPath,
    paymentsExportPath,
    periodLabel,
    reportExportPath,
    reportKeys,
    salesExportPath,
    shortDay,
    signedMoney,
    stepAnalyticsPeriod,
    taxKeys,
    teamExportPath,
    toPresentedError,
    toSectionState,
    type AccountingExport,
    type ReportHubData,
    type SavedReport,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { ACCOUNTING_PROVIDERS } from '@ocopus/domain/browser';
  import {
    Alert,
    Badge,
    Button,
    ConfirmDialog,
    EmptyState,
    Icon,
    IconButton,
    PeriodStepper,
    SegmentedControl,
    Skeleton,
    Table,
    type BadgeTone,
  } from '@ocopus/ui';
  import { TrendChart, type TrendDatum } from '@ocopus/ui/charts';
  import { publicEnv } from '$lib/env';
  import { rangeLabel as filingRange } from '$lib/finance/gst/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import ItemThumb from '$lib/catalog/ItemThumb.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';

  /**
   * Reports (analytics-brief §6.3, an13–an16; PRD 14 ANL-FR-23..37, -48..50).
   * The sales summary in the GST order with the server's reconciliation
   * line, daily rows, items, categories, the payment-method buckets, sources
   * and staff; quick exports (server files, named by the server); saved
   * reports; and the accounting-export history. ACCOUNTANT gets the
   * accountant hub: the summary, GST and Exports, nothing else (D9).
   *
   * One request for the figures (`analytics/report`), one per list; every
   * figure is a server aggregate formatted here, never summed.
   */
  let { data }: PageProps = $props();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const access = $derived(data.reports);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const businessId = $derived(business?.id ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const cur = $derived(business?.currency ?? 'INR');
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const api = $derived(publicEnv().PUBLIC_API_BASE);
  const on = $derived(browser && !!business && !!access?.allowed);
  const full = $derived(!!access?.full);

  // ── Range ────────────────────────────────────────────────────────────
  const params = $derived(page.url.searchParams);
  const today = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');
  const period = $derived(analyticsPeriodFromParams(params, today));
  const presetName = $derived(ANALYTICS_PRESETS.find((p) => p.id === period.preset)?.label ?? null);
  const rangeWords = $derived(today ? periodLabel(period, today) : '');
  const rangeText = $derived(
    period.preset === 'last_7_days' || period.preset === 'last_30_days'
      ? `${presetName}, ${rangeWords}`
      : rangeWords,
  );
  function setPeriod(from: string, to: string) {
    const url = new URL(page.url);
    const def = analyticsPresetPeriod('last_30_days', today);
    if (from === def.from && to === def.to) {
      url.searchParams.delete('from');
      url.searchParams.delete('to');
    } else {
      url.searchParams.set('from', from);
      url.searchParams.set('to', to);
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  // ── Queries: one per section ─────────────────────────────────────────
  const report = createQuery(() => ({
    queryKey: reportKeys.hub(businessId, period.from, period.to),
    queryFn: () => fetchReport(client, businessId, period.from, period.to),
    enabled: on && !!access?.figures,
  }));
  const saved = createQuery(() => ({
    queryKey: reportKeys.saved(businessId),
    queryFn: () => fetchSavedReports(client, businessId),
    enabled: on && full && !!access?.saved,
  }));
  const history = createQuery(() => ({
    queryKey: taxKeys.accountingList(businessId, 0),
    queryFn: () => fetchAccountingExports(client, businessId, 0, 5),
    enabled: on && full && !!access?.accountingHistory,
  }));
  const reportState = $derived(toSectionState<ReportHubData>(report, { isEmpty: () => false }));
  const historyState = $derived(
    toSectionState<{ exports: AccountingExport[] }>(history, {
      isEmpty: (d) => d.exports.length === 0,
    }),
  );
  const savedState = $derived(
    toSectionState<SavedReport[]>(saved, { isEmpty: (d) => d.length === 0 }),
  );

  // ── Words and formatting (display only) ──────────────────────────────
  const m = (v: number) => formatMoney(v, cur);
  const neg = (v: number) => (v === 0 ? m(0) : signedMoney(-v, cur));
  const n = (v: number) => v.toLocaleString('en-IN');
  const qty = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  const plural = (count: number, one: string, many: string) =>
    `${n(count)} ${count === 1 ? one : many}`;
  const r = $derived(report.data);
  const asOf = $derived(r ? formatTime(r.asOf, { timeZone: tz }) : null);

  // an13: the summary in the GST order.
  type SummaryRow = { label: string; value: string; hint?: string; strong?: boolean };
  const summaryRows = $derived.by<SummaryRow[]>(() => {
    const s = r?.summary;
    if (!s) return [];
    return [
      { label: 'Gross sales', value: m(s.grossSales), hint: 'Bills settled, incl. GST' },
      {
        label: 'Refunds',
        value: neg(s.refunds),
        hint: s.creditNotes ? plural(s.creditNotes, 'credit note', 'credit notes') : undefined,
      },
      {
        label: 'Net sales',
        value: m(s.netSales),
        hint: 'Equals the GST return',
        strong: true,
      },
      { label: 'Of which tax', value: m(s.tax) },
      { label: 'Taxable value', value: m(s.taxableValue), hint: 'Net sales before tax' },
      { label: 'Discounts', value: m(s.discounts), hint: 'On bills in this period' },
      { label: 'Service charge', value: m(s.serviceCharge) },
      { label: 'Bills', value: n(s.bills), hint: 'A refunded bill still counts' },
      {
        label: 'Average bill',
        value: s.averageBill === null ? '—' : m(s.averageBill),
        hint: 'Gross sales ÷ bills',
      },
    ];
  });
  const reconciliation = $derived.by(() => {
    const c = r?.reconciliation;
    if (!c) return null;
    const parts = [
      `Item sales ${m(c.itemSales)}`,
      `− discounts ${m(c.discounts)}`,
      `+ service charge ${m(c.serviceCharge)}`,
      `+ tax ${m(c.tax)}`,
      `− refunds ${m(c.refunds)}`,
    ];
    if (c.other !== 0) parts.push(`${c.other < 0 ? '−' : '+'} other ${m(Math.abs(c.other))}`);
    return `${parts.join(' ')} = net sales ${m(c.netSales)}`;
  });

  // Daily.
  let dailyView = $state<'chart' | 'table'>('chart');
  const dailyData = $derived<TrendDatum[]>(
    (r?.daily ?? []).map((d) => ({
      id: d.date,
      label: shortDay(d.date),
      longLabel: shortDay(d.date),
      value: d.netSales,
      display: { value: m(d.netSales) },
    })),
  );
  const showSources = $derived((r?.sources?.length ?? 0) >= 2);

  // an14: quick exports (server files; links only for what the role and
  // features allow).
  type Quick = {
    id: string;
    title: string;
    body: string;
    href: string;
    label: string;
    download: boolean;
    confirm?: boolean;
  };
  const quick = $derived.by<Quick[]>(() => {
    if (!access || !business) return [];
    const q = access.quick;
    const out: Quick[] = [];
    const from = period.from;
    const to = period.to;
    if (q.sales) {
      out.push({
        id: 'sales',
        title: 'Sales',
        body: `Every bill and credit note, ${rangeWords}. Net adds up to net sales.`,
        href: `${api}${salesExportPath(business.id, from, to)}`,
        label: 'Download CSV',
        download: true,
      });
    }
    if (access.gst || access.exportsPage) {
      out.push({
        id: 'gst',
        title: 'GST return',
        body: 'Invoices, credit notes, rate slabs, B2B and HSN in GSTR-1 order, on the Exports page.',
        href: `${base}/exports`,
        label: 'Open Exports',
        download: false,
      });
    }
    if (q.payments) {
      out.push({
        id: 'payments',
        title: 'Payments',
        body: `Money taken by method with refunds and net, ${rangeWords}.`,
        href: `${api}${paymentsExportPath(business.id, { from, to })}`,
        label: 'Download CSV',
        download: true,
      });
    }
    if (q.expenses) {
      out.push({
        id: 'expenses',
        title: 'Expenses',
        body: `Approved and paid spend by date, category and vendor, ${rangeWords}.`,
        href: `${api}${expensesExportPath(business.id, { from, to, status: 'approved,paid' })}`,
        label: 'Download CSV',
        download: true,
      });
    }
    if (q.inventory) {
      out.push({
        id: 'inventory',
        title: 'Inventory snapshot',
        body: 'Stock on hand and par levels right now. Not tied to the selected dates.',
        href: `${api}${inventoryExportPath(business.id)}`,
        label: 'Download CSV',
        download: true,
      });
    }
    if (q.team) {
      out.push({
        id: 'team',
        title: 'Team roster',
        body: 'Team members with their roles and status.',
        href: `${api}${teamExportPath(business.id)}`,
        label: 'Download CSV',
        download: true,
      });
    }
    if (q.customers) {
      out.push({
        id: 'customers',
        title: 'Customers',
        body: 'Names, contact details and consent. Contains personal data.',
        href: `${api}${customersExportPath(business.id, {})}`,
        label: 'Download CSV',
        download: true,
        confirm: true,
      });
    }
    return out;
  });
  let piiOpen = $state(false);
  const customersHref = $derived(quick.find((x) => x.id === 'customers')?.href ?? null);
  function downloadCustomers() {
    piiOpen = false;
    if (!customersHref) return;
    const a = document.createElement('a');
    a.href = customersHref;
    a.download = '';
    document.body.append(a);
    a.click();
    a.remove();
  }

  // an15: saved reports.
  let deleting = $state<SavedReport | null>(null);
  let deleteBusy = $state(false);
  let deleteError = $state<string | null>(null);
  async function confirmDelete() {
    if (!deleting) return;
    deleteBusy = true;
    deleteError = null;
    try {
      await deleteSavedReport(client, businessId, deleting.id);
      deleting = null;
      await queryClient.invalidateQueries({ queryKey: reportKeys.saved(businessId) });
    } catch (e) {
      deleteError = toPresentedError(e).message;
    } finally {
      deleteBusy = false;
    }
  }
  const createdOn = (iso: string) => shortDay(dateKey(iso, { timeZone: tz }));

  const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
    generating: { label: 'Generating', tone: 'info' },
    ready: { label: 'Ready', tone: 'success' },
    downloaded: { label: 'Downloaded', tone: 'neutral' },
    failed: { label: 'Failed', tone: 'destructive' },
  };
  const providerLabel = (id: string) => ACCOUNTING_PROVIDERS.find((x) => x.id === id)?.label ?? id;
  const downloadable = (e: AccountingExport) => e.status === 'ready' || e.status === 'downloaded';
</script>

<svelte:head><title>Reports · {business?.name ?? ''}</title></svelte:head>

{#snippet sectionHead(id: string, title: string, sub: string | null)}
  <div class="flex min-w-0 flex-col gap-0.5">
    <h2 {id} class="text-base font-semibold tracking-tight">{title}</h2>
    {#if sub}<p class="text-[0.8125rem] leading-5 text-muted-foreground">{sub}</p>{/if}
  </div>
{/snippet}

{#snippet rowsSkeleton(rows: number)}
  <div class="flex flex-col divide-y border-y">
    {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
      <div class="flex items-center justify-between gap-4 py-3">
        <Skeleton class="h-4 w-36" /><Skeleton class="h-4 w-24" />
      </div>
    {/each}
  </div>
{/snippet}

{#snippet quiet(text: string)}
  <p class="border-y py-8 text-center text-sm text-muted-foreground">{text}</p>
{/snippet}

{#snippet summary(d: ReportHubData)}
  <dl class="flex flex-col divide-y border-y" data-summary>
    {#each summaryRows as row (row.label)}
      <div class="flex items-baseline justify-between gap-6 py-2.5">
        <dt class="flex min-w-0 flex-col">
          <span class={row.strong ? 'font-semibold text-foreground' : 'text-foreground'}
            >{row.label}</span
          >
          {#if row.hint}<span class="text-xs text-muted-foreground">{row.hint}</span>{/if}
        </dt>
        <dd
          class="shrink-0 text-right tabular-nums {row.strong
            ? 'text-[1.0625rem] font-semibold text-foreground'
            : 'text-foreground'}"
        >
          {row.value}
        </dd>
      </div>
    {/each}
  </dl>
  {#if d.excluded.count > 0}
    <p class="text-xs text-muted-foreground">
      {plural(d.excluded.count, 'bill or credit note', 'bills and credit notes')} in {d.excluded.currencies.join(
        ', ',
      )}
      {d.excluded.count === 1 ? 'isn’t' : 'aren’t'} included: figures are in {cur} only.
    </p>
  {/if}
  {#if reconciliation}
    <p class="text-[0.8125rem] leading-6 text-muted-foreground" data-reconciliation>
      {reconciliation}
    </p>
  {/if}
{/snippet}

{#snippet books(a: NonNullable<typeof access>, biz: NonNullable<typeof business>)}
  <section aria-labelledby="books-title" class="flex flex-col gap-4" data-section="books">
    {@render sectionHead('books-title', 'For the books', null)}
    <ul class="flex flex-col divide-y border-y">
      {#if a.gst}
        <li class="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div class="flex min-w-0 flex-col">
            <span class="font-medium text-foreground">GST</span>
            <span class="text-[0.8125rem] text-muted-foreground"
              >Output tax, invoices and credit notes for a filing period.</span
            >
          </div>
          <Button href="{base}/gst" variant="outline"
            ><Icon name="tax" size={16} />Open GST</Button
          >
        </li>
      {/if}
      {#if a.exportsPage}
        <li class="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div class="flex min-w-0 flex-col">
            <span class="font-medium text-foreground">Exports</span>
            <span class="text-[0.8125rem] text-muted-foreground"
              >The GST return, payments, expenses and accounting-software files.</span
            >
          </div>
          <Button href="{base}/exports" variant="outline"
            ><Icon name="exports" size={16} />Open Exports</Button
          >
        </li>
      {/if}
      {#if a.quick.sales}
        <li class="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div class="flex min-w-0 flex-col">
            <span class="font-medium text-foreground">Sales register</span>
            <span class="text-[0.8125rem] text-muted-foreground"
              >Every bill and credit note, {rangeWords}.</span
            >
          </div>
          <Button
            href="{api}{salesExportPath(biz.id, period.from, period.to)}"
            download
            variant="outline"><Icon name="download" size={16} />Download CSV</Button
          >
        </li>
      {/if}
    </ul>
  </section>
{/snippet}

{#snippet quickExports()}
  {#if quick.length}
    <section aria-labelledby="quick-title" class="flex flex-col gap-4" data-section="quick">
      {@render sectionHead(
        'quick-title',
        'Quick exports',
        'CSV files for the selected dates. Each file holds up to 50,000 rows; choose a shorter range for more.',
      )}
      <ul class="flex flex-col divide-y border-y">
        {#each quick as x (x.id)}
          <li class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3.5">
            <div class="flex min-w-0 flex-1 flex-col">
              <span class="font-medium text-foreground">{x.title}</span>
              <span class="text-[0.8125rem] text-muted-foreground">{x.body}</span>
            </div>
            {#if x.confirm}
              <Button variant="outline" onclick={() => (piiOpen = true)}
                ><Icon name="download" size={16} />{x.label}</Button
              >
            {:else if x.download}
              <Button href={x.href} download variant="outline"
                ><Icon name="download" size={16} />{x.label}</Button
              >
            {:else}
              <Button href={x.href} variant="outline"
                ><Icon name="arrow-right" size={16} />{x.label}</Button
              >
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

{#if business && access && !access.allowed}
  <StateNotice
    icon="forbidden"
    title="Reports are for managers, owners and accountants"
    body="Your role in this business doesn’t include sales reports. Ask an owner if you need one."
  />
{:else if business && access}
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-12 pb-24 sm:pb-8" data-reports>
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          Reports
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {rangeText}{asOf ? ` · as of ${asOf}` : ''}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        {#if access.assistant}
          <!-- ANL-FR-50: names the range on screen so "this" reaches the assistant. -->
          <AskPrompt
            variant="popover"
            label="Ask about this"
            placeholder="Ask about these reports"
            about={`Reports, ${rangeText}`}
          />
        {/if}
        <PeriodStepper
          label={rangeText}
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
        {#if access.exportCsv}
          <Button
            href="{api}{reportExportPath(business.id, period.from, period.to)}"
            download
            variant="outline"
          >
            <Icon name="download" size={16} />Export
          </Button>
        {/if}
      </div>
    </header>

    {#if access.planLocked}
      <!-- plans v2: the figures are full analytics (Growth); GST and the
           exports that aren't plan-gated stay. -->
      <PlanLockedNotice
        feature="full-analytics"
        tenant={base}
        owner={access.owner}
        body="Sales summaries, daily figures, items, categories, payment methods, staff, saved reports and the report builder."
      />
      {#if full}{@render quickExports()}{:else}{@render books(access, business)}{/if}
    {:else}
    <!-- an13 / an16: the sales summary, in the GST order. -->
    <section
      aria-labelledby="summary-title"
      class="grid gap-6 md:grid-cols-[16rem_minmax(0,1fr)] md:gap-10"
      data-section="summary"
    >
      {@render sectionHead(
        'summary-title',
        'Sales summary',
        'Bills settled in this period, minus refunds made in it. Net sales matches the GST page for the same dates.',
      )}
      <div class="flex min-w-0 flex-col gap-3">
        <SectionView
          level={3}
          state={reportState}
          noun="the sales summary"
          onRetry={() => void report.refetch()}
        >
          {#snippet loading()}{@render rowsSkeleton(9)}{/snippet}
          {#snippet empty()}{/snippet}
          {#snippet data(d)}{@render summary(d)}{/snippet}
        </SectionView>
      </div>
    </section>

    {#if !full}
      <!-- an16: the accountant hub. GST and Exports, nothing else. -->
      {@render books(access, business)}
    {:else if reportState.status !== 'error'}
      <!-- Daily. (A failed report shows its error once, in the summary.) -->
      <section aria-labelledby="daily-title" class="flex flex-col gap-4" data-section="daily">
        <div class="flex flex-wrap items-end justify-between gap-3">
          {@render sectionHead('daily-title', 'Daily', 'Net sales per business day')}
          <SegmentedControl
            aria-label="Show daily sales as"
            value={dailyView}
            options={[
              { value: 'chart', label: 'Chart' },
              { value: 'table', label: 'Table' },
            ]}
            onValueChange={(v) => (dailyView = v === 'table' ? 'table' : 'chart')}
          />
        </div>
        <SectionView
          level={3}
          state={reportState}
          noun="daily sales"
          onRetry={() => void report.refetch()}
        >
          {#snippet loading()}<Skeleton class="h-56 w-full rounded-lg" />{/snippet}
          {#snippet empty()}{/snippet}
          {#snippet data(d)}
            {#if d.summary.bills === 0 && d.summary.creditNotes === 0}
              {@render quiet('No bills or refunds in this period.')}
            {:else if dailyView === 'chart'}
              <TrendChart
                label="Net sales by day, {rangeText}"
                categoryLabel="Day"
                valueLabel="Net sales"
                data={dailyData}
                formatTick={(v) => formatMoneyCompact(v, cur)}
              />
            {:else}
              <Table.Root caption="Daily sales, {rangeText}">
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>Day</Table.Head>
                    <Table.Head numeric>Bills</Table.Head>
                    <Table.Head numeric>Gross sales</Table.Head>
                    <Table.Head numeric>Refunds</Table.Head>
                    <Table.Head numeric>Net sales</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each d.daily ?? [] as day (day.date)}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5">{shortDay(day.date)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{n(day.bills)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{m(day.grossSales)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5 text-muted-foreground"
                        >{day.refunds > 0 ? neg(day.refunds) : '—'}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5 font-medium"
                        >{m(day.netSales)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                  <Table.Row class="border-t font-medium">
                    <Table.Cell class="h-11 py-1.5">Total</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{n(d.summary.bills)}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{m(d.summary.grossSales)}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5"
                      >{d.summary.refunds > 0 ? neg(d.summary.refunds) : '—'}</Table.Cell
                    >
                    <Table.Cell numeric class="h-11 py-1.5">{m(d.summary.netSales)}</Table.Cell>
                  </Table.Row>
                </Table.Body>
              </Table.Root>
            {/if}
          {/snippet}
        </SectionView>
      </section>

      <!-- Items and categories. -->
      <div class="grid gap-12 xl:grid-cols-2 xl:gap-10">
        <section aria-labelledby="items-title" class="flex flex-col gap-4" data-section="items">
          {@render sectionHead(
            'items-title',
            'Top items',
            'Before order discounts and refunds, excluding tax',
          )}
          <SectionView
            level={3}
            state={reportState}
            noun="items"
            onRetry={() => void report.refetch()}
          >
            {#snippet loading()}{@render rowsSkeleton(6)}{/snippet}
            {#snippet empty()}{/snippet}
            {#snippet data(d)}
              {#if !d.items?.length}
                {@render quiet('No items sold in this period.')}
              {:else}
                <Table.Root caption="Item sales, {rangeText}">
                  <Table.Header>
                    <tr class="border-b">
                      <Table.Head>Item</Table.Head>
                      <Table.Head numeric>Sold</Table.Head>
                      <Table.Head numeric>Sales</Table.Head>
                    </tr>
                  </Table.Header>
                  <Table.Body>
                    {#each d.items.slice(0, 15) as it (it.key)}
                      <Table.Row>
                        <Table.Cell class="h-12 max-w-0 py-1.5">
                          <span class="flex min-w-0 items-center gap-3">
                            <ItemThumb name={it.name} src={it.image ?? null} class="size-9" />
                            <span class="truncate">{it.name}</span>
                          </span>
                        </Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{qty(it.quantity)}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{m(it.value)}</Table.Cell>
                      </Table.Row>
                    {/each}
                    {#if d.itemsTotal}
                      <Table.Row class="border-t font-medium">
                        <Table.Cell class="h-11 py-1.5"
                          >All {plural(d.itemsTotal.count, 'item', 'items')}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5"
                          >{qty(d.itemsTotal.quantity)}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5">{m(d.itemsTotal.value)}</Table.Cell>
                      </Table.Row>
                    {/if}
                  </Table.Body>
                </Table.Root>
              {/if}
            {/snippet}
          </SectionView>
        </section>

        <section aria-labelledby="cats-title" class="flex flex-col gap-4" data-section="categories">
          {@render sectionHead('cats-title', 'Categories', 'The same item sales, by category')}
          <SectionView
            level={3}
            state={reportState}
            noun="categories"
            onRetry={() => void report.refetch()}
          >
            {#snippet loading()}{@render rowsSkeleton(6)}{/snippet}
            {#snippet empty()}{/snippet}
            {#snippet data(d)}
              {#if !d.categories?.length}
                {@render quiet('No category sales in this period.')}
              {:else}
                <Table.Root caption="Category sales, {rangeText}">
                  <Table.Header>
                    <tr class="border-b">
                      <Table.Head>Category</Table.Head>
                      <Table.Head numeric>Sold</Table.Head>
                      <Table.Head numeric>Sales</Table.Head>
                    </tr>
                  </Table.Header>
                  <Table.Body>
                    {#each d.categories as c (c.categoryId ?? c.name)}
                      <Table.Row>
                        <Table.Cell class="h-11 max-w-0 truncate py-1.5">{c.name}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{qty(c.quantity)}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{m(c.value)}</Table.Cell>
                      </Table.Row>
                    {/each}
                    {#if d.categoriesTotal}
                      <Table.Row class="border-t font-medium">
                        <Table.Cell class="h-11 py-1.5">Total</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5"
                          >{qty(d.categoriesTotal.quantity)}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5"
                          >{m(d.categoriesTotal.value)}</Table.Cell
                        >
                      </Table.Row>
                    {/if}
                  </Table.Body>
                </Table.Root>
              {/if}
            {/snippet}
          </SectionView>
        </section>
      </div>

      <!-- Payment methods (Finance's cash basis) and sources. -->
      <div class="grid gap-12">
        <section aria-labelledby="methods-title" class="flex flex-col gap-4" data-section="methods">
          {@render sectionHead(
            'methods-title',
            'Payment methods',
            'Money taken: payments in this period minus refunds made in it',
          )}
          <SectionView
            level={3}
            state={reportState}
            noun="payment methods"
            onRetry={() => void report.refetch()}
          >
            {#snippet loading()}{@render rowsSkeleton(8)}{/snippet}
            {#snippet empty()}{/snippet}
            {#snippet data(d)}
              {#if d.payments}
                <Table.Root caption="Money taken by method, {rangeText}">
                  <Table.Header>
                    <tr class="border-b">
                      <Table.Head>Method</Table.Head>
                      <Table.Head numeric>Payments</Table.Head>
                      <Table.Head numeric class="hidden sm:table-cell">Taken</Table.Head>
                      <Table.Head numeric class="hidden sm:table-cell">Refunds</Table.Head>
                      <Table.Head numeric>Net</Table.Head>
                    </tr>
                  </Table.Header>
                  <Table.Body>
                    {#each d.payments.methods as pm (pm.key)}
                      <Table.Row
                        class={pm.count === 0 && pm.refunds === 0 ? 'text-muted-foreground' : ''}
                      >
                        <Table.Cell class="h-11 py-1.5">{pm.label}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{n(pm.count)}</Table.Cell>
                        <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                          >{m(pm.gross)}</Table.Cell
                        >
                        <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                          >{pm.refunds > 0 ? neg(pm.refunds) : '—'}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5">{m(pm.net)}</Table.Cell>
                      </Table.Row>
                    {/each}
                    <Table.Row class="border-t font-medium">
                      <Table.Cell class="h-11 py-1.5">Money taken</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5"></Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{m(d.payments.grossAmount)}</Table.Cell
                      >
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{d.payments.refundedAmount > 0
                          ? neg(d.payments.refundedAmount)
                          : '—'}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">{m(d.payments.netAmount)}</Table.Cell>
                    </Table.Row>
                  </Table.Body>
                </Table.Root>
              {:else}
                {@render quiet('Payment figures aren’t available for your role.')}
              {/if}
            {/snippet}
          </SectionView>
        </section>

        {#if showSources}
          <section
            aria-labelledby="sources-title"
            class="flex flex-col gap-4"
            data-section="sources"
          >
            {@render sectionHead(
              'sources-title',
              'Sources',
              'Net sales by where the order came from; adds up to net sales',
            )}
            <Table.Root caption="Net sales by source, {rangeText}">
              <Table.Header>
                <tr class="border-b">
                  <Table.Head>Source</Table.Head>
                  <Table.Head numeric>Bills</Table.Head>
                  <Table.Head numeric>Net sales</Table.Head>
                </tr>
              </Table.Header>
              <Table.Body>
                {#each r?.sources ?? [] as src (src.key)}
                  <Table.Row>
                    <Table.Cell class="h-11 py-1.5">{src.label}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{n(src.bills)}</Table.Cell>
                    <Table.Cell numeric class="h-11 py-1.5">{m(src.netSales)}</Table.Cell>
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
          </section>
        {/if}
      </div>

      <!-- Staff. -->
      <section aria-labelledby="staff-title" class="flex flex-col gap-4" data-section="staff">
        {@render sectionHead(
          'staff-title',
          'Staff',
          'Bills by the staff member who took them; refunds follow the bill',
        )}
        <SectionView
          level={3}
          state={reportState}
          noun="staff sales"
          onRetry={() => void report.refetch()}
        >
          {#snippet loading()}{@render rowsSkeleton(4)}{/snippet}
          {#snippet empty()}{/snippet}
          {#snippet data(d)}
            {#if !d.staff?.length}
              {@render quiet('No bills in this period.')}
            {:else}
              <Table.Root caption="Sales by staff, {rangeText}">
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>Staff</Table.Head>
                    <Table.Head numeric>Bills</Table.Head>
                    <Table.Head numeric class="hidden sm:table-cell">Gross sales</Table.Head>
                    <Table.Head numeric>Net sales</Table.Head>
                    <Table.Head numeric class="hidden md:table-cell">Average bill</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each d.staff as st (st.staffId ?? 'none')}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5">{st.name}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{n(st.bills)}</Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                        >{m(st.grossSales)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">{m(st.netSales)}</Table.Cell>
                      <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                        >{st.averageBill === null ? '—' : m(st.averageBill)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            {/if}
          {/snippet}
        </SectionView>
      </section>

      <!-- an14: quick exports. -->
      {@render quickExports()}

      <!-- an15: saved reports and accounting exports. -->
      {#if access.saved}
        <section aria-labelledby="saved-title" class="flex flex-col gap-4" data-section="saved">
          <div class="flex flex-wrap items-end justify-between gap-3">
            {@render sectionHead(
              'saved-title',
              'Saved reports',
              'Yours and the ones colleagues shared. Only the person who saved one can delete it.',
            )}
            {#if access.builder}
              <Button href="{base}/dashboard/reports/builder" variant="outline">
                <Icon name="plus" size={16} />New report
              </Button>
            {/if}
          </div>
          <SectionView
            level={3}
            state={savedState}
            noun="saved reports"
            onRetry={() => void saved.refetch()}
          >
            {#snippet loading()}{@render rowsSkeleton(3)}{/snippet}
            {#snippet empty()}
              <EmptyState
                icon="reports"
                align="start"
                level={3}
                title="No saved reports yet"
                description="Build a report by day, staff, item or payment method and save it to run again."
              />
            {/snippet}
            {#snippet data(list)}
              <Table.Root caption="Saved reports">
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>Name</Table.Head>
                    <Table.Head class="hidden sm:table-cell">Created by</Table.Head>
                    <Table.Head class="hidden md:table-cell">Created</Table.Head>
                    <Table.Head><span class="sr-only">Actions</span></Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each list as rep (rep.id)}
                    <Table.Row>
                      <Table.Cell class="h-12 py-1.5">
                        <span class="flex flex-wrap items-center gap-2">
                          <span class="font-medium text-foreground">{rep.name}</span>
                          {#if rep.isShared}<Badge tone="neutral">Shared</Badge>{/if}
                        </span>
                      </Table.Cell>
                      <Table.Cell class="hidden h-12 py-1.5 text-muted-foreground sm:table-cell"
                        >{rep.mine ? 'You' : rep.creatorName}</Table.Cell
                      >
                      <Table.Cell class="hidden h-12 py-1.5 text-muted-foreground md:table-cell"
                        >{createdOn(rep.createdAt)}</Table.Cell
                      >
                      <Table.Cell class="h-12 py-1.5">
                        <span class="flex justify-end gap-1">
                          {#if access.builder}
                            <Button
                              href="{base}/dashboard/reports/builder?saved={rep.id}"
                              variant="ghost"
                              size="sm">Run</Button
                            >
                          {/if}
                          {#if rep.mine && access.deleteSaved}
                            <IconButton
                              label="Delete {rep.name}"
                              icon="trash"
                              variant="destructive-ghost"
                              size="sm"
                              onclick={() => {
                                deleteError = null;
                                deleting = rep;
                              }}
                            />
                          {/if}
                        </span>
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            {/snippet}
          </SectionView>
        </section>
      {/if}

      {#if access.accountingHistory}
        <section aria-labelledby="acc-title" class="flex flex-col gap-4" data-section="accounting">
          <div class="flex flex-wrap items-end justify-between gap-3">
            {@render sectionHead(
              'acc-title',
              'Accounting exports',
              'Files generated for your accounting software; they stay downloadable.',
            )}
            <Button href="{base}/exports" variant="ghost">
              All exports<Icon name="arrow-right" size={16} />
            </Button>
          </div>
          <SectionView
            level={3}
            state={historyState}
            noun="accounting exports"
            onRetry={() => void history.refetch()}
          >
            {#snippet loading()}{@render rowsSkeleton(3)}{/snippet}
            {#snippet empty()}
              <EmptyState
                icon="exports"
                align="start"
                level={3}
                title="No accounting files yet"
                description="Generate a Tally file on the Exports page and it appears here."
              />
            {/snippet}
            {#snippet data(h)}
              <ul class="flex flex-col divide-y border-y text-[0.875rem]">
                {#each h.exports as e (e.id)}
                  {@const st = STATUS[e.status] ?? STATUS.failed!}
                  <li class="flex flex-wrap items-center justify-between gap-4 py-3">
                    <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <span class="text-foreground">{providerLabel(e.provider)}</span>
                      <span class="text-muted-foreground">· {filingRange(e.from, e.to)}</span>
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </span>
                    {#if downloadable(e)}
                      <Button
                        href="{api}{accountingDownloadPath(business.id, e.id)}"
                        download
                        variant="ghost"
                        size="sm"><Icon name="download" size={16} />Download</Button
                      >
                    {/if}
                  </li>
                {/each}
              </ul>
            {/snippet}
          </SectionView>
        </section>
      {/if}
    {/if}
    {/if}
  </div>

  <ConfirmDialog
    open={!!deleting}
    title="Delete “{deleting?.name ?? ''}”?"
    description="The saved report goes for everyone it was shared with. Its figures aren’t affected."
    confirmLabel="Delete report"
    tone="destructive"
    busy={deleteBusy}
    onConfirm={confirmDelete}
    onCancel={() => (deleting = null)}
  >
    {#if deleteError}<Alert tone="destructive">{deleteError}</Alert>{/if}
  </ConfirmDialog>

  <ConfirmDialog
    open={piiOpen}
    title="Download customer details?"
    description="The file contains customers’ names, phone numbers and consent. Keep it private and delete it when you’re done."
    confirmLabel="Download"
    onConfirm={downloadCustomers}
    onCancel={() => (piiOpen = false)}
  />
{/if}

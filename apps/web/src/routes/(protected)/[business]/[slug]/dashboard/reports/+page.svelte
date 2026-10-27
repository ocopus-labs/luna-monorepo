<script lang="ts">
  import { downloadApiFileOrToast } from '$lib/files/save';
  import AskPrompt from '$lib/assistant/AskPrompt.svelte';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ANALYTICS_PRESETS,
    RETAIL_REPORTS,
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
  import { m } from '@ocopus/i18n/messages';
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
  import { reportDesc, reportTitle, usesPeriod } from '$lib/reports/retail/labels';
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
      ? m.dash_an_preset_range({ preset: presetName ?? '', range: rangeWords })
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
  const fm = (v: number) => formatMoney(v, cur);
  const neg = (v: number) => (v === 0 ? fm(0) : signedMoney(-v, cur));
  const n = (v: number) => v.toLocaleString('en-IN');
  const qty = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 });
  const r = $derived(report.data);
  const asOf = $derived(r ? formatTime(r.asOf, { timeZone: tz }) : null);

  // an13: the summary in the GST order.
  type SummaryRow = { id: string; label: string; value: string; hint?: string; strong?: boolean };
  const summaryRows = $derived.by<SummaryRow[]>(() => {
    const s = r?.summary;
    if (!s) return [];
    return [
      {
        id: 'gross',
        label: m.dash_an_gross_sales(),
        value: fm(s.grossSales),
        hint: m.dash_rep_gross_sales_hint(),
      },
      {
        id: 'refunds',
        label: m.dash_an_refunds(),
        value: neg(s.refunds),
        hint: s.creditNotes
          ? m.dash_count_credit_notes({ count: s.creditNotes, shown: n(s.creditNotes) })
          : undefined,
      },
      {
        id: 'net',
        label: m.dash_net_sales(),
        value: fm(s.netSales),
        hint: m.dash_rep_equals_gst(),
        strong: true,
      },
      { id: 'tax', label: m.dash_rep_of_which_tax(), value: fm(s.tax) },
      {
        id: 'taxable',
        label: m.dash_rep_taxable_value(),
        value: fm(s.taxableValue),
        hint: m.dash_rep_net_before_tax(),
      },
      {
        id: 'discounts',
        label: m.dash_rep_discounts(),
        value: fm(s.discounts),
        hint: m.dash_rep_on_bills(),
      },
      { id: 'service', label: m.dash_rep_service_charge(), value: fm(s.serviceCharge) },
      {
        id: 'bills',
        label: m.dash_an_bills(),
        value: n(s.bills),
        hint: m.dash_rep_refunded_counts(),
      },
      {
        id: 'avg',
        label: m.dash_avg_bill(),
        value: s.averageBill === null ? '—' : fm(s.averageBill),
        hint: m.dash_rep_avg_hint(),
      },
    ];
  });
  // QA-F3 DSH-5: the bridge as labelled parts that add up to net sales;
  // only tax added on top of the prices is a step (MRP tax is already in
  // item sales). A part that is 0 isn't listed; item sales and net always are.
  type BridgeRow = { id: string; sign: '' | '−' | '+' | '='; label: string; value: number };
  const reconciliation = $derived.by(() => {
    const c = r?.reconciliation;
    if (!c) return null;
    const parts: BridgeRow[] = [
      { id: 'lines', sign: '−', label: m.dash_rep_bridge_line_discounts(), value: c.lineDiscounts },
      { id: 'discounts', sign: '−', label: m.dash_rep_bridge_discounts(), value: c.discounts },
      { id: 'points', sign: '−', label: m.dash_rep_bridge_points(), value: c.pointsDiscount },
      { id: 'service', sign: '+', label: m.dash_rep_service_charge(), value: c.serviceCharge },
      { id: 'tax', sign: '+', label: m.dash_rep_bridge_tax_added(), value: c.taxAdded },
      { id: 'delivery', sign: '+', label: m.dash_rep_bridge_delivery(), value: c.deliveryFees },
      { id: 'refunds', sign: '−', label: m.dash_rep_bridge_refunds(), value: c.refunds },
      {
        id: 'other',
        sign: c.other < 0 ? '−' : '+',
        label: m.dash_rep_bridge_rounding(),
        value: Math.abs(c.other),
      },
    ];
    return {
      rows: [
        { id: 'items', sign: '', label: m.dash_rep_bridge_items(), value: c.itemSales },
        ...parts.filter((p) => p.value !== 0),
        { id: 'net', sign: '=', label: m.dash_net_sales(), value: c.netSales },
      ] satisfies BridgeRow[],
      included:
        c.taxIncluded > 0 ? m.dash_rep_bridge_tax_included({ included: fm(c.taxIncluded) }) : null,
    };
  });

  // Daily.
  let dailyView = $state<'chart' | 'table'>('chart');
  const dailyData = $derived<TrendDatum[]>(
    (r?.daily ?? []).map((d) => ({
      id: d.date,
      label: shortDay(d.date),
      longLabel: shortDay(d.date),
      value: d.netSales,
      display: { value: fm(d.netSales) },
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
        title: m.dash_rep_sales(),
        body: m.dash_rep_sales_body({ range: rangeWords }),
        href: `${api}${salesExportPath(business.id, from, to)}`,
        label: m.dash_rep_download_csv(),
        download: true,
      });
    }
    if (access.gst || access.exportsPage) {
      out.push({
        id: 'gst',
        title: m.dash_rep_gst_return(),
        body: m.dash_rep_gst_body(),
        href: `${base}/exports`,
        label: m.dash_rep_open_exports(),
        download: false,
      });
    }
    if (q.payments) {
      out.push({
        id: 'payments',
        title: m.dash_rep_payments(),
        body: m.dash_rep_payments_body({ range: rangeWords }),
        href: `${api}${paymentsExportPath(business.id, { from, to })}`,
        label: m.dash_rep_download_csv(),
        download: true,
      });
    }
    if (q.expenses) {
      out.push({
        id: 'expenses',
        title: m.dash_rep_expenses(),
        body: m.dash_rep_expenses_body({ range: rangeWords }),
        href: `${api}${expensesExportPath(business.id, { from, to, status: 'approved,paid' })}`,
        label: m.dash_rep_download_csv(),
        download: true,
      });
    }
    if (q.inventory) {
      out.push({
        id: 'inventory',
        title: m.dash_rep_inventory(),
        body: m.dash_rep_inventory_body(),
        href: `${api}${inventoryExportPath(business.id)}`,
        label: m.dash_rep_download_csv(),
        download: true,
      });
    }
    if (q.team) {
      out.push({
        id: 'team',
        title: m.dash_rep_team(),
        body: m.dash_rep_team_body(),
        href: `${api}${teamExportPath(business.id)}`,
        label: m.dash_rep_download_csv(),
        download: true,
      });
    }
    if (q.customers) {
      out.push({
        id: 'customers',
        title: m.dash_rep_customers(),
        body: m.dash_rep_customers_body(),
        href: `${api}${customersExportPath(business.id, {})}`,
        label: m.dash_rep_download_csv(),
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
    void downloadApiFileOrToast(customersHref);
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

  // Message functions, called at render time so the words follow the language.
  const STATUS: Record<string, { label: () => string; tone: BadgeTone }> = {
    generating: { label: m.finance_export_status_generating, tone: 'info' },
    ready: { label: m.finance_export_status_ready, tone: 'success' },
    downloaded: { label: m.finance_export_status_downloaded, tone: 'neutral' },
    failed: { label: m.finance_export_status_failed, tone: 'destructive' },
  };
  const providerLabel = (id: string) => ACCOUNTING_PROVIDERS.find((x) => x.id === id)?.label ?? id;
  const downloadable = (e: AccountingExport) => e.status === 'ready' || e.status === 'downloaded';
</script>

<svelte:head><title>{m.dash_rep_head_title({ business: business?.name ?? '' })}</title></svelte:head
>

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
    {#each summaryRows as row (row.id)}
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
      {m.dash_rep_excluded({
        count: d.excluded.count,
        shown: n(d.excluded.count),
        currencies: d.excluded.currencies.join(', '),
        currency: cur,
      })}
    </p>
  {/if}
  {#if reconciliation}
    <div class="flex flex-col gap-1.5" data-reconciliation>
      <p class="text-[0.8125rem] font-medium text-foreground">{m.dash_rep_bridge_title()}</p>
      <dl class="flex flex-col text-[0.8125rem] leading-6 text-muted-foreground">
        {#each reconciliation.rows as row (row.id)}
          <div
            class="flex items-baseline justify-between gap-6 {row.sign === '='
              ? 'border-t pt-1 font-medium text-foreground'
              : ''}"
            data-bridge-row={row.id}
          >
            <dt class="flex min-w-0 gap-2">
              <span class="w-3 shrink-0 text-center">{row.sign}</span>
              <span>{row.label}</span>
            </dt>
            <dd class="shrink-0 text-right tabular-nums">{fm(row.value)}</dd>
          </div>
        {/each}
      </dl>
      {#if reconciliation.included}
        <p class="text-xs text-muted-foreground">{reconciliation.included}</p>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet retailSection(a: NonNullable<typeof access>)}
  {#if a.retail}
    <!-- RX-46: Reports › Retail, one row per report. -->
    <section aria-labelledby="retail-title" class="flex flex-col gap-4" data-section="retail">
      {@render sectionHead('retail-title', m.dash_rr_section(), m.dash_rr_section_sub())}
      <ul class="flex flex-col divide-y border-y">
        {#each RETAIL_REPORTS as id (id)}
          <li
            class="flex flex-wrap items-center justify-between gap-4 py-3.5"
            data-row="retail-{id}"
          >
            <div class="flex min-w-0 flex-col">
              <span class="font-medium text-foreground">{reportTitle(id)}</span>
              <span class="text-[0.8125rem] text-muted-foreground">{reportDesc(id)}</span>
            </div>
            <Button
              href="{base}/dashboard/reports/retail/{id}{usesPeriod(id)
                ? `?from=${period.from}&to=${period.to}`
                : ''}"
              variant="outline"
              aria-label={m.dash_rr_open_report({ report: reportTitle(id) })}
              ><Icon name="reports" size={16} />{m.dash_rr_open()}</Button
            >
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/snippet}

{#snippet books(a: NonNullable<typeof access>, biz: NonNullable<typeof business>)}
  <section aria-labelledby="books-title" class="flex flex-col gap-4" data-section="books">
    {@render sectionHead('books-title', m.dash_rep_for_books(), null)}
    <ul class="flex flex-col divide-y border-y">
      {#if a.gst}
        <li class="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div class="flex min-w-0 flex-col">
            <span class="font-medium text-foreground">{m.dash_rep_gst()}</span>
            <span class="text-[0.8125rem] text-muted-foreground">{m.dash_rep_gst_desc()}</span>
          </div>
          <Button href="{base}/gst" variant="outline"
            ><Icon name="tax" size={16} />{m.dash_rep_open_gst()}</Button
          >
        </li>
      {/if}
      {#if a.salespeople}
        <li class="flex flex-wrap items-center justify-between gap-4 py-3.5" data-row="salespeople">
          <div class="flex min-w-0 flex-col">
            <span class="font-medium text-foreground">{m.dash_rep_salespeople()}</span>
            <span class="text-[0.8125rem] text-muted-foreground"
              >{m.dash_rep_salespeople_desc()}</span
            >
          </div>
          <Button
            href="{base}/dashboard/reports/salespeople?from={period.from}&to={period.to}"
            variant="outline"><Icon name="team" size={16} />{m.dash_rep_open_salespeople()}</Button
          >
        </li>
      {/if}
      {#if a.exportsPage}
        <li class="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div class="flex min-w-0 flex-col">
            <span class="font-medium text-foreground">{m.dash_rep_exports()}</span>
            <span class="text-[0.8125rem] text-muted-foreground">{m.dash_rep_exports_desc()}</span>
          </div>
          <Button href="{base}/exports" variant="outline"
            ><Icon name="exports" size={16} />{m.dash_rep_open_exports()}</Button
          >
        </li>
      {/if}
      {#if a.quick.sales}
        <li class="flex flex-wrap items-center justify-between gap-4 py-3.5">
          <div class="flex min-w-0 flex-col">
            <span class="font-medium text-foreground">{m.dash_rep_sales_register()}</span>
            <span class="text-[0.8125rem] text-muted-foreground"
              >{m.dash_rep_every_bill({ range: rangeWords })}</span
            >
          </div>
          <Button
            href="{api}{salesExportPath(biz.id, period.from, period.to)}"
            download
            variant="outline"><Icon name="download" size={16} />{m.dash_rep_download_csv()}</Button
          >
        </li>
      {/if}
    </ul>
  </section>
{/snippet}

{#snippet quickExports()}
  {#if quick.length}
    <section aria-labelledby="quick-title" class="flex flex-col gap-4" data-section="quick">
      {@render sectionHead('quick-title', m.dash_rep_quick_exports(), m.dash_rep_quick_sub())}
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
    title={m.dash_rep_forbidden_title()}
    body={m.dash_rep_forbidden_body()}
  />
{:else if business && access}
  <div class="mx-auto flex w-full max-w-6xl flex-col gap-12 pb-24 sm:pb-8" data-reports>
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.dash_rep_title()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {asOf ? m.dash_rep_range_as_of({ range: rangeText, time: asOf }) : rangeText}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        {#if access.assistant}
          <!-- ANL-FR-50: names the range on screen so "this" reaches the assistant. -->
          <AskPrompt
            variant="popover"
            label={m.dash_rep_ask_label()}
            placeholder={m.dash_rep_ask_placeholder()}
            about={m.dash_rep_ask_about({ range: rangeText })}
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
            <Icon name="download" size={16} />{m.dash_an_export()}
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
        body={m.dash_rep_locked_body()}
      />
      {#if full}{@render quickExports()}{:else}{@render books(access, business)}{/if}
    {:else}
      <!-- an13 / an16: the sales summary, in the GST order. -->
      <section
        aria-labelledby="summary-title"
        class="grid gap-6 md:grid-cols-[16rem_minmax(0,1fr)] md:gap-10"
        data-section="summary"
      >
        {@render sectionHead('summary-title', m.dash_rep_summary(), m.dash_rep_summary_sub())}
        <div class="flex min-w-0 flex-col gap-3">
          <SectionView
            level={3}
            state={reportState}
            noun={m.dash_noun_sales_summary()}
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
        {@render retailSection(access)}
      {:else if reportState.status !== 'error'}
        <!-- Daily. (A failed report shows its error once, in the summary.) -->
        <section aria-labelledby="daily-title" class="flex flex-col gap-4" data-section="daily">
          <div class="flex flex-wrap items-end justify-between gap-3">
            {@render sectionHead('daily-title', m.dash_rep_daily(), m.dash_rep_daily_sub())}
            <SegmentedControl
              aria-label={m.dash_rep_daily_as()}
              value={dailyView}
              options={[
                { value: 'chart', label: m.dash_an_chart() },
                { value: 'table', label: m.dash_an_table() },
              ]}
              onValueChange={(v) => (dailyView = v === 'table' ? 'table' : 'chart')}
            />
          </div>
          <SectionView
            level={3}
            state={reportState}
            noun={m.dash_noun_daily_sales()}
            onRetry={() => void report.refetch()}
          >
            {#snippet loading()}<Skeleton class="h-56 w-full rounded-lg" />{/snippet}
            {#snippet empty()}{/snippet}
            {#snippet data(d)}
              {#if d.summary.bills === 0 && d.summary.creditNotes === 0}
                {@render quiet(m.dash_rep_no_bills_refunds())}
              {:else if dailyView === 'chart'}
                <TrendChart
                  label={m.dash_rep_daily_chart({ range: rangeText })}
                  categoryLabel={m.dash_an_day()}
                  valueLabel={m.dash_net_sales()}
                  data={dailyData}
                  formatTick={(v) => formatMoneyCompact(v, cur)}
                />
              {:else}
                <Table.Root caption={m.dash_rep_daily_caption({ range: rangeText })}>
                  <Table.Header>
                    <tr class="border-b">
                      <Table.Head>{m.dash_an_day()}</Table.Head>
                      <Table.Head numeric>{m.dash_an_bills()}</Table.Head>
                      <Table.Head numeric>{m.dash_an_gross_sales()}</Table.Head>
                      <Table.Head numeric>{m.dash_an_refunds()}</Table.Head>
                      <Table.Head numeric>{m.dash_net_sales()}</Table.Head>
                    </tr>
                  </Table.Header>
                  <Table.Body>
                    {#each d.daily ?? [] as day (day.date)}
                      <Table.Row>
                        <Table.Cell class="h-11 py-1.5">{shortDay(day.date)}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{n(day.bills)}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{fm(day.grossSales)}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5 text-muted-foreground"
                          >{day.refunds > 0 ? neg(day.refunds) : '—'}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5 font-medium"
                          >{fm(day.netSales)}</Table.Cell
                        >
                      </Table.Row>
                    {/each}
                    <Table.Row class="border-t font-medium">
                      <Table.Cell class="h-11 py-1.5">{m.dash_an_total()}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{n(d.summary.bills)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{fm(d.summary.grossSales)}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5"
                        >{d.summary.refunds > 0 ? neg(d.summary.refunds) : '—'}</Table.Cell
                      >
                      <Table.Cell numeric class="h-11 py-1.5">{fm(d.summary.netSales)}</Table.Cell>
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
            {@render sectionHead('items-title', m.dash_top_items(), m.dash_rep_items_sub())}
            <SectionView
              level={3}
              state={reportState}
              noun={m.dash_noun_items()}
              onRetry={() => void report.refetch()}
            >
              {#snippet loading()}{@render rowsSkeleton(6)}{/snippet}
              {#snippet empty()}{/snippet}
              {#snippet data(d)}
                {#if !d.items?.length}
                  {@render quiet(m.dash_rep_no_items())}
                {:else}
                  <Table.Root caption={m.dash_rep_item_sales_caption({ range: rangeText })}>
                    <Table.Header>
                      <tr class="border-b">
                        <Table.Head>{m.dash_rep_item()}</Table.Head>
                        <Table.Head numeric>{m.dash_rep_sold()}</Table.Head>
                        <Table.Head numeric>{m.dash_rep_sales()}</Table.Head>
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
                          <Table.Cell numeric class="h-11 py-1.5">{fm(it.value)}</Table.Cell>
                        </Table.Row>
                      {/each}
                      {#if d.itemsTotal}
                        <Table.Row class="border-t font-medium">
                          <Table.Cell class="h-11 py-1.5"
                            >{m.dash_rep_all_items({
                              count: d.itemsTotal.count,
                              shown: n(d.itemsTotal.count),
                            })}</Table.Cell
                          >
                          <Table.Cell numeric class="h-11 py-1.5"
                            >{qty(d.itemsTotal.quantity)}</Table.Cell
                          >
                          <Table.Cell numeric class="h-11 py-1.5"
                            >{fm(d.itemsTotal.value)}</Table.Cell
                          >
                        </Table.Row>
                      {/if}
                    </Table.Body>
                  </Table.Root>
                {/if}
              {/snippet}
            </SectionView>
          </section>

          <section
            aria-labelledby="cats-title"
            class="flex flex-col gap-4"
            data-section="categories"
          >
            {@render sectionHead('cats-title', m.dash_categories(), m.dash_rep_cats_sub())}
            <SectionView
              level={3}
              state={reportState}
              noun={m.dash_noun_categories()}
              onRetry={() => void report.refetch()}
            >
              {#snippet loading()}{@render rowsSkeleton(6)}{/snippet}
              {#snippet empty()}{/snippet}
              {#snippet data(d)}
                {#if !d.categories?.length}
                  {@render quiet(m.dash_rep_no_cats())}
                {:else}
                  <Table.Root caption={m.dash_rep_cat_sales_caption({ range: rangeText })}>
                    <Table.Header>
                      <tr class="border-b">
                        <Table.Head>{m.dash_rep_category()}</Table.Head>
                        <Table.Head numeric>{m.dash_rep_sold()}</Table.Head>
                        <Table.Head numeric>{m.dash_rep_sales()}</Table.Head>
                      </tr>
                    </Table.Header>
                    <Table.Body>
                      {#each d.categories as c (c.categoryId ?? c.name)}
                        <Table.Row>
                          <Table.Cell class="h-11 max-w-0 truncate py-1.5">{c.name}</Table.Cell>
                          <Table.Cell numeric class="h-11 py-1.5">{qty(c.quantity)}</Table.Cell>
                          <Table.Cell numeric class="h-11 py-1.5">{fm(c.value)}</Table.Cell>
                        </Table.Row>
                      {/each}
                      {#if d.categoriesTotal}
                        <Table.Row class="border-t font-medium">
                          <Table.Cell class="h-11 py-1.5">{m.dash_an_total()}</Table.Cell>
                          <Table.Cell numeric class="h-11 py-1.5"
                            >{qty(d.categoriesTotal.quantity)}</Table.Cell
                          >
                          <Table.Cell numeric class="h-11 py-1.5"
                            >{fm(d.categoriesTotal.value)}</Table.Cell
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
          <section
            aria-labelledby="methods-title"
            class="flex flex-col gap-4"
            data-section="methods"
          >
            {@render sectionHead('methods-title', m.dash_rep_methods(), m.dash_rep_methods_sub())}
            <SectionView
              level={3}
              state={reportState}
              noun={m.dash_noun_payment_methods()}
              onRetry={() => void report.refetch()}
            >
              {#snippet loading()}{@render rowsSkeleton(8)}{/snippet}
              {#snippet empty()}{/snippet}
              {#snippet data(d)}
                {#if d.payments}
                  <Table.Root caption={m.dash_an_money_by_method_label({ range: rangeText })}>
                    <Table.Header>
                      <tr class="border-b">
                        <Table.Head>{m.dash_rep_method()}</Table.Head>
                        <Table.Head numeric>{m.dash_rep_payments()}</Table.Head>
                        <Table.Head numeric class="hidden sm:table-cell"
                          >{m.dash_rep_taken()}</Table.Head
                        >
                        <Table.Head numeric class="hidden sm:table-cell"
                          >{m.dash_an_refunds()}</Table.Head
                        >
                        <Table.Head numeric>{m.dash_rep_net()}</Table.Head>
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
                            >{fm(pm.gross)}</Table.Cell
                          >
                          <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                            >{pm.refunds > 0 ? neg(pm.refunds) : '—'}</Table.Cell
                          >
                          <Table.Cell numeric class="h-11 py-1.5">{fm(pm.net)}</Table.Cell>
                        </Table.Row>
                      {/each}
                      <Table.Row class="border-t font-medium">
                        <Table.Cell class="h-11 py-1.5">{m.dash_money_taken()}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5"></Table.Cell>
                        <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                          >{fm(d.payments.grossAmount)}</Table.Cell
                        >
                        <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                          >{d.payments.refundedAmount > 0
                            ? neg(d.payments.refundedAmount)
                            : '—'}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5"
                          >{fm(d.payments.netAmount)}</Table.Cell
                        >
                      </Table.Row>
                    </Table.Body>
                  </Table.Root>
                {:else}
                  {@render quiet(m.dash_rep_payments_hidden())}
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
              {@render sectionHead('sources-title', m.dash_rep_sources(), m.dash_rep_sources_sub())}
              <Table.Root caption={m.dash_rep_sources_caption({ range: rangeText })}>
                <Table.Header>
                  <tr class="border-b">
                    <Table.Head>{m.dash_rep_source()}</Table.Head>
                    <Table.Head numeric>{m.dash_an_bills()}</Table.Head>
                    <Table.Head numeric>{m.dash_net_sales()}</Table.Head>
                  </tr>
                </Table.Header>
                <Table.Body>
                  {#each r?.sources ?? [] as src (src.key)}
                    <Table.Row>
                      <Table.Cell class="h-11 py-1.5">{src.label}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{n(src.bills)}</Table.Cell>
                      <Table.Cell numeric class="h-11 py-1.5">{fm(src.netSales)}</Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            </section>
          {/if}
        </div>

        <!-- Staff. -->
        <section aria-labelledby="staff-title" class="flex flex-col gap-4" data-section="staff">
          <div class="flex flex-wrap items-end justify-between gap-3">
            {@render sectionHead('staff-title', m.dash_an_staff(), m.dash_rep_staff_sub())}
            <!-- QA-F3 DSH-4: RX-33 salespeople + commission, reachable from the full hub. -->
            {#if access.salespeople}
              <Button
                href="{base}/dashboard/reports/salespeople?from={period.from}&to={period.to}"
                variant="outline"
                data-row="salespeople"
                ><Icon name="team" size={16} />{m.dash_rep_salespeople()}</Button
              >
            {/if}
          </div>
          <SectionView
            level={3}
            state={reportState}
            noun={m.dash_noun_staff_sales()}
            onRetry={() => void report.refetch()}
          >
            {#snippet loading()}{@render rowsSkeleton(4)}{/snippet}
            {#snippet empty()}{/snippet}
            {#snippet data(d)}
              {#if !d.staff?.length}
                {@render quiet(m.dash_an_no_bills())}
              {:else}
                <Table.Root caption={m.dash_an_by_staff_caption({ range: rangeText })}>
                  <Table.Header>
                    <tr class="border-b">
                      <Table.Head>{m.dash_an_staff()}</Table.Head>
                      <Table.Head numeric>{m.dash_an_bills()}</Table.Head>
                      <Table.Head numeric class="hidden sm:table-cell"
                        >{m.dash_an_gross_sales()}</Table.Head
                      >
                      <Table.Head numeric>{m.dash_net_sales()}</Table.Head>
                      <Table.Head numeric class="hidden md:table-cell"
                        >{m.dash_avg_bill()}</Table.Head
                      >
                    </tr>
                  </Table.Header>
                  <Table.Body>
                    {#each d.staff as st (st.staffId ?? 'none')}
                      <Table.Row>
                        <Table.Cell class="h-11 py-1.5">{st.name}</Table.Cell>
                        <Table.Cell numeric class="h-11 py-1.5">{n(st.bills)}</Table.Cell>
                        <Table.Cell numeric class="hidden h-11 py-1.5 sm:table-cell"
                          >{fm(st.grossSales)}</Table.Cell
                        >
                        <Table.Cell numeric class="h-11 py-1.5">{fm(st.netSales)}</Table.Cell>
                        <Table.Cell numeric class="hidden h-11 py-1.5 md:table-cell"
                          >{st.averageBill === null ? '—' : fm(st.averageBill)}</Table.Cell
                        >
                      </Table.Row>
                    {/each}
                  </Table.Body>
                </Table.Root>
              {/if}
            {/snippet}
          </SectionView>
        </section>

        {@render retailSection(access)}

        <!-- an14: quick exports. -->
        {@render quickExports()}

        <!-- an15: saved reports and accounting exports. -->
        {#if access.saved}
          <section aria-labelledby="saved-title" class="flex flex-col gap-4" data-section="saved">
            <div class="flex flex-wrap items-end justify-between gap-3">
              {@render sectionHead('saved-title', m.dash_rep_saved(), m.dash_rep_saved_sub())}
              {#if access.builder}
                <Button href="{base}/dashboard/reports/builder" variant="outline">
                  <Icon name="plus" size={16} />{m.dash_rep_new_report()}
                </Button>
              {/if}
            </div>
            <SectionView
              level={3}
              state={savedState}
              noun={m.dash_noun_saved_reports()}
              onRetry={() => void saved.refetch()}
            >
              {#snippet loading()}{@render rowsSkeleton(3)}{/snippet}
              {#snippet empty()}
                <EmptyState
                  icon="reports"
                  align="start"
                  level={3}
                  title={m.dash_rep_no_saved()}
                  description={m.dash_rep_no_saved_body()}
                />
              {/snippet}
              {#snippet data(list)}
                <Table.Root caption={m.dash_rep_saved()}>
                  <Table.Header>
                    <tr class="border-b">
                      <Table.Head>{m.common_name()}</Table.Head>
                      <Table.Head class="hidden sm:table-cell">{m.dash_rep_created_by()}</Table.Head
                      >
                      <Table.Head class="hidden md:table-cell">{m.dash_rep_created()}</Table.Head>
                      <Table.Head
                        ><span class="sr-only">{m.ui_datatable_actions()}</span></Table.Head
                      >
                    </tr>
                  </Table.Header>
                  <Table.Body>
                    {#each list as rep (rep.id)}
                      <Table.Row>
                        <Table.Cell class="h-12 py-1.5">
                          <span class="flex flex-wrap items-center gap-2">
                            <span class="font-medium text-foreground">{rep.name}</span>
                            {#if rep.isShared}<Badge tone="neutral">{m.dash_rep_shared()}</Badge
                              >{/if}
                          </span>
                        </Table.Cell>
                        <Table.Cell class="hidden h-12 py-1.5 text-muted-foreground sm:table-cell"
                          >{rep.mine ? m.dash_rep_you() : rep.creatorName}</Table.Cell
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
                                size="sm">{m.dash_rep_run()}</Button
                              >
                            {/if}
                            {#if rep.mine && access.deleteSaved}
                              <IconButton
                                label={m.dash_rep_delete_named({ name: rep.name })}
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
          <section
            aria-labelledby="acc-title"
            class="flex flex-col gap-4"
            data-section="accounting"
          >
            <div class="flex flex-wrap items-end justify-between gap-3">
              {@render sectionHead(
                'acc-title',
                m.dash_rep_accounting(),
                m.dash_rep_accounting_sub(),
              )}
              <Button href="{base}/exports" variant="ghost">
                {m.dash_rep_all_exports()}<Icon name="arrow-right" size={16} />
              </Button>
            </div>
            <SectionView
              level={3}
              state={historyState}
              noun={m.dash_noun_accounting_exports()}
              onRetry={() => void history.refetch()}
            >
              {#snippet loading()}{@render rowsSkeleton(3)}{/snippet}
              {#snippet empty()}
                <EmptyState
                  icon="exports"
                  align="start"
                  level={3}
                  title={m.dash_rep_no_accounting()}
                  description={m.dash_rep_no_accounting_body()}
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
                        <Badge tone={st.tone}>{st.label()}</Badge>
                      </span>
                      {#if downloadable(e)}
                        <Button
                          href="{api}{accountingDownloadPath(business.id, e.id)}"
                          download
                          variant="ghost"
                          size="sm"
                          ><Icon name="download" size={16} />{m.dash_rep_download()}</Button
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
    title={m.dash_rep_delete_title({ name: deleting?.name ?? '' })}
    description={m.dash_rep_delete_body()}
    confirmLabel={m.dash_rep_delete_confirm()}
    tone="destructive"
    busy={deleteBusy}
    onConfirm={confirmDelete}
    onCancel={() => (deleting = null)}
  >
    {#if deleteError}<Alert tone="destructive">{deleteError}</Alert>{/if}
  </ConfirmDialog>

  <ConfirmDialog
    open={piiOpen}
    title={m.dash_rep_pii_title()}
    description={m.dash_rep_pii_body()}
    confirmLabel={m.dash_rep_download()}
    onConfirm={downloadCustomers}
    onCancel={() => (piiOpen = false)}
  />
{/if}

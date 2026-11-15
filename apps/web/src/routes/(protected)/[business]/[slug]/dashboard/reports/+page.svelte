<script lang="ts">
  import { downloadApiFileOrToast } from '$lib/files/save';
  import AskPrompt from '$lib/assistant/AskPrompt.svelte';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    ANALYTICS_PRESETS,
    REPORTS_DEFAULT_PRESET,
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
    DataTable,
    FactList,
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
    actionsColumn,
    countColumn,
    createDataTable,
    foldRows,
    moneyColumn,
    namesText,
    textColumn,
    type BadgeTone,
    type ColumnDef,
    type Fact,
  } from '@ocopus/ui';
  import {
    CalendarHeatmap,
    TrendChart,
    WaterfallChart,
    type TrendDatum,
    type WaterfallStep,
  } from '@ocopus/ui/charts';
  import { publicEnv } from '$lib/env';
  import { rangeLabel as filingRange } from '$lib/finance/gst/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { reportDesc, reportTitle, usesPeriod } from '$lib/reports/retail/labels';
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
  // CQ-21 (R-19): Reports open on today in the business zone.
  const period = $derived(analyticsPeriodFromParams(params, today, REPORTS_DEFAULT_PRESET));
  const presetName = $derived(ANALYTICS_PRESETS.find((p) => p.id === period.preset)?.label ?? null);
  const rangeWords = $derived(today ? periodLabel(period, today) : '');
  const rangeText = $derived(
    period.preset === 'last_7_days' || period.preset === 'last_30_days'
      ? m.dash_an_preset_range({ preset: presetName ?? '', range: rangeWords })
      : rangeWords,
  );
  function setPeriod(from: string, to: string) {
    const url = new URL(page.url);
    const def = analyticsPresetPeriod(REPORTS_DEFAULT_PRESET, today);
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

  // an13: the summary in the GST order, as facts (label, figure, what it means).
  const summaryFacts = $derived.by<Fact[]>(() => {
    const s = r?.summary;
    if (!s) return [];
    return [
      {
        id: 'gross',
        label: m.dash_an_gross_sales(),
        value: fm(s.grossSales),
        sub: m.dash_rep_gross_sales_hint(),
      },
      {
        id: 'refunds',
        label: m.dash_an_refunds(),
        value: neg(s.refunds),
        sub: s.creditNotes
          ? m.dash_count_credit_notes({ count: s.creditNotes, shown: n(s.creditNotes) })
          : undefined,
      },
      {
        id: 'taxable',
        label: m.dash_rep_taxable_value(),
        value: fm(s.taxableValue),
        sub: m.dash_rep_net_before_tax(),
      },
      { id: 'tax', label: m.dash_rep_of_which_tax(), value: fm(s.tax) },
      {
        id: 'discounts',
        label: m.dash_rep_discounts(),
        value: fm(s.discounts),
        sub: m.dash_rep_on_bills(),
      },
      ...(s.serviceCharge !== 0
        ? [{ id: 'service', label: m.dash_rep_service_charge(), value: fm(s.serviceCharge) }]
        : []),
    ];
  });
  // QA-F3 DSH-5: the bridge as labelled parts that add up to net sales;
  // only tax added on top of the prices is a step (MRP tax is already in
  // item sales). A part that is 0 isn't drawn; item sales and net always are.
  const bridge = $derived.by(() => {
    const c = r?.reconciliation;
    if (!c) return null;
    const parts: { id: string; label: string; value: number }[] = [
      { id: 'lines', label: m.dash_rep_bridge_line_discounts(), value: -c.lineDiscounts },
      { id: 'discounts', label: m.dash_rep_bridge_discounts(), value: -c.discounts },
      { id: 'points', label: m.dash_rep_bridge_points(), value: -c.pointsDiscount },
      { id: 'service', label: m.dash_rep_service_charge(), value: c.serviceCharge },
      { id: 'tax', label: m.dash_rep_bridge_tax_added(), value: c.taxAdded },
      { id: 'delivery', label: m.dash_rep_bridge_delivery(), value: c.deliveryFees },
      { id: 'refunds', label: m.dash_rep_bridge_refunds(), value: -c.refunds },
      { id: 'other', label: m.dash_rep_bridge_rounding(), value: c.other },
    ].filter((p) => p.value !== 0);
    const steps: WaterfallStep[] = [
      {
        id: 'items',
        label: m.dash_rep_bridge_items(),
        value: c.itemSales,
        total: true,
        display: fm(c.itemSales),
      },
      ...parts.map((p) => ({
        id: p.id,
        label: p.label,
        value: p.value,
        display: signedMoney(p.value, cur),
      })),
      {
        id: 'net',
        label: m.dash_net_sales(),
        value: c.netSales,
        total: true,
        display: fm(c.netSales),
      },
    ];
    return {
      // A waterfall of only totals throws (VIZ known bug): with no step in
      // between, the bridge is one sentence instead.
      steps: parts.length > 0 ? steps : null,
      included:
        c.taxIncluded > 0 ? m.dash_rep_bridge_tax_included({ included: fm(c.taxIncluded) }) : null,
    };
  });

  // Daily.
  let dailyView = $state<'chart' | 'calendar' | 'table'>('chart');
  const dailyData = $derived<TrendDatum[]>(
    (r?.daily ?? []).map((d) => ({
      id: d.date,
      label: shortDay(d.date),
      longLabel: shortDay(d.date),
      value: d.netSales,
      display: { value: fm(d.netSales) },
    })),
  );
  const canCalendar = $derived((r?.daily?.length ?? 0) >= 7);
  const shownDaily = $derived(dailyView === 'calendar' && !canCalendar ? 'chart' : dailyView);
  type Day = NonNullable<ReportHubData['daily']>[number];
  type ItemRow = NonNullable<ReportHubData['items']>[number];
  type CategoryRow = NonNullable<ReportHubData['categories']>[number];
  type SourceRow = NonNullable<ReportHubData['sources']>[number];
  type MethodRow = NonNullable<ReportHubData['payments']>['methods'][number];
  type StaffRow = NonNullable<ReportHubData['staff']>[number];
  function money<T>(
    id: string,
    header: string,
    amount: (x: T) => number | null,
    def?: Partial<ColumnDef<T>>,
  ): ColumnDef<T> {
    return moneyColumn<T>({ id, header, amount, currency: () => cur, def });
  }
  const dailyModel = createDataTable<Day>({
    get data() {
      return r?.daily ?? [];
    },
    getRowId: (d) => d.date,
    features: { sorting: true },
    columns: [
      textColumn<Day>({
        id: 'day',
        header: m.dash_an_day(),
        value: (d) => shortDay(d.date),
        primary: true,
        def: { sortingFn: (a, b) => a.original.date.localeCompare(b.original.date) },
      }),
      countColumn<Day>({ id: 'bills', header: m.dash_an_bills(), count: (d) => d.bills }),
      money<Day>('gross', m.dash_an_gross_sales(), (d) => d.grossSales),
      money<Day>('refunds', m.dash_an_refunds(), (d) => d.refunds),
      money<Day>('net', m.dash_net_sales(), (d) => d.netSales),
    ],
  });
  const itemsModel = createDataTable<ItemRow>({
    get data() {
      return (r?.items ?? []).slice(0, 15);
    },
    getRowId: (x) => x.key,
    features: { sorting: true },
    columns: [
      textColumn<ItemRow>({
        id: 'name',
        header: m.dash_rep_item(),
        value: (x) => x.name,
        primary: true,
        def: { size: 280 },
      }),
      countColumn<ItemRow>({ id: 'sold', header: m.dash_rep_sold(), count: (x) => x.quantity }),
      money<ItemRow>('sales', m.dash_rep_sales(), (x) => x.value),
    ],
  });
  const categoriesModel = createDataTable<CategoryRow>({
    get data() {
      return r?.categories ?? [];
    },
    getRowId: (x) => x.categoryId ?? `name-${x.name}`,
    features: { sorting: true },
    columns: [
      textColumn<CategoryRow>({
        id: 'name',
        header: m.dash_rep_category(),
        value: (x) => x.name,
        primary: true,
        def: { size: 240 },
      }),
      countColumn<CategoryRow>({ id: 'sold', header: m.dash_rep_sold(), count: (x) => x.quantity }),
      money<CategoryRow>('sales', m.dash_rep_sales(), (x) => x.value),
    ],
  });
  const methodSplit = $derived(
    foldRows(r?.payments?.methods ?? [], (pm) => pm.count === 0 && pm.refunds === 0),
  );
  const methodsModel = createDataTable<MethodRow>({
    get data() {
      return methodSplit.rows;
    },
    getRowId: (x) => x.key,
    features: { sorting: true },
    initialState: { sorting: [{ id: 'net', desc: true }] },
    columns: [
      textColumn<MethodRow>({
        id: 'method',
        header: m.dash_rep_method(),
        value: (x) => x.label,
        primary: true,
      }),
      countColumn<MethodRow>({ id: 'count', header: m.dash_rep_payments(), count: (x) => x.count }),
      money<MethodRow>('taken', m.dash_rep_taken(), (x) => x.gross),
      money<MethodRow>('refunds', m.dash_an_refunds(), (x) => x.refunds),
      money<MethodRow>('net', m.dash_rep_net(), (x) => x.net),
    ],
  });
  const showSources = $derived((r?.sources?.length ?? 0) >= 2);
  const sourcesModel = createDataTable<SourceRow>({
    get data() {
      return r?.sources ?? [];
    },
    getRowId: (x) => x.key,
    features: { sorting: true },
    initialState: { sorting: [{ id: 'net', desc: true }] },
    columns: [
      textColumn<SourceRow>({
        id: 'source',
        header: m.dash_rep_source(),
        value: (x) => x.label,
        primary: true,
      }),
      countColumn<SourceRow>({ id: 'bills', header: m.dash_an_bills(), count: (x) => x.bills }),
      money<SourceRow>('net', m.dash_net_sales(), (x) => x.netSales),
    ],
  });
  const staffModel = createDataTable<StaffRow>({
    get data() {
      return r?.staff ?? [];
    },
    getRowId: (x) => x.staffId ?? 'none',
    features: { sorting: true },
    initialState: { sorting: [{ id: 'net', desc: true }] },
    columns: [
      textColumn<StaffRow>({
        id: 'name',
        header: m.dash_an_staff(),
        value: (x) => x.name,
        primary: true,
        def: { size: 240 },
      }),
      countColumn<StaffRow>({ id: 'bills', header: m.dash_an_bills(), count: (x) => x.bills }),
      money<StaffRow>('gross', m.dash_an_gross_sales(), (x) => x.grossSales, {
        meta: { hideOnMobile: true },
      }),
      money<StaffRow>('net', m.dash_net_sales(), (x) => x.netSales),
      money<StaffRow>('avg', m.dash_rep_avg_before_refunds(), (x) => x.averageBill),
    ],
  });
  const savedModel = createDataTable<SavedReport>({
    get data() {
      return saved.data ?? [];
    },
    getRowId: (x) => x.id,
    features: { sorting: true },
    columns: [
      textColumn<SavedReport>({
        id: 'name',
        header: m.common_name(),
        value: (x) => x.name,
        tag: (x) => (x.isShared ? m.dash_rep_shared() : null),
        sub: (x) =>
          `${x.mine ? m.dash_rep_you() : x.creatorName} · ${createdOn(x.createdAt)}`,
        primary: true,
      }),
      actionsColumn<SavedReport>({
        label: (x) => x.name,
        actions: (x) => [
          ...(access?.builder
            ? [{ label: m.dash_rep_run(), href: `${base}/dashboard/reports/builder?saved=${x.id}` }]
            : []),
          ...(x.mine && access?.deleteSaved
            ? [
                {
                  label: m.dash_rep_delete_named({ name: x.name }),
                  variant: 'destructive' as const,
                  separatorBefore: !!access?.builder,
                  onSelect: () => {
                    deleteError = null;
                    deleting = x;
                  },
                },
              ]
            : []),
        ],
      }),
    ],
  });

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

{#snippet quiet(text: string)}
  <p class="border-y py-8 text-center text-sm text-muted-foreground">{text}</p>
{/snippet}

{#snippet tableLoading(cols: number, rows: number, label: string)}
  <TableSkeleton
    columns={[{}, ...Array.from({ length: cols }, () => ({ numeric: true }))]}
    {rows}
    {label}
  />
{/snippet}

{#snippet linkRow(id: string, title: string, body: string, href: string, label: string, icon: 'reports' | 'tax' | 'team' | 'exports' | 'download' | 'arrow-right', download = false)}
  <li class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3.5" data-row={id}>
    <div class="flex min-w-0 flex-1 flex-col">
      <span class="font-medium text-foreground">{title}</span>
      <span class="text-[0.8125rem] text-muted-foreground">{body}</span>
    </div>
    <Button {href} {download} variant="outline" aria-label={`${label}: ${title}`}
      ><Icon name={icon} size={16} />{label}</Button
    >
  </li>
{/snippet}

{#snippet retailSection(a: NonNullable<typeof access>)}
  {#if a.retail}
    <!-- RX-46: Reports › Retail, one row per report. -->
    <Section title={m.dash_rr_section()} description={m.dash_rr_section_sub()}>
      <ul class="flex flex-col divide-y border-y" data-section="retail">
        {#each RETAIL_REPORTS as id (id)}
          {@render linkRow(
            `retail-${id}`,
            reportTitle(id),
            reportDesc(id),
            `${base}/dashboard/reports/retail/${id}${usesPeriod(id) ? `?from=${period.from}&to=${period.to}` : ''}`,
            m.dash_rr_open(),
            'reports',
          )}
        {/each}
      </ul>
    </Section>
  {/if}
{/snippet}

{#snippet books(a: NonNullable<typeof access>, biz: NonNullable<typeof business>)}
  <Section title={m.dash_rep_for_books()}>
    <ul class="flex flex-col divide-y border-y" data-section="books">
      {#if a.gst}
        {@render linkRow('gst', m.dash_rep_gst(), m.dash_rep_gst_desc(), `${base}/gst`, m.dash_rep_open_gst(), 'tax')}
      {/if}
      {#if a.salespeople}
        {@render linkRow(
          'salespeople',
          m.dash_rep_salespeople(),
          m.dash_rep_salespeople_desc(),
          `${base}/dashboard/reports/salespeople?from=${period.from}&to=${period.to}`,
          m.dash_rep_open_salespeople(),
          'team',
        )}
      {/if}
      {#if a.exportsPage}
        {@render linkRow('exports', m.dash_rep_exports(), m.dash_rep_exports_desc(), `${base}/exports`, m.dash_rep_open_exports(), 'exports')}
      {/if}
      {#if a.quick.sales}
        {@render linkRow(
          'register',
          m.dash_rep_sales_register(),
          m.dash_rep_every_bill({ range: rangeWords }),
          `${api}${salesExportPath(biz.id, period.from, period.to)}`,
          m.dash_rep_download_csv(),
          'download',
          true,
        )}
      {/if}
    </ul>
  </Section>
{/snippet}

{#snippet quickExports()}
  {#if quick.length}
    <Section title={m.dash_rep_quick_exports()} description={m.dash_rep_quick_sub()}>
      <ul class="flex flex-col divide-y border-y" data-section="quick">
        {#each quick as x (x.id)}
          {#if x.confirm}
            <li class="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3.5">
              <div class="flex min-w-0 flex-1 flex-col">
                <span class="font-medium text-foreground">{x.title}</span>
                <span class="text-[0.8125rem] text-muted-foreground">{x.body}</span>
              </div>
              <Button variant="outline" onclick={() => (piiOpen = true)}
                ><Icon name="download" size={16} />{x.label}</Button
              >
            </li>
          {:else}
            {@render linkRow(x.id, x.title, x.body, x.href, x.label, x.download ? 'download' : 'arrow-right', x.download)}
          {/if}
        {/each}
      </ul>
    </Section>
  {/if}
{/snippet}

{#snippet summary(d: ReportHubData)}
  {@const s = d.summary}
  <div data-summary>
  <KpiGrid label={m.dash_rep_summary()}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.dash_net_sales()}
        amount={s.netSales}
        currency={cur}
        tone={s.netSales < 0 ? 'destructive' : 'default'}
        sub={m.dash_rep_net_lead_sub({ amount: fm(s.taxableValue) })}
      />
    {/snippet}
    <Kpi label={m.dash_an_bills()} value={n(s.bills)} sub={m.dash_rep_refunded_counts()} />
    <Kpi
      label={m.dash_avg_bill()}
      amount={s.averageBill}
      currency={cur}
      value={s.averageBill === null ? '—' : undefined}
      sub={m.dash_rep_avg_hint()}
    />
  </KpiGrid>
  </div>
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
{/snippet}

{#if business && access && !access.allowed}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.dash_rep_title()} />
    <PageEmpty
      kind="restricted"
      title={m.dash_rep_forbidden_title()}
      description={m.dash_rep_forbidden_body()}
    />
  </div>
{:else if business && access}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8" data-reports>
    <PageHeader title={m.dash_rep_title()}>
      {#snippet meta()}
        {asOf ? m.dash_rep_range_as_of({ range: rangeText, time: asOf }) : rangeText}
      {/snippet}
      {#snippet actions()}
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
        {#if access.dayClose}
          <Button
            href="{base}/dashboard/reports/day-close?date={period.to}"
            variant="outline"
            data-row="day-close"
          >
            <Icon name="printer" size={16} />{m.dash_dc_open()}
          </Button>
        {/if}
        {#if access.exportCsv && !access.planLocked}
          <Button
            href="{api}{reportExportPath(business.id, period.from, period.to)}"
            download
            variant="outline"
          >
            <Icon name="download" size={16} />{m.dash_an_export()}
          </Button>
        {/if}
      {/snippet}
    </PageHeader>

    {#if access.planLocked}
      <!-- plans v2: the figures are full analytics (Growth); GST and the
           exports that aren't plan-gated stay. -->
      <PageEmpty
        kind="locked"
        title={m.dash_an_full_analytics()}
        description={m.dash_rep_locked_body()}
        action={access.owner
          ? { label: m.billing_see_plans(), href: `${base}/settings/billing` }
          : null}
      />
      {#if full}{@render quickExports()}{:else}{@render books(access, business)}{/if}
    {:else}
      <!-- an13 / an16: the sales summary. -->
      <div class="flex flex-col gap-3" data-section="summary">
        <SectionView
          state={reportState}
          noun={m.dash_noun_sales_summary()}
          onRetry={() => void report.refetch()}
          retrying={report.isFetching}
        >
          {#snippet loading()}
            <KpiGrid label={m.dash_rep_summary()} loading>
              {#snippet lead()}
                <Kpi emphasis="lead" label={m.dash_net_sales()} value="" loading />
              {/snippet}
              <Kpi label={m.dash_an_bills()} value="" loading />
              <Kpi label={m.dash_avg_bill()} value="" loading />
            </KpiGrid>
          {/snippet}
          {#snippet empty()}{/snippet}
          {#snippet data(d)}{@render summary(d)}{/snippet}
        </SectionView>
      </div>

      {#if r}
        <!-- an13: the GST-order figures and how net sales adds up. -->
        <Section
          title={m.dash_rep_bridge_title()}
          description={m.dash_rep_summary_sub()}
        >
          <div class="grid gap-10 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]" data-reconciliation>
            <FactList label={m.dash_rep_summary()} facts={summaryFacts} class="gap-x-6 xl:grid-cols-2" />
            {#if bridge?.steps}
              <WaterfallChart
                label={m.dash_rep_bridge_title()}
                steps={bridge.steps}
                scale={{ kind: 'money', currency: cur }}
                valueLabel={m.dash_rep_sales()}
                orientation="horizontal"
              />
            {:else if bridge}
              <p class="self-center text-sm text-muted-foreground">
                {m.dash_ui4h_rep_bridge_plain()}
              </p>
            {/if}
          </div>
          {#snippet footnote()}{bridge?.included ?? ''}{/snippet}
        </Section>
      {/if}

      {#if !full}
        <!-- an16: the accountant hub. GST and Exports, nothing else. -->
        {@render books(access, business)}
        {@render retailSection(access)}
      {:else if reportState.status !== 'error' && !(r && r.summary.bills === 0 && r.summary.creditNotes === 0)}
        <!-- Daily. (A failed report shows its error once, in the summary.) -->
        <Section title={m.dash_rep_daily()} description={m.dash_rep_daily_sub()}>
          {#snippet actions()}
            <SegmentedControl
              size="touch"
              aria-label={m.dash_rep_daily_as()}
              value={shownDaily}
              options={[
                { value: 'chart', label: m.dash_an_chart() },
                ...(canCalendar ? [{ value: 'calendar', label: m.dash_ui4h_an_calendar() }] : []),
                { value: 'table', label: m.dash_an_table() },
              ]}
              onValueChange={(v) =>
                (dailyView = v === 'table' ? 'table' : v === 'calendar' ? 'calendar' : 'chart')}
            />
          {/snippet}
          <div data-section="daily">
            {#if !r}
              <Skeleton class="h-56 w-full rounded-lg" />
            {:else if shownDaily === 'calendar'}
              <CalendarHeatmap
                label={m.dash_ui4h_an_calendar_label({ range: rangeText })}
                description={m.dash_ui4h_an_calendar_sub()}
                days={(r.daily ?? []).map((d) => ({
                  date: d.date,
                  value: d.netSales,
                  display: fm(d.netSales),
                  short: formatMoneyCompact(d.netSales, cur),
                }))}
                timeZone={tz}
                from={period.from}
                to={period.to}
                layout={(r.daily?.length ?? 0) <= 42 ? 'month' : 'weeks'}
                valueLabel={m.dash_net_sales()}
                scale={{ kind: 'money', currency: cur }}
              />
            {:else if shownDaily === 'table'}
              <DataTable
                model={dailyModel}
                label={m.dash_rep_daily_caption({ range: rangeText })}
                stickyFirstColumn
              />
            {:else}
              <TrendChart
                label={m.dash_rep_daily_chart({ range: rangeText })}
                categoryLabel={m.dash_an_day()}
                valueLabel={m.dash_net_sales()}
                data={dailyData}
                formatTick={(v) => formatMoneyCompact(v, cur)}
              />
            {/if}
          </div>
        </Section>

        <!-- Items and categories. -->
        <div class="grid gap-10 xl:grid-cols-2">
          <Section title={m.dash_top_items()} description={m.dash_rep_items_sub()}>
            <div data-section="items">
              {#if r && !r.items?.length}
                {@render quiet(m.dash_rep_no_items())}
              {:else}
                <DataTable
                  model={itemsModel}
                  label={m.dash_rep_item_sales_caption({ range: rangeText })}
                  status={r ? 'data' : 'loading'}
                  skeletonRows={6}
                />
              {/if}
            </div>
            {#snippet footnote()}
              {#if r?.itemsTotal}
                {m.dash_ui4h_rep_items_total({
                  items: m.dash_rep_all_items({
                    count: r.itemsTotal.count,
                    shown: n(r.itemsTotal.count),
                  }),
                  sold: qty(r.itemsTotal.quantity),
                  amount: fm(r.itemsTotal.value),
                })}
              {/if}
            {/snippet}
          </Section>

          <Section title={m.dash_categories()} description={m.dash_rep_cats_sub()}>
            <div data-section="categories">
              {#if r && !r.categories?.length}
                {@render quiet(m.dash_rep_no_cats())}
              {:else}
                <DataTable
                  model={categoriesModel}
                  label={m.dash_rep_cat_sales_caption({ range: rangeText })}
                  status={r ? 'data' : 'loading'}
                  skeletonRows={6}
                />
              {/if}
            </div>
            {#snippet footnote()}
              {#if r?.categoriesTotal}
                {m.dash_ui4h_rep_cats_total({
                  sold: qty(r.categoriesTotal.quantity),
                  amount: fm(r.categoriesTotal.value),
                })}
              {/if}
            {/snippet}
          </Section>
        </div>

        <!-- Payment methods (Finance's cash basis) and sources. -->
        <Section title={m.dash_rep_methods()} description={m.dash_rep_methods_sub()}>
          <div data-section="methods">
            {#if r && !r.payments}
              {@render quiet(m.dash_rep_payments_hidden())}
            {:else}
              <DataTable
                model={methodsModel}
                label={m.dash_an_money_by_method_label({ range: rangeText })}
                status={r ? 'data' : 'loading'}
                stickyFirstColumn
                skeletonRows={4}
                folded={methodSplit.folded.length
                  ? m.dash_ui4h_rep_methods_folded({
                      names: namesText(methodSplit.folded.map((x) => x.label)),
                    })
                  : null}
              />
            {/if}
          </div>
          {#snippet footnote()}
            {#if r?.payments}
              {m.dash_ui4h_rep_taken_total({
                taken: fm(r.payments.grossAmount),
                refunded: fm(r.payments.refundedAmount),
                net: fm(r.payments.netAmount),
              })}
            {/if}
          {/snippet}
        </Section>

        {#if showSources}
          <Section title={m.dash_rep_sources()} description={m.dash_rep_sources_sub()}>
            <div data-section="sources">
              <DataTable
                model={sourcesModel}
                label={m.dash_rep_sources_caption({ range: rangeText })}
              />
            </div>
          </Section>
        {/if}

        <!-- Staff. -->
        <Section title={m.dash_rep_billed_by()} description={m.dash_rep_staff_sub()}>
          {#snippet actions()}
            <!-- QA-F3 DSH-4: RX-33 salespeople + commission, reachable from the full hub. -->
            {#if access.salespeople}
              <Button
                href="{base}/dashboard/reports/salespeople?from={period.from}&to={period.to}"
                variant="ghost"
                data-row="salespeople"
                >{m.dash_rep_salespeople()}<Icon name="chevron-right" size={16} /></Button
              >
            {/if}
          {/snippet}
          <div data-section="staff">
            {#if r && !r.staff?.length}
              {@render quiet(m.dash_an_no_bills())}
            {:else}
              <DataTable
                model={staffModel}
                label={m.dash_an_by_staff_caption({ range: rangeText })}
                status={r ? 'data' : 'loading'}
                stickyFirstColumn
                skeletonRows={4}
              />
            {/if}
          </div>
        </Section>

        {@render retailSection(access)}
      {:else if r}
        <PageEmpty
          kind="filtered"
          icon="date"
          title={m.dash_ui4h_an_none_title({ range: rangeText })}
          description={m.dash_rep_no_bills_refunds()}
        />
        {@render retailSection(access)}
      {/if}

      {#if full}
        <!-- an14: quick exports. -->
        {@render quickExports()}

        <!-- an15: saved reports and accounting exports. -->
        {#if access.saved}
          <Section title={m.dash_rep_saved()} description={m.dash_rep_saved_sub()}>
            {#snippet actions()}
              {#if access.builder && savedState.status === 'data'}
                <Button href="{base}/dashboard/reports/builder" variant="outline">
                  <Icon name="plus" size={16} />{m.dash_rep_new_report()}
                </Button>
              {/if}
            {/snippet}
            <div data-section="saved">
              <SectionView
                level={3}
                state={savedState}
                noun={m.dash_noun_saved_reports()}
                onRetry={() => void saved.refetch()}
              >
                {#snippet loading()}{@render tableLoading(1, 3, m.dash_rep_saved())}{/snippet}
                {#snippet empty()}
                  <PageEmpty
                    kind="first-run"
                    icon="reports"
                    level={3}
                    title={m.dash_rep_no_saved()}
                    description={m.dash_rep_no_saved_body()}
                    action={access.builder
                      ? {
                          label: m.dash_rep_new_report(),
                          href: `${base}/dashboard/reports/builder`,
                          icon: 'plus',
                        }
                      : null}
                  />
                {/snippet}
                {#snippet data()}
                  <DataTable model={savedModel} label={m.dash_rep_saved()} />
                {/snippet}
              </SectionView>
            </div>
          </Section>
        {/if}

        {#if access.accountingHistory}
          <Section title={m.dash_rep_accounting()} description={m.dash_rep_accounting_sub()}>
            {#snippet actions()}
              <Button href="{base}/exports" variant="ghost">
                {m.dash_rep_all_exports()}<Icon name="chevron-right" size={16} />
              </Button>
            {/snippet}
            <div data-section="accounting">
              <SectionView
                level={3}
                state={historyState}
                noun={m.dash_noun_accounting_exports()}
                onRetry={() => void history.refetch()}
              >
                {#snippet loading()}{@render tableLoading(1, 3, m.dash_rep_accounting())}{/snippet}
                {#snippet empty()}
                  <PageEmpty
                    kind="first-run"
                    icon="exports"
                    level={3}
                    title={m.dash_rep_no_accounting()}
                    description={m.dash_rep_no_accounting_body()}
                  />
                {/snippet}
                {#snippet data(h)}
                  <ul class="flex flex-col divide-y border-y text-[0.875rem]">
                    {#each h.exports as e (e.id)}
                      {@const st = STATUS[e.status] ?? STATUS.failed!}
                      <li class="flex min-h-14 flex-wrap items-center justify-between gap-4 py-2">
                        <span class="flex min-w-0 flex-col">
                          <span class="text-foreground">{providerLabel(e.provider)}</span>
                          <span class="text-[0.8125rem] text-muted-foreground"
                            >{filingRange(e.from, e.to)}</span
                          >
                        </span>
                        <span class="flex items-center gap-3">
                          {#if e.status !== 'ready' && e.status !== 'downloaded'}
                            <Badge tone={st.tone}>{st.label()}</Badge>
                          {/if}
                          {#if downloadable(e)}
                            <Button
                              href="{api}{accountingDownloadPath(business.id, e.id)}"
                              download
                              variant="outline"
                              ><Icon name="download" size={16} />{m.dash_rep_download()}</Button
                            >
                          {/if}
                        </span>
                      </li>
                    {/each}
                  </ul>
                {/snippet}
              </SectionView>
            </div>
          </Section>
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

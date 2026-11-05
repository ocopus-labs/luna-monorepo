<script lang="ts">
  import {
    estimateKeys,
    fetchEstimates,
    formatDateKey,
    toPresentedError,
    type EstimateListFilters,
    type EstimateSummary,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    Cell,
    DataTable,
    Icon,
    PageEmpty,
    Section,
    SegmentedControl,
    Select,
    StatusBadge,
    createDataTable,
    moneyColumn,
    renderSnippet,
    searchParamsToTableState,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { FunnelChart } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { getWorkspace } from '$lib/orders/workspace';
  import { clearListParams, setListParam, tableUrlSync } from '$lib/inventory/list-url';
  import {
    ESTIMATE_LIST_FILTERS,
    ESTIMATE_STATUS_TONE,
    estimateMoney,
    estimateStatusLabel,
    listFilterLabel,
    partyLabel,
    validityLabel,
    type EstimateListFilter,
  } from '$lib/estimates/format';
  import EstimateSettingsDialog from '$lib/estimates/EstimateSettingsDialog.svelte';

  /**
   * Orders › Estimates (RX-70, UI-4 List): the business's estimates, newest
   * first, filtered on the server by status, expiry, customer and number
   * (all in the URL). STAFF see only their own, and no totals across them.
   * The funnel (made → sent → accepted → converted) is counts, so everyone
   * who reads the list may see it; its value line is for managers and the
   * accountant only (the server leaves it out otherwise).
   */
  const w = getWorkspace();
  const o = $derived(w.page);
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const status = $derived<EstimateListFilter>(
    (ESTIMATE_LIST_FILTERS as readonly string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as EstimateListFilter)
      : 'all',
  );
  const expiry = $derived(
    params.get('expiry') === 'expiring' || params.get('expiry') === 'expired'
      ? (params.get('expiry') as 'expiring' | 'expired')
      : '',
  );
  const customerId = $derived(params.get('customer') ?? '');
  const filters = $derived<EstimateListFilters>({
    ...(status !== 'all' ? { status } : {}),
    ...(expiry ? { expiry } : {}),
    ...(customerId ? { customerId } : {}),
    ...(view.globalFilter ? { q: view.globalFilter } : {}),
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const list = createQuery(() => ({
    queryKey: estimateKeys.list(o.businessId, filters),
    queryFn: () => fetchEstimates(w.client, o.businessId, filters),
    enabled: o.access.estimatesRead,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchEstimates>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const can = $derived(list.data?.can);
  const funnel = $derived(list.data?.funnel);
  const filtered = $derived(status !== 'all' || !!expiry || !!customerId || !!view.globalFilter);
  const firstRun = $derived(!filtered && (funnel?.made ?? 1) === 0);
  const newHref = $derived(`${o.tenant}/orders/estimates/new`);
  const detail = (e: EstimateSummary) => `${o.tenant}/orders/estimates/${e.id}`;
  let settingsOpen = $state(false);

  const statusOptions = $derived(
    ESTIMATE_LIST_FILTERS.map((f) => ({ value: f, label: listFilterLabel(f) })),
  );
  const expiryOptions = $derived([
    { value: '', label: m.orders_est_expiry_any() },
    { value: 'expiring', label: m.orders_est_expiry_soon() },
    { value: 'expired', label: m.orders_est_status_expired() },
  ]);
  const customerName = $derived(
    customerId
      ? (list.data?.estimates.find((e) => e.party.customerId === customerId)?.party.name ?? null)
      : null,
  );

  const steps = $derived(
    funnel
      ? [
          {
            id: 'made',
            label: m.orders_est_funnel_made(),
            value: funnel.made,
            display: String(funnel.made),
          },
          {
            id: 'sent',
            label: m.orders_est_funnel_sent(),
            value: funnel.everSent,
            display: String(funnel.everSent),
          },
          {
            id: 'accepted',
            label: m.orders_est_funnel_accepted(),
            value: funnel.everAccepted,
            display: String(funnel.everAccepted),
          },
          {
            id: 'converted',
            label: m.orders_est_funnel_converted(),
            value: funnel.converted,
            display: String(funnel.converted),
          },
        ]
      : [],
  );

  const columns = $derived<ColumnDef<EstimateSummary>[]>([
    textColumn<EstimateSummary>({
      id: 'number',
      header: m.orders_est_col_estimate(),
      primary: true,
      value: (e) => e.number,
      sub: (e) => formatDateKey(e.issuedOn),
      def: { size: 180, enableSorting: false },
    }),
    textColumn<EstimateSummary>({
      id: 'party',
      header: m.orders_est_col_customer(),
      value: (e) => partyLabel(e.party),
      sub: (e) => m.orders_est_lines_count({ count: e.lineCount }),
      def: { enableSorting: false },
    }),
    {
      id: 'status',
      header: () => m.orders_est_col_status(),
      enableSorting: false,
      meta: { label: m.orders_est_col_status() },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    {
      id: 'valid',
      header: () => m.orders_est_col_valid(),
      enableSorting: false,
      meta: { label: m.orders_est_col_valid() },
      cell: ({ row }) => renderSnippet(validCell, row.original),
    },
    moneyColumn<EstimateSummary>({
      id: 'total',
      header: m.orders_est_col_total(),
      amount: (e) => e.total ?? '0',
      currency: (e) => e.currency,
      def: { enableSorting: false },
    }),
  ]);
  const model = createDataTable<EstimateSummary>({
    get data() {
      return list.data?.estimates ?? [];
    },
    get rowCount() {
      return list.data?.total ?? 0;
    },
    get columns() {
      return columns;
    },
    getRowId: (e) => e.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.orders_est_search_placeholder() },
      pagination: { pageSizes: [25, 50, 100] },
    },
    state: {
      get globalFilter() {
        return view.globalFilter;
      },
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: tableUrlSync(URL_STATE),
  });
  const tableStatus = $derived(
    list.isPending
      ? 'loading'
      : list.isError && !list.data
        ? 'error'
        : (list.data?.estimates.length ?? 0) === 0
          ? firstRun
            ? 'empty'
            : 'data'
          : 'data',
  );
</script>

{#snippet statusCell(e: EstimateSummary)}
  <StatusBadge tone={ESTIMATE_STATUS_TONE[e.status]} label={estimateStatusLabel(e.status)} />
{/snippet}

{#snippet validCell(e: EstimateSummary)}
  {#if e.status === 'converted' || e.status === 'declined'}
    <span class="text-sm text-muted-foreground">—</span>
  {:else}
    <Cell
      value={validityLabel(e.validUntil, e.daysLeft)}
      tone={e.daysLeft < 0 ? 'warning' : e.daysLeft <= 3 ? 'warning' : 'default'}
    />
  {/if}
{/snippet}

<svelte:head><title>{m.orders_est_page_title({ business: o.businessName })}</title></svelte:head>

{#if !o.access.estimatesRead}
  <PageEmpty
    kind="restricted"
    title={m.orders_est_forbidden_title()}
    description={m.orders_est_forbidden_body()}
  />
{:else}
  <div class="flex flex-col gap-8" data-estimates-list>
    {#if funnel && funnel.made > 0}
      <FunnelChart
        label={m.orders_est_funnel_label()}
        description={funnel.convertedValue !== null && funnel.convertedValue !== undefined
          ? m.orders_est_funnel_value({
              open: estimateMoney(funnel.openValue, list.data?.currency ?? o.currency),
              converted: estimateMoney(funnel.convertedValue, list.data?.currency ?? o.currency),
            })
          : undefined}
        {steps}
        valueLabel={m.orders_est_funnel_value_label()}
        stepLabel={m.orders_est_funnel_step_label()}
      />
    {/if}
    <Section title={m.orders_est_title()} count={list.data?.total ?? null} id="estimates">
      {#snippet actions()}
        {#if can?.settings}
          <Button variant="outline" onclick={() => (settingsOpen = true)} data-estimate-settings>
            <Icon name="settings" size={16} />{m.orders_est_settings()}
          </Button>
        {/if}
        {#if can?.create && o.access.estimatesCreate}
          <Button href={newHref} data-new-estimate>
            <Icon name="plus" size={16} />{m.orders_est_new()}
          </Button>
        {/if}
      {/snippet}
      {#if customerId}
        <div class="mb-4 flex flex-wrap items-center gap-2 text-sm">
          <span class="text-muted-foreground"
            >{m.orders_est_filter_customer({
              name: customerName ?? m.orders_est_one_customer(),
            })}</span
          >
          <Button variant="ghost" size="sm" onclick={() => setListParam('customer', null)}>
            <Icon name="close" size={16} />{m.orders_est_filter_clear_customer()}
          </Button>
        </div>
      {/if}
      <DataTable
        {model}
        label={m.orders_est_title()}
        status={tableStatus}
        errorMessage={list.isError ? toPresentedError(list.error).message : undefined}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
        rowHref={detail}
        rowLabel={(e) => e.number}
        stickyFirstColumn
        skeletonRows={6}
      >
        {#snippet toolbarEnd()}
          <Select
            aria-label={`${m.orders_est_expiry_label()}: ${expiryOptions.find((x) => x.value === expiry)?.label ?? ''}`}
            value={expiry}
            options={expiryOptions}
            onValueChange={(v) => setListParam('expiry', v)}
            class="w-44"
          />
          <SegmentedControl
            size="touch"
            aria-label={m.orders_est_col_status()}
            value={status}
            onValueChange={(v) => setListParam('status', v, 'all')}
            options={statusOptions}
          />
        {/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            icon="receipts"
            title={m.orders_est_empty_title()}
            description={m.orders_est_empty_body()}
            action={can?.create && o.access.estimatesCreate
              ? { label: m.orders_est_new(), href: newHref, icon: 'plus' }
              : null}
          />
        {/snippet}
        {#snippet noResults()}
          <PageEmpty
            kind="filtered"
            title={m.orders_est_empty_filtered()}
            onClear={() => clearListParams(['status', 'expiry', 'customer'])}
          />
        {/snippet}
      </DataTable>
    </Section>
  </div>
  {#if can?.settings}
    <EstimateSettingsDialog bind:open={settingsOpen} client={w.client} businessId={o.businessId} />
  {/if}
{/if}

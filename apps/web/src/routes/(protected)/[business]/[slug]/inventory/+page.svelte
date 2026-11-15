<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import { saveFile } from '$lib/files/save';
  import {
    exportInventoryCsv,
    fetchInventoryList,
    fetchInventoryStats,
    toPresentedError,
    toSectionState,
    formatQuantity,
    dateKey,
    inventoryKeys,
    unitCostLabel,
    type InventoryItem,
    type InventoryListFilters,
    type InventoryStats,
    type StockTab,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { INVENTORY_KINDS, type InventoryKind } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    Button,
    Cell,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    countText,
    createDataTable,
    moneyColumn,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    toast,
    type ColumnDef,
    type DataTableModel,
    type MiniSegment,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import { categoryLabel, categoryOptions, kindLabel, stockStatus } from '$lib/inventory/format';
  import { daysText } from '$lib/inventory/labels';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import StockSheet from '$lib/inventory/StockSheet.svelte';
  import { featureLabel } from '$lib/settings/feature-labels';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Stock (inventory-brief §5.1; UI-4b Report): the summary (stock value for
   * cost roles, else the items tracked; the stock-health bar; count needed;
   * not counted), then the stock list on the shared `DataTable` in server
   * mode (search, category, kind, status and page in the URL), then the value
   * by category (cost roles; a treemap once VIZ-3 lands). A row opens the
   * item sheet (`?item=`); Add item opens the form in it (`?new=1`). Costs
   * only for the roles that see them (D19): the server leaves them out for
   * STAFF and the columns go with them.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const vertical = $derived(businessVertical());
  const retail = $derived(vertical === 'retail');

  /** UI-4b stats fields; optional until every API in a mixed deploy sends them. */
  type Stats = InventoryStats & {
    trackedItems?: number;
    inStockCount?: number;
    reorderLevelsSet?: number;
    valueByCategory?: { category: string; items: number; value: string }[];
  };

  const PAGE_SIZE = 25;
  const STATUSES: readonly StockTab[] = ['low_stock', 'out_of_stock', 'count_needed'];
  const URL_STATE: TableUrlOptions = {
    filters: { category: 'select', kind: 'select' },
    filterKeys: { category: 'category', kind: 'kind' },
    defaultPageSize: PAGE_SIZE,
  };
  const params = $derived(page.url.searchParams);
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const filterValue = (id: string) => {
    const v = view.columnFilters.find((f) => f.id === id)?.value;
    return typeof v === 'string' && v ? v : undefined;
  };
  const status = $derived(
    (STATUSES as readonly string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as StockTab)
      : undefined,
  );
  const category = $derived(filterValue('category'));
  const kind = $derived(
    (INVENTORY_KINDS as readonly string[]).includes(filterValue('kind') ?? '')
      ? (filterValue('kind') as InventoryKind)
      : undefined,
  );
  const q = $derived((view.globalFilter ?? '').trim() || undefined);
  const openId = $derived(params.get('item'));
  const creating = $derived(params.get('new') === '1' && !!access?.manage);

  const filters = $derived<InventoryListFilters>({
    status,
    category,
    kind,
    q,
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const stats = createQuery(() => ({
    queryKey: inventoryKeys.stats(p?.businessId ?? ''),
    queryFn: () => fetchInventoryStats(client, p!.businessId),
    enabled: !!p && !!access?.read,
    refetchOnWindowFocus: true,
  }));
  const list = createQuery(() => ({
    queryKey: inventoryKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchInventoryList(client, p!.businessId, filters),
    enabled: !!p && !!access?.read,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchInventoryList>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));

  const listSection = $derived(toSectionState(list, { isEmpty: (d) => d.items.length === 0 }));
  const s = $derived(stats.data as Stats | undefined);
  const seeCost = $derived(!!access?.seeCost);
  const areaTitle = $derived(
    p?.businessType ? featureLabel('inventory', p.businessType) : m.inv_title(),
  );
  const filtered = $derived(!!(status || category || kind || q));
  // No item has a reorder level: "Low" can't happen, so say so instead of a column of zeros.
  const noLevels = $derived(!!s && s.reorderLevelsSet === 0);

  function hrefWith(next: Record<string, string | null>, resetPage = true): string {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null) url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (resetPage && !('page' in next)) url.searchParams.delete('page');
    return `${url.pathname}${url.search}`;
  }
  /** `sheet`: opening or closing the item sheet keeps the page and adds a history entry. */
  function go(next: Record<string, string | null>, sheet = false) {
    void goto(hrefWith(next, !sheet), { replaceState: !sheet, keepFocus: true, noScroll: true });
  }
  const statusHref = (st: StockTab) =>
    hrefWith({ status: st, item: null, q: null, category: null, kind: null });

  // ── Summary ───────────────────────────────────────────────────────────
  const tracked = $derived(s?.trackedItems ?? s?.activeItems ?? 0);
  const outLow = $derived((s?.outOfStockCount ?? 0) + (s?.lowStockCount ?? 0));
  const health = $derived<MiniSegment[]>(
    s
      ? [
          {
            id: 'in',
            label: m.inv_ui_in_stock(),
            value: s.inStockCount ?? 0,
            display: countText(s.inStockCount ?? 0),
            tone: 1,
          },
          {
            id: 'low',
            label: m.inv_status_low(),
            value: s.lowStockCount,
            display: countText(s.lowStockCount),
            tone: 'warning',
          },
          {
            id: 'out',
            label: m.inv_status_out(),
            value: s.outOfStockCount,
            display: countText(s.outOfStockCount),
            tone: 'destructive',
          },
          {
            id: 'count',
            label: m.inv_status_count_needed(),
            value: s.countNeededCount,
            display: countText(s.countNeededCount),
            tone: 'muted',
            hatched: true,
          },
        ]
      : [],
  );
  const categories = $derived(
    (s?.valueByCategory ?? []).filter((c) => Number(c.value) > 0 || c.items > 0),
  );
  const categoryTotal = $derived(categories.reduce((sum, c) => sum + Number(c.value), 0));

  // ── Export ────────────────────────────────────────────────────────────
  let exporting = $state(false);
  async function exportCsv() {
    if (!p || exporting) return;
    exporting = true;
    try {
      const blob = await exportInventoryCsv(client, p.businessId, { category, status, kind, q });
      const name = `inventory-${dateKey(Date.now(), { timeZone: p.timezone })}.csv`;
      await saveFile(blob, name);
      toast.success(m.inv_export_ready(), { description: name });
    } catch (e) {
      // 413 EXPORT_TOO_LARGE carries its own words ("Export by category").
      toast.error(m.inv_export_error(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }

  // Low and Out: order what's on this page in one PO (MANAGER+).
  const reorderIds = $derived(
    status === 'low_stock' || status === 'out_of_stock'
      ? (list.data?.items ?? [])
          .filter((i) => i.trackStock && i.kind !== 'prep' && i.isActive)
          .map((i) => i.id)
      : [],
  );
  const qty = (row: InventoryItem, base: string) =>
    formatQuantity(base, row.baseUnit, row.displayUnit);

  // ── Table ─────────────────────────────────────────────────────────────
  const columns = $derived<ColumnDef<InventoryItem>[]>([
    {
      id: 'name',
      accessorKey: 'name',
      header: m.common_name(),
      size: 280,
      meta: { primary: true, label: m.common_name() },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'category',
      accessorKey: 'category',
      header: m.inv_category(),
      meta: {
        label: m.inv_category(),
        headerClass: 'max-xl:hidden',
        cellClass: 'max-xl:hidden text-muted-foreground',
        filter: {
          type: 'select' as const,
          allLabel: m.inv_all_categories(),
          get options() {
            return categoryOptions(vertical, category ? [category] : []);
          },
        },
      },
      cell: ({ row }) => categoryLabel(row.original.category),
    },
    ...(retail
      ? []
      : [
          {
            id: 'kind',
            accessorKey: 'kind',
            header: m.inv_kind(),
            meta: {
              label: m.inv_kind(),
              headerClass: 'max-2xl:hidden',
              cellClass: 'max-2xl:hidden text-muted-foreground',
              filter: {
                type: 'select' as const,
                allLabel: m.inv_all_kinds(),
                options: INVENTORY_KINDS.map((k) => ({ value: k, label: kindLabel(k) })),
              },
            },
            cell: ({ row }) => kindLabel(row.original.kind),
          } satisfies ColumnDef<InventoryItem>,
        ]),
    {
      id: 'onHand',
      header: m.inv_on_hand(),
      meta: { numeric: true, label: m.inv_on_hand() },
      cell: ({ row }) => renderSnippet(onHandCell, row.original),
    },
    ...(noLevels
      ? []
      : [
          {
            id: 'par',
            header: m.inv_ui_reorder_level(),
            meta: {
              numeric: true,
              label: m.inv_ui_reorder_level(),
              headerClass: 'max-lg:hidden',
              cellClass: 'max-lg:hidden',
            },
            cell: ({ row }: { row: { original: InventoryItem } }) =>
              renderSnippet(parCell, row.original),
          } satisfies ColumnDef<InventoryItem>,
        ]),
    ...(seeCost && p
      ? [
          moneyColumn<InventoryItem>({
            id: 'value',
            header: m.inv_value(),
            amount: (r) => r.value ?? null,
            currency: () => p!.currency,
            sub: (r) =>
              r.avgCostBase
                ? unitCostLabel(r.avgCostBase, r.displayUnit, r.baseUnit, p!.currency)
                : null,
          }),
        ]
      : []),
    {
      id: 'status',
      header: m.inv_status(),
      meta: { label: m.inv_status(), align: 'end' },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
  ]);

  // Columns are read when a model is made, so a new column set (the
  // reorder level once stats say none is set, cost roles) makes a new model.
  let made: { key: string; model: DataTableModel<InventoryItem> } | null = null;
  function modelFor(key: string, cols: ColumnDef<InventoryItem>[]): DataTableModel<InventoryItem> {
    if (made?.key === key) return made.model;
    made = { key, model: makeModel(cols) };
    return made.model;
  }
  const model = $derived(modelFor(`${noLevels}|${seeCost}|${retail}|${!!p}`, columns));
  function makeModel(cols: ColumnDef<InventoryItem>[]) {
    return createDataTable<InventoryItem>({
      get data() {
        return list.data?.items ?? [];
      },
      get rowCount() {
        return list.data?.total ?? 0;
      },
      columns: cols,
      getRowId: (r) => r.id,
      mode: 'server',
      features: {
        globalFilter: { placeholder: m.inv_search_name_sku() },
        columnFilters: true,
        pagination: { pageSizes: [25, 50, 100] },
      },
      state: {
        get globalFilter() {
          return view.globalFilter;
        },
        get columnFilters() {
          return view.columnFilters;
        },
        get pagination() {
          return view.pagination;
        },
      },
      onStateChange: (next, previous) => {
        const reset =
          next.globalFilter !== previous.globalFilter ||
          JSON.stringify(next.columnFilters) !== JSON.stringify(previous.columnFilters);
        const search = tableStateToSearchParams(
          { ...next, pagination: reset ? { ...next.pagination, pageIndex: 0 } : next.pagination },
          URL_STATE,
          page.url.searchParams,
        );
        void goto(`?${search}`, { keepFocus: true, noScroll: true, replaceState: true });
      },
    });
  }

  const tableStatus = $derived(
    listSection.status === 'loading'
      ? 'loading'
      : listSection.status === 'error' ||
          listSection.status === 'forbidden' ||
          listSection.status === 'feature-disabled' ||
          listSection.status === 'plan-required'
        ? 'error'
        : listSection.status === 'empty' && !filtered
          ? 'empty'
          : 'data',
  );
  const statusOptions = $derived([
    { value: '', label: m.common_all() },
    { value: 'low_stock', label: m.inv_status_low(), count: s?.lowStockCount },
    { value: 'out_of_stock', label: m.inv_status_out(), count: s?.outOfStockCount },
    { value: 'count_needed', label: m.inv_status_count_needed(), count: s?.countNeededCount },
  ]);
</script>

{#snippet nameCell(row: InventoryItem)}
  <Cell
    class="min-h-10 justify-center"
    strong
    value={row.name}
    sub={[row.sku, !retail && row.kind !== 'raw' ? kindLabel(row.kind) : null]
      .filter(Boolean)
      .join(' · ') || null}
  />
{/snippet}

{#snippet onHandCell(row: InventoryItem)}
  {#if row.trackStock}
    <Cell
      numeric
      showZero
      value={qty(row, row.stockBase)}
      tone={Number(row.stockBase) < 0 ? 'destructive' : 'default'}
      sub={row.daysLeft ? daysText(row.daysLeft) : null}
    />
  {:else}
    <Cell numeric quiet value={m.inv_status_not_tracked()} />
  {/if}
{/snippet}

{#snippet parCell(row: InventoryItem)}
  {#if row.trackStock && Number(row.parBase) > 0}
    <Cell numeric value={qty(row, row.parBase)} />
  {:else}
    <Cell numeric quiet value="—" />
  {/if}
{/snippet}

{#snippet statusCell(row: InventoryItem)}
  <!-- Exceptions only: an item in stock leaves the column blank. -->
  {#if row.trackStock && row.status !== 'in_stock'}
    {@const st = stockStatus(row.status, row.trackStock)}
    <Badge tone={st.tone} title={st.hint}>{st.label}</Badge>
  {/if}
{/snippet}

<svelte:head
  ><title>{p ? m.inv_page_title({ business: p.businessName }) : m.inv_title()}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader title={areaTitle} />
    <InventoryGate page={p} reason={access.reason} owner={access.canEnableFeature} />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={areaTitle} description={m.inv_stock_lead({ vertical })}>
      {#snippet actions()}
        {#if access.exportCsv}
          <Button variant="outline" class="max-sm:hidden" disabled={exporting} onclick={exportCsv}
            ><Icon name="download" size={16} />{exporting
              ? m.inv_exporting()
              : m.inv_export()}</Button
          >
        {/if}
        {#if access.manage}
          <Button onclick={() => go({ new: '1', item: null }, true)} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_add_item()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}<InventoryTabs page={p} {access} current="stock" />{/snippet}
    </PageHeader>

    {#if access.graceReadOnly}
      <p class="-mt-6 text-sm text-warning-ink">{m.inv_grace_read_only()}</p>
    {/if}

    <!-- Summary (its own query: a failure here keeps the list). A business
         with no stock items yet gets no figures, only the list's first run. -->
    {#if s && s.activeItems === 0}
      <!-- nothing to sum yet -->
    {:else if !stats.isError || s}
      <KpiGrid label={m.inv_ui_summary()} loading={stats.isPending}>
        {#snippet lead()}
          {#if seeCost}
            <Kpi
              emphasis="lead"
              label={m.inv_stock_value()}
              amount={s?.stockValue ?? null}
              currency={p.currency}
              sub={s ? m.inv_ui_value_sub({ count: countText(s.activeItems) }) : null}
              loading={stats.isPending}
            />
          {:else}
            <Kpi
              emphasis="lead"
              label={m.inv_ui_items_tracked()}
              value={s ? countText(tracked) : null}
              sub={s ? m.inv_ui_in_stock_n({ count: countText(s.inStockCount ?? 0) }) : null}
              loading={stats.isPending}
            />
          {/if}
        {/snippet}
        <Kpi
          label={m.inv_ui_out_or_low()}
          value={s ? countText(outLow) : null}
          tone={s && s.outOfStockCount > 0 ? 'destructive' : outLow > 0 ? 'warning' : 'default'}
          sub={noLevels
            ? m.inv_ui_no_levels_sub()
            : s && outLow > 0
              ? m.inv_ui_out_low_sub({
                  out: countText(s.outOfStockCount),
                  low: countText(s.lowStockCount),
                })
              : null}
          subTone={noLevels ? 'warning' : 'default'}
          quietLine={s && outLow === 0 && !noLevels && tracked > 0 ? m.inv_ui_nothing_out() : null}
          action={s && s.outOfStockCount > 0
            ? { href: statusHref('out_of_stock'), label: m.inv_ui_show_out() }
            : s && s.lowStockCount > 0
              ? { href: statusHref('low_stock'), label: m.inv_ui_show_low() }
              : noLevels && access.reorder
                ? { href: `${p.tenant}/inventory/reorder`, label: m.inv_ui_set_levels() }
                : null}
          loading={stats.isPending}
        >
          {#if s && tracked > 0}<MiniBar label={m.inv_ui_health()} segments={health} />{/if}
        </Kpi>
        <Kpi
          label={m.inv_ui_not_counted()}
          value={s ? countText(s.notCountedCount) : null}
          sub={s && s.notCountedCount > 0
            ? m.inv_ui_of_tracked({ count: countText(tracked) })
            : null}
          quietLine={s && s.notCountedCount === 0 && tracked > 0 ? m.inv_ui_all_counted() : null}
          action={s && s.notCountedCount > 0 && access.startCount
            ? { href: `${p.tenant}/inventory/counts`, label: m.inv_ui_start_count() }
            : null}
          loading={stats.isPending}
        />
        <Kpi
          label={m.inv_status_count_needed()}
          value={s ? countText(s.countNeededCount) : null}
          tone={s && s.countNeededCount > 0 ? 'destructive' : 'default'}
          sub={s && s.countNeededCount > 0 ? m.inv_ui_count_needed_sub() : null}
          quietLine={s && s.countNeededCount === 0 ? m.inv_ui_none_below_zero() : null}
          action={s && s.countNeededCount > 0
            ? { href: statusHref('count_needed'), label: m.inv_ui_show_these() }
            : null}
          loading={stats.isPending}
        />
      </KpiGrid>
    {:else}
      <KpiGrid
        label={m.inv_ui_summary()}
        error={{
          message: toPresentedError(stats.error).message,
          onRetry: () => stats.refetch(),
          retrying: stats.isFetching,
        }}
      />
    {/if}

    <Section
      title={m.inv_stock_items()}
      count={list.data ? list.data.total : null}
      description={noLevels ? m.inv_ui_list_no_levels() : undefined}
    >
      {#if access.managePurchasing && reorderIds.length > 0}
        <div
          class="mb-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground"
        >
          <span
            >{status === 'out_of_stock'
              ? m.inv_reorder_out({ count: reorderIds.length })
              : m.inv_reorder_low({ count: reorderIds.length })}</span
          >
          <Button
            variant="outline"
            href="{p.tenant}/inventory/purchase-orders/new?items={reorderIds.join(',')}"
            ><Icon name="cart" size={16} />{m.inv_add_to_a_po()}</Button
          >
        </div>
      {/if}
      <DataTable
        {model}
        label={m.inv_stock_items()}
        status={tableStatus}
        errorMessage={listSection.status === 'error' ? listSection.error.message : undefined}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
        rowHref={(r) => hrefWith({ item: r.id, new: null }, false)}
        rowLabel={(r) => r.name}
        stickyFirstColumn
        skeletonRows={8}
      >
        {#snippet toolbarEnd()}
          <SegmentedControl
            size="touch"
            aria-label={m.inv_stock_status()}
            value={status ?? ''}
            options={statusOptions}
            onValueChange={(v) => go({ status: v || null, item: null })}
          />
        {/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            icon="inventory"
            title={m.inv_stock_empty_title()}
            description={m.inv_ui_stock_empty_desc({ vertical })}
            action={access.manage
              ? { label: m.inv_add_item(), icon: 'plus', onclick: () => go({ new: '1' }, true) }
              : null}
          />
        {/snippet}
        {#snippet noResults()}
          <PageEmpty
            kind="filtered"
            title={q ? m.inv_ui_no_match_q({ q }) : m.inv_ui_no_match()}
            description={m.inv_nothing_matches_desc()}
            onClear={() => go({ status: null, category: null, kind: null, q: null })}
          />
        {/snippet}
      </DataTable>
    </Section>

    {#if seeCost && categories.length > 1 && categoryTotal > 0}
      <!-- VIZ follow-up: a treemap of stock value by category (VIZ-3) goes here. -->
      <Section
        id="viz-stock-value-by-category"
        title={m.inv_ui_value_by_category()}
        description={m.inv_ui_value_by_category_desc()}
      >
        <MiniBar
          label={m.inv_ui_value_by_category()}
          segments={categories.slice(0, 6).map((c, i) => ({
            id: c.category,
            label: categoryLabel(c.category),
            value: Number(c.value),
            display: `${Math.round((Number(c.value) / categoryTotal) * 100)}%`,
            tone: ((i % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8,
          }))}
        />
        <ul class="mt-4 flex flex-col divide-y border-y">
          {#each categories as c (c.category)}
            <li class="flex min-h-14 items-center justify-between gap-4 text-sm">
              <span class="flex flex-col">
                <span class="font-medium text-foreground">{categoryLabel(c.category)}</span>
                <span class="text-xs text-muted-foreground"
                  >{m.inv_items_count({ count: c.items })}</span
                >
              </span>
              <Cell numeric amount={c.value} currency={p.currency} />
            </li>
          {/each}
        </ul>
      </Section>
    {/if}
  </div>

  {#if access.manage}
    <div
      class="fixed inset-x-0 bottom-[var(--shell-bottom-inset,0px)] z-20 border-t bg-background px-4 py-3 sm:hidden"
    >
      <Button class="w-full" onclick={() => go({ new: '1', item: null }, true)}
        ><Icon name="plus" size={16} />{m.inv_add_item()}</Button
      >
    </div>
  {/if}

  <StockSheet
    page={p}
    {access}
    {client}
    itemId={openId}
    {creating}
    onClose={() => go({ item: null, new: null }, true)}
    onCreated={(id) => go({ item: id, new: null }, true)}
  />
{/if}

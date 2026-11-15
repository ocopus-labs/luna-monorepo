<script lang="ts">
  import {
    countKeys,
    fetchCounts,
    fetchInventorySettings,
    formatDate,
    inventoryKeys,
    toSectionState,
    type StockCountSummary,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Badge,
    Button,
    Cell,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    countColumn,
    createDataTable,
    moneyColumn,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    type BadgeTone,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import { categoryLabel } from '$lib/inventory/format';
  import { countStatusLabel, countTypeLabel } from '$lib/inventory/labels';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import StartCountDialog from '$lib/inventory/StartCountDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Counts (inventory-brief §5.4; UI-4b List): every count with its type,
   * scope, who started it, where it stands, the lines outside tolerance and
   * (cost roles) the posted variance, on the shared `DataTable` (server
   * pages in the URL). Managers start one here; a row opens it.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(page.url.searchParams, URL_STATE));
  const filters = $derived({
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const counts = createQuery(() => ({
    queryKey: countKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchCounts(client, p!.businessId, filters),
    enabled: !!p && !!access?.counts,
    refetchOnWindowFocus: true,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchCounts>> | undefined) => prev,
  }));
  const settings = createQuery(() => ({
    queryKey: inventoryKeys.settings(p?.businessId ?? ''),
    queryFn: () => fetchInventorySettings(client, p!.businessId),
    enabled: !!p && !!access?.startCount,
  }));
  const section = $derived(toSectionState(counts, { isEmpty: (d) => d.counts.length === 0 }));
  let starting = $state(false);
  // First run shows its own Start count; the header doesn't repeat it.
  const firstRun = $derived(counts.isSuccess && counts.data.total === 0);

  const STATUS_TONE: Record<string, BadgeTone> = { counting: 'info', submitted: 'warning' };
  function scopeOf(c: StockCountSummary): string {
    if (c.type === 'full') return m.inv_counts_every_item();
    const parts: string[] = [];
    if (c.scope.categories?.length) parts.push(c.scope.categories.map(categoryLabel).join(', '));
    if (c.scope.notCountedDays)
      parts.push(m.inv_counts_not_counted_in({ days: c.scope.notCountedDays }));
    if (c.scope.itemIds?.length) parts.push(m.inv_items_plural({ count: c.scope.itemIds.length }));
    if (c.scope.styleIds?.length)
      parts.push(m.inv_counts_styles({ count: c.scope.styleIds.length }));
    return parts.join(' · ') || m.inv_items_count({ count: c.lineCount });
  }
  const day = (iso: string) => formatDate(iso, { timeZone: p?.timezone });

  const columns = $derived<ColumnDef<StockCountSummary>[]>([
    textColumn<StockCountSummary>({
      id: 'number',
      header: m.inv_ui_count(),
      primary: true,
      value: (c) => m.inv_count_number({ number: c.number }),
      sub: (c) =>
        c.blind ? m.inv_count_type_blind({ type: countTypeLabel(c.type) }) : countTypeLabel(c.type),
      def: { size: 200 },
    }),
    textColumn<StockCountSummary>({
      id: 'scope',
      header: m.inv_scope(),
      value: (c) => scopeOf(c),
      sub: (c) => m.inv_ui_started_by({ date: day(c.startedAt), name: c.startedBy }),
    }),
    {
      id: 'status',
      header: m.inv_status(),
      meta: { label: m.inv_status() },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    countColumn<StockCountSummary>({
      id: 'outside',
      header: m.inv_outside(),
      count: (c) => c.outsideCount,
      tone: (c) => ((c.outsideCount ?? 0) > 0 ? 'warning' : 'default'),
    }),
    ...(access?.seeCost && p
      ? [
          moneyColumn<StockCountSummary>({
            id: 'variance',
            header: m.inv_tab_variance(),
            amount: (c) => c.varianceValue ?? null,
            currency: () => p!.currency,
          }),
        ]
      : []),
  ]);

  const model = createDataTable<StockCountSummary>({
    get data() {
      return counts.data?.counts ?? [];
    },
    get rowCount() {
      return counts.data?.total ?? 0;
    },
    get columns() {
      return columns;
    },
    getRowId: (c) => c.id,
    mode: 'server',
    features: { pagination: { pageSizes: [25, 50, 100] } },
    state: {
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: (next) => {
      const search = tableStateToSearchParams(next, URL_STATE, page.url.searchParams);
      void goto(`?${search}`, { keepFocus: true, noScroll: true });
    },
  });
  const tableStatus = $derived(
    section.status === 'loading'
      ? 'loading'
      : section.status === 'empty'
        ? 'empty'
        : section.status === 'data'
          ? 'data'
          : 'error',
  );
  const errorMessage = $derived('error' in section ? section.error.message : undefined);
</script>

{#snippet statusCell(c: StockCountSummary)}
  {#if c.status === 'posted'}
    <Cell value={countStatusLabel(c.status)} sub={c.postedAt ? day(c.postedAt) : null} />
  {:else if c.status === 'cancelled'}
    <Cell quiet value={countStatusLabel(c.status)} />
  {:else}
    <span class="flex flex-col items-start gap-1">
      <Badge tone={STATUS_TONE[c.status] ?? 'neutral'}>{countStatusLabel(c.status)}</Badge>
      {#if c.status === 'counting'}
        <span class="text-xs text-muted-foreground tabular-nums"
          >{m.inv_count_of({ counted: c.countedCount, total: c.lineCount })}</span
        >
      {/if}
    </span>
  {/if}
{/snippet}

<svelte:head
  ><title>{m.inv_tab_counts()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.counts}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_counts()} description={m.inv_counts_lead_short()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="counts" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_counts_forbidden_title()}
      forbiddenBody={m.inv_counts_forbidden_body({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_counts()} description={m.inv_counts_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="counts" />{/snippet}
      {#snippet actions()}
        {#if access.startCount && !firstRun}
          <Button onclick={() => (starting = true)} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_start_count()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    <DataTable
      {model}
      label={m.inv_stock_counts()}
      status={tableStatus}
      {errorMessage}
      onRetry={() => counts.refetch()}
      retrying={counts.isFetching}
      rowHref={(c) => `${p.tenant}/inventory/counts/${c.id}`}
      rowLabel={(c) => m.inv_count_number({ number: c.number })}
      stickyFirstColumn
      skeletonRows={6}
    >
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="inventory"
          title={m.inv_counts_empty_title()}
          description={m.inv_counts_empty_desc()}
          action={access.startCount
            ? { label: m.inv_start_count(), icon: 'plus', onclick: () => (starting = true) }
            : null}
        />
      {/snippet}
    </DataTable>
  </div>

  {#if access.startCount}
    {#if !firstRun}
      <div
        class="fixed inset-x-0 bottom-[var(--shell-bottom-inset,0px)] z-20 border-t bg-background px-4 py-3 sm:hidden"
      >
        <Button class="w-full" size="touch" onclick={() => (starting = true)}
          ><Icon name="plus" size={16} />{m.inv_start_count()}</Button
        >
      </div>
    {/if}
    <StartCountDialog
      bind:open={starting}
      businessId={p.businessId}
      tenant={p.tenant}
      {client}
      blindDefault={settings.data?.blindCountsForStaff ?? true}
    />
  {/if}
{/if}

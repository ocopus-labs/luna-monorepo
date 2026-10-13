<script lang="ts">
  import {
    daysLeftLabel,
    exportInventoryCsv,
    fetchInventoryList,
    fetchInventoryStats,
    toPresentedError,
    formatMoney,
    formatQuantity,
    dateKey,
    inventoryKeys,
    signedMoneyLabel,
    unitCostLabel,
    type InventoryListFilters,
    type StockTab,
  } from '@ocopus/client-core';
  import { toSectionState } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    INVENTORY_KIND_LABELS,
    INVENTORY_KINDS,
    type InventoryKind,
  } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    EmptyState,
    FigureStrip,
    Icon,
    Input,
    PageTabs,
    Select,
    Skeleton,
    Tooltip,
    cn,
    toast,
    type Figure,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    CATEGORY_LABELS,
    CATEGORY_OPTIONS,
    categoryLabel,
    kindLabel,
    stockStatus,
  } from '$lib/inventory/format';
  import StockSheet from '$lib/inventory/StockSheet.svelte';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Stock (inventory-brief §5.1): the server's figure strip, status tabs,
   * category / kind / search filters in the URL, and the stock table (two-line
   * rows on a phone). A row opens the item sheet (`?item=`); Add item opens
   * the form in it (`?new=1`). Costs only for the roles that see them (D19):
   * the server leaves them out for STAFF. The strip and the list are separate
   * sections, each with its own loading and error state.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();

  const PAGE_SIZE = 25;
  const TABS: readonly StockTab[] = ['low_stock', 'out_of_stock', 'count_needed'];
  const params = $derived(page.url.searchParams);
  const status = $derived(
    (TABS as readonly string[]).includes(params.get('status') ?? '')
      ? (params.get('status') as StockTab)
      : undefined,
  );
  const category = $derived(
    CATEGORY_LABELS[params.get('category') ?? ''] ? params.get('category')! : undefined,
  );
  const kind = $derived(
    (INVENTORY_KINDS as readonly string[]).includes(params.get('kind') ?? '')
      ? (params.get('kind') as InventoryKind)
      : undefined,
  );
  const q = $derived(params.get('q')?.trim() || undefined);
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const openId = $derived(params.get('item'));
  const creating = $derived(params.get('new') === '1' && !!access?.manage);

  const filters = $derived<InventoryListFilters>({
    status,
    category,
    kind,
    q,
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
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

  // Each query in its own Section (00 §6.1): a 403 or feature-off reads as
  // such, and a failure here never looks like "no stock".
  const statsSection = $derived(toSectionState(stats, { isEmpty: () => false }));
  const listSection = $derived(toSectionState(list, { isEmpty: (d) => d.items.length === 0 }));
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );

  function setParams(next: Record<string, string | null>, resetPage = true) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    if (resetPage && !('page' in next)) url.searchParams.delete('page');
    const sheet = 'item' in next || 'new' in next;
    void goto(`${url.pathname}${url.search}`, {
      replaceState: !sheet,
      keepFocus: true,
      noScroll: true,
    });
  }

  // Search: typed locally, pushed to the URL after a pause.
  let search = $state(page.url.searchParams.get('q') ?? '');
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  function onSearch(value: string) {
    search = value;
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => setParams({ q: value.trim() || null }), 300);
  }
  $effect(() => () => {
    if (searchTimer) clearTimeout(searchTimer);
  });

  // ── Figures (server aggregates) ───────────────────────────────────────
  const s = $derived(stats.data);
  const lead = $derived<Figure>(
    access?.seeCost
      ? {
          id: 'value',
          label: 'Stock value',
          title: 'On hand × average cost, items with stock.',
          value: s?.stockValue !== undefined ? formatMoney(s.stockValue, p!.currency) : null,
          hint: s ? `${s.activeItems} items` : null,
        }
      : {
          id: 'items',
          label: 'Items',
          value: s ? String(s.activeItems) : null,
          hint: s ? 'in stock list' : null,
        },
  );
  const figures = $derived<Figure[]>([
    {
      id: 'low',
      label: 'Low',
      value: s ? String(s.lowStockCount) : null,
      tone: s && s.lowStockCount > 0 ? 'warning' : 'default',
    },
    {
      id: 'out',
      label: 'Out',
      value: s ? String(s.outOfStockCount) : null,
      tone: s && s.outOfStockCount > 0 ? 'destructive' : 'default',
    },
    {
      id: 'count',
      label: 'Count needed',
      title: 'Negative on hand: sales used more than the last count.',
      value: s ? String(s.countNeededCount) : null,
      tone: s && s.countNeededCount > 0 ? 'destructive' : 'default',
    },
    {
      id: 'stale',
      label: 'Not counted',
      value: s ? String(s.notCountedCount) : null,
      hint: 'in 14 days',
    },
  ]);

  const tabHref = (st: string | null) => {
    const url = new URL(page.url);
    url.searchParams.delete('page');
    url.searchParams.delete('item');
    if (st) url.searchParams.set('status', st);
    else url.searchParams.delete('status');
    return `${url.pathname}${url.search}`;
  };
  const tabs = $derived([
    { href: tabHref(null), label: 'All', count: s?.activeItems ?? null, current: !status },
    {
      href: tabHref('low_stock'),
      label: 'Low',
      count: s?.lowStockCount ?? null,
      current: status === 'low_stock',
    },
    {
      href: tabHref('out_of_stock'),
      label: 'Out',
      count: s?.outOfStockCount ?? null,
      current: status === 'out_of_stock',
    },
    {
      href: tabHref('count_needed'),
      label: 'Count needed',
      count: s?.countNeededCount ?? null,
      current: status === 'count_needed',
      attention: (s?.countNeededCount ?? 0) > 0,
    },
  ]);
  const categoryOptions = [{ value: '', label: 'All categories' }, ...CATEGORY_OPTIONS];
  const kindOptions = [
    { value: '', label: 'All kinds' },
    ...INVENTORY_KINDS.map((k) => ({ value: k, label: INVENTORY_KIND_LABELS[k].label })),
  ];
  const total = $derived(list.data?.total ?? 0);
  const firstRow = $derived(total === 0 ? 0 : (pageNo - 1) * PAGE_SIZE + 1);
  const lastRow = $derived(Math.min(total, pageNo * PAGE_SIZE));
  const filtered = $derived(!!(status || category || kind || q));
  let exporting = $state(false);
  async function exportCsv() {
    if (!p || exporting) return;
    exporting = true;
    try {
      const blob = await exportInventoryCsv(client, p.businessId, { category, status, kind, q });
      const name = `inventory-${dateKey(Date.now(), { timeZone: p.timezone })}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.append(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('Export ready', { description: name });
    } catch (e) {
      // 413 EXPORT_TOO_LARGE carries its own words ("Export by category").
      toast.error('Couldn’t export stock', { description: toPresentedError(e).message });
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
  const qty = (base: string, b: string, d: string) => formatQuantity(base, b, d);
</script>

<svelte:head><title>Inventory{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-1 pb-2">
    <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
      Inventory
    </h1>
  </div>
  {#if access.reason === 'plan'}
    <PlanLockedNotice
      feature="inventory"
      tenant={p.tenant}
      owner={access.canEnableFeature}
      body="Track stock, cost your dishes and stop selling what has run out."
    />
  {:else if access.reason === 'feature_disabled' || access.reason === 'feature_unavailable_for_type'}
    <StateNotice
      icon="lock"
      title="Inventory is turned off"
      body={access.canEnableFeature
        ? 'Turn on Inventory in Settings → Features to track stock, cost your dishes and stop selling what has run out.'
        : 'An owner can turn on Inventory in Settings → Features.'}
      href={access.canEnableFeature ? `${p.tenant}/settings/features` : null}
      action="Open Features"
    />
  {:else}
    <StateNotice
      icon="forbidden"
      title="You can’t open Inventory"
      body="Your role in {p.businessName} doesn’t include stock. Ask an owner if you need it."
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <InventoryHeader
      page={p}
      {access}
      current="stock"
      lead="What’s on the shelf, and what the menu takes from it."
    >
      {#snippet actions()}
        {#if access.exportCsv}
          <Button variant="outline" class="max-sm:hidden" disabled={exporting} onclick={exportCsv}
            ><Icon name="download" size={16} />{exporting ? 'Exporting…' : 'Export'}</Button
          >
        {/if}
        {#if access.manage}
          <Button onclick={() => setParams({ new: '1', item: null }, false)} class="max-sm:hidden"
            ><Icon name="plus" size={16} />Add item</Button
          >
        {/if}
      {/snippet}
    </InventoryHeader>

    {#if access.graceReadOnly}
      <p class="text-sm text-warning-soft-foreground">
        Extras are read-only during the plan grace period. Stock keeps its numbers; changes wait.
      </p>
    {/if}

    <!-- Figures (own section: a failure here keeps the list) -->
    <SectionView
      state={statsSection}
      noun="the figures"
      featureLabel="Inventory"
      {featureHref}
      onRetry={() => stats.refetch()}
      retrying={stats.isFetching}
    >
      {#snippet loading()}<FigureStrip label="Stock" loading {lead} {figures} />{/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data()}<FigureStrip label="Stock" loading={false} {lead} {figures} />{/snippet}
    </SectionView>

    <section aria-labelledby="list-h" class="flex flex-col gap-3">
      <h2 id="list-h" class="sr-only">Stock items</h2>
      <div class="flex flex-col gap-3">
        <div class="border-b"><PageTabs label="Stock status" {tabs} /></div>
        <div class="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <Input
            type="search"
            value={search}
            oninput={(e) => onSearch(e.currentTarget.value)}
            placeholder="Search name, SKU, barcode"
            aria-label="Search stock"
            class="col-span-2 sm:w-60"
          />
          <Select
            value={category ?? ''}
            options={categoryOptions}
            onValueChange={(v) => setParams({ category: v || null })}
            aria-label={category ? `Category: ${categoryLabel(category)}` : 'All categories'}
            class="sm:w-44"
          />
          <Select
            value={kind ?? ''}
            options={kindOptions}
            onValueChange={(v) => setParams({ kind: v || null })}
            aria-label={kind ? `Kind: ${kindLabel(kind)}` : 'All kinds'}
            class="sm:w-36"
          />
        </div>
      </div>

      <SectionView
        state={listSection}
        noun="stock"
        featureLabel="Inventory"
        {featureHref}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
      >
        {#snippet loading()}
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}
              <div class="flex items-center gap-4 py-3.5">
                <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24 max-xl:hidden" /><Skeleton
                  class="ml-auto h-4 w-16"
                /><Skeleton class="h-4 w-14 max-md:hidden" /><Skeleton
                  class="h-5 w-20 rounded-full"
                />
              </div>
            {/each}
          </div>
        {/snippet}
        {#snippet empty()}
          {#if filtered}
            <EmptyState
              icon="inventory"
              align="start"
              title="Nothing matches"
              description="Try another tab or clear the filters."
            >
              {#snippet actions()}
                <Button
                  variant="outline"
                  onclick={() => (
                    (search = ''),
                    setParams({ status: null, category: null, kind: null, q: null })
                  )}>Clear filters</Button
                >
              {/snippet}
            </EmptyState>
          {:else}
            <EmptyState
              icon="inventory"
              align="start"
              title="No stock items yet"
              description="Add what you buy and use: flour by the bag, paneer by the kg, cans by the case. Recipes on your dishes then take from it."
            >
              {#snippet actions()}
                {#if access.manage}<Button onclick={() => setParams({ new: '1' }, false)}
                    ><Icon name="plus" size={16} />Add item</Button
                  >{/if}
              {/snippet}
            </EmptyState>
          {/if}
        {/snippet}
        {#snippet data(d)}
          {#if access.managePurchasing && reorderIds.length > 0}
            <div
              class="flex flex-wrap items-center justify-between gap-3 border-b pb-3 text-sm text-muted-foreground"
            >
              <span
                >{reorderIds.length} item{reorderIds.length === 1 ? '' : 's'} on this page{status ===
                'out_of_stock'
                  ? ' are out'
                  : ' are low'}.</span
              >
              <Button
                variant="outline"
                size="sm"
                href="{p.tenant}/inventory/purchase-orders/new?items={reorderIds.join(',')}"
                ><Icon name="cart" size={16} />Add to a PO</Button
              >
            </div>
          {/if}
          <div class="overflow-x-auto max-md:hidden">
            <table
              class={cn('w-full border-collapse text-[0.875rem]', list.isFetching && 'opacity-70')}
            >
              <caption class="sr-only">Stock items</caption>
              <thead>
                <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                  <th scope="col" class="py-2 pr-3 font-medium">Name</th>
                  <th scope="col" class="py-2 pr-3 font-medium max-xl:hidden">Category</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">On hand</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Low below</th>
                  <th scope="col" class="py-2 pr-3 text-right font-medium">Days left</th>
                  {#if access.seeCost}
                    <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                      >Avg cost</th
                    >
                    <th scope="col" class="py-2 pr-3 text-right font-medium max-xl:hidden">Value</th
                    >
                  {/if}
                  <th scope="col" class="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody class="divide-y">
                {#each d.items as row (row.id)}
                  {@const st = stockStatus(row.status, row.trackStock)}
                  <tr
                    class={cn(
                      'transition-colors hover:bg-muted/50',
                      openId === row.id && 'bg-muted/60',
                    )}
                  >
                    <td class="py-1.5 pr-3">
                      <Button
                        variant="ghost"
                        class="h-auto min-h-11 flex-col items-start justify-center gap-0 px-2 py-1.5 text-left font-medium text-foreground"
                        onclick={() => setParams({ item: row.id, new: null }, false)}
                      >
                        <span>{row.name}</span>
                        <span class="text-xs font-normal text-muted-foreground">
                          {row.sku}{row.kind !== 'raw' ? ` · ${kindLabel(row.kind)}` : ''}
                        </span>
                      </Button>
                    </td>
                    <td class="py-3 pr-3 text-muted-foreground max-xl:hidden"
                      >{categoryLabel(row.category)}</td
                    >
                    <td class="py-3 pr-3 text-right font-medium text-foreground tabular-nums"
                      >{row.trackStock
                        ? qty(row.stockBase, row.baseUnit, row.displayUnit)
                        : '—'}</td
                    >
                    <td class="py-3 pr-3 text-right text-muted-foreground tabular-nums"
                      >{row.trackStock ? qty(row.parBase, row.baseUnit, row.displayUnit) : '—'}</td
                    >
                    <td class="py-3 pr-3 text-right text-muted-foreground tabular-nums"
                      >{daysLeftLabel(row.daysLeft)}</td
                    >
                    {#if access.seeCost}
                      <td
                        class="py-3 pr-3 text-right text-muted-foreground tabular-nums max-lg:hidden"
                        >{unitCostLabel(
                          row.avgCostBase,
                          row.displayUnit,
                          row.baseUnit,
                          p.currency,
                        )}</td
                      >
                      <td class="py-3 pr-3 text-right text-foreground tabular-nums max-xl:hidden"
                        >{row.value ? signedMoneyLabel(row.value, p.currency) : '—'}</td
                      >
                    {/if}
                    <td class="py-3">
                      {#if st.hint}
                        <Tooltip content={st.hint}>
                          {#snippet trigger(props)}<Button
                              {...props}
                              variant="ghost"
                              size="sm"
                              class="h-auto min-h-11 px-0 hover:bg-transparent"
                              aria-label="{st.label}: {st.hint}"
                              ><Badge tone={st.tone}>{st.label}</Badge></Button
                            >{/snippet}
                        </Tooltip>
                      {:else}
                        <Badge tone={st.tone}>{st.label}</Badge>
                      {/if}
                    </td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
          <ul class="divide-y border-y md:hidden" aria-label="Stock items">
            {#each d.items as row (row.id)}
              {@const st = stockStatus(row.status, row.trackStock)}
              <li>
                <Button
                  variant="ghost"
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                  onclick={() => setParams({ item: row.id, new: null }, false)}
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span
                      class="truncate text-[0.9375rem] font-medium text-foreground tabular-nums"
                    >
                      {row.name}{row.trackStock
                        ? ` · ${qty(row.stockBase, row.baseUnit, row.displayUnit)}`
                        : ''}
                    </span>
                    <Badge tone={st.tone} class="self-start">{st.label}</Badge>
                  </span>
                  <span class="shrink-0 text-right text-sm text-muted-foreground tabular-nums">
                    {daysLeftLabel(row.daysLeft)}{row.daysLeft ? ' left' : ''}
                  </span>
                </Button>
              </li>
            {/each}
          </ul>
          {#if total > PAGE_SIZE}
            <nav
              class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
              aria-label="Pages"
            >
              <span class="tabular-nums" role="status">{firstRow}–{lastRow} of {total}</span>
              <span class="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo <= 1}
                  onclick={() => setParams({ page: pageNo - 1 > 1 ? String(pageNo - 1) : null })}
                >
                  <Icon name="chevron-left" size={16} />Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={lastRow >= total}
                  onclick={() => setParams({ page: String(pageNo + 1) })}
                >
                  Next<Icon name="chevron-right" size={16} />
                </Button>
              </span>
            </nav>
          {/if}
        {/snippet}
      </SectionView>
    </section>
  </div>

  {#if access.manage}
    <div class="fixed inset-x-0 bottom-16 z-20 border-t bg-background px-4 py-3 sm:hidden">
      <Button class="w-full" onclick={() => setParams({ new: '1', item: null }, false)}
        ><Icon name="plus" size={16} />Add item</Button
      >
    </div>
  {/if}

  <StockSheet
    page={p}
    {access}
    {client}
    itemId={openId}
    {creating}
    onClose={() => setParams({ item: null, new: null }, false)}
    onCreated={(id) => setParams({ item: id, new: null }, false)}
  />
{/if}

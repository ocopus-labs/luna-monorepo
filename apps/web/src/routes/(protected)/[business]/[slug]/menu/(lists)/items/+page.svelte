<script lang="ts">
  import {
    fetchCatalogCategories,
    fetchCatalogItems,
    catalogKeys,
    fetchRecipeSummary,
    formatMoney,
    inventoryKeys,
    toPresentedError,
    toSectionState,
    toggleItemAvailability,
    type CatalogItem,
    type CatalogItemPage,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    DataTable,
    Icon,
    Select,
    Switch,
    createDataTable,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    toast,
    type ColumnDef,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { catalogPage } from '$lib/catalog/access';
  import BulkActions from '$lib/catalog/BulkActions.svelte';
  import { applyItems } from '$lib/catalog/cache';
  import ItemThumb from '$lib/catalog/ItemThumb.svelte';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Items (PRD 08 §5.2) on the shared data table in server mode: search,
   * category and availability filters and paging run on the API and live in
   * the URL (CAT-FR-07), so reload and back/forward keep them. The selection
   * is keyed by item id and survives paging (CAT-FR-25/26). Items and
   * categories load separately (CAT-FR-06): a failed category list only
   * switches the category filter off.
   */
  let { data }: PageProps = $props();
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  // ── URL state ↔ API query ──────────────────────────────────────────────
  const URL_STATE: TableUrlOptions = {
    filters: { categoryId: 'select', isAvailable: 'boolean' },
    filterKeys: { categoryId: 'categoryId', isAvailable: 'status' },
    defaultPageSize: 50,
  };
  const view = $derived(searchParamsToTableState(page.url.searchParams, URL_STATE));
  const filterValue = (id: string) => view.columnFilters.find((f) => f.id === id)?.value;
  // Recipe coverage (inventory on, D16): a filter over the server summary.
  // It narrows one large page (the API's 200 maximum), so paging is off while it's set.
  const stock = $derived(catalog.stock);
  const recipeFilter = $derived(
    stock && ['has', 'none'].includes(page.url.searchParams.get('recipe') ?? '')
      ? (page.url.searchParams.get('recipe') as 'has' | 'none')
      : null,
  );
  const query = $derived.by(() => {
    const categoryId = filterValue('categoryId');
    const isAvailable = filterValue('isAvailable');
    const q = access.search ? (view.globalFilter ?? '').trim() : '';
    return {
      limit: recipeFilter ? 200 : view.pagination.pageSize,
      offset: recipeFilter ? 0 : view.pagination.pageIndex * view.pagination.pageSize,
      ...(typeof categoryId === 'string' && categoryId ? { categoryId } : {}),
      ...(q ? { q } : {}),
      ...(typeof isAvailable === 'boolean' ? { isAvailable } : {}),
    };
  });

  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
  }));
  const items = createQuery(() => ({
    queryKey: catalogKeys.items(businessId, query),
    queryFn: () => fetchCatalogItems(client, businessId, query),
    placeholderData: (previous: CatalogItemPage | undefined) => previous,
  }));

  const summary = createQuery(() => ({
    queryKey: inventoryKeys.recipeSummary(businessId),
    queryFn: () => fetchRecipeSummary(client, businessId),
    enabled: !!stock,
  }));
  const coverage = $derived(new Map((summary.data ?? []).map((r) => [r.menuItemId, r] as const)));
  const shown = $derived.by(() => {
    const all = (items.data?.items ?? []) as CatalogItem[];
    if (!recipeFilter) return all;
    // A filter that couldn't be checked claims no match (never the whole list).
    if (!summary.data) return [];
    return all.filter((i) => (coverage.get(i.id)?.hasRecipe ?? false) === (recipeFilter === 'has'));
  });
  function setRecipeFilter(v: string) {
    const url = new URL(page.url);
    if (v) url.searchParams.set('recipe', v);
    else url.searchParams.delete('recipe');
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      keepFocus: true,
      noScroll: true,
      replaceState: true,
    });
  }

  const categoryName = $derived(
    new Map((categories.data ?? []).map((c) => [c.id, c.name] as const)),
  );
  const noCategories = $derived(categories.isSuccess && categories.data.length === 0);
  const section = $derived(
    toSectionState(items, { isEmpty: (p: CatalogItemPage) => p.items.length === 0 }),
  );
  const photos = $derived((items.data?.items ?? []).some((i) => i.image));

  // ── Columns: cells are snippets, filters come from the column meta ─────
  const selectable = $derived(access.bulkAvailability || access.bulkPrice);
  // Options are a getter, so the category filter exists before categories load.
  // Read once: the inventory flags come from the layout and don't change here.
  const showFoodCost = untrack(() => !!catalog.stock?.seeCost);
  const columns: ColumnDef<CatalogItem>[] = [
    {
      id: 'name',
      accessorKey: 'name',
      header: 'Item',
      meta: { primary: true, label: 'Item' },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'categoryId',
      accessorKey: 'categoryId',
      header: 'Category',
      meta: {
        label: 'Category',
        // Below lg the category sits under the item name instead.
        headerClass: 'max-lg:hidden',
        cellClass: 'max-lg:hidden text-muted-foreground',
        filter: {
          type: 'select' as const,
          allLabel: 'All categories',
          get options() {
            return (categories.data ?? []).map((c) => ({ value: c.id, label: c.name }));
          },
        },
        exportValue: (i: CatalogItem) => categoryName.get(i.categoryId) ?? '',
      },
      cell: ({ row }) => categoryName.get(row.original.categoryId) ?? '—',
    },
    {
      id: 'price',
      accessorKey: 'price',
      header: 'Price',
      meta: { numeric: true, label: 'Price', exportValue: (i: CatalogItem) => i.price },
      cell: ({ row }) => formatMoney(row.original.price, catalog.currency),
    },
    ...(showFoodCost
      ? [
          {
            id: 'foodCost',
            header: 'Food cost',
            meta: {
              numeric: true,
              label: 'Food cost',
              headerClass: 'max-md:hidden',
              cellClass: 'max-md:hidden',
              exportValue: (i: CatalogItem) => coverage.get(i.id)?.foodCost ?? '',
            },
            cell: ({ row }) => renderSnippet(foodCostCell, row.original),
          } satisfies ColumnDef<CatalogItem>,
        ]
      : []),
    {
      id: 'isAvailable',
      accessorKey: 'isAvailable',
      header: 'Available',
      meta: {
        label: 'Available',
        align: 'end',
        filter: {
          type: 'boolean',
          anyLabel: 'Any availability',
          trueLabel: 'Available',
          falseLabel: 'Sold out',
        },
        exportValue: (i: CatalogItem) => (i.isAvailable ? 'Available' : 'Sold out'),
      },
      cell: ({ row }) => renderSnippet(availabilityCell, row.original),
    },
  ];

  const model = createDataTable<CatalogItem>({
    get data() {
      return shown;
    },
    get rowCount() {
      return recipeFilter ? shown.length : (items.data?.total ?? 0);
    },
    columns,
    getRowId: (i) => i.id,
    mode: 'server',
    get features() {
      return {
        globalFilter: access.search ? { placeholder: 'Search items' } : false,
        columnFilters: true,
        pagination: { pageSizes: [25, 50, 100] },
        selection: selectable,
      };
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
      const params = tableStateToSearchParams(
        { ...next, pagination: reset ? { ...next.pagination, pageIndex: 0 } : next.pagination },
        URL_STATE,
        page.url.searchParams,
      );
      void goto(`?${params}`, { keepFocus: true, noScroll: true });
    },
  });

  // ── Availability (CAT-FR-24): optimistic, rolled back on failure ───────
  const toggling = new SvelteSet<string>();
  async function toggle(item: CatalogItem) {
    toggling.add(item.id);
    applyItems(queryClient, businessId, [{ ...item, isAvailable: !item.isAvailable }]);
    try {
      const saved = await toggleItemAvailability(client, businessId, item.id);
      applyItems(queryClient, businessId, [saved]);
      void queryClient.invalidateQueries({ queryKey: catalogKeys.menu(businessId) });
    } catch (failure) {
      applyItems(queryClient, businessId, [item]);
      toast.error(`Couldn't update ${item.name}`, {
        description: toPresentedError(failure).message,
      });
    } finally {
      toggling.delete(item.id);
    }
  }

  const status = $derived(
    section.status === 'loading'
      ? 'loading'
      : section.status === 'error'
        ? 'error'
        : section.status === 'empty'
          ? 'empty'
          : 'data',
  );
</script>

{#snippet nameCell(item: CatalogItem)}
  <span class="flex min-w-0 items-center gap-3">
    {#if photos}<ItemThumb name={item.name} src={item.image} />{/if}
    <span class="flex min-w-0 flex-col">
      <span class="flex min-w-0 items-center gap-1.5">
        <VegMark veg={item.isVegetarian} />
        <span class="truncate font-medium">{item.name}</span>
        {#if item.isCombo}<Badge tone="outline" class="h-5 px-1.5">Combo</Badge>{/if}
        {#if stock && summary.data && !coverage.get(item.id)?.hasRecipe}<Badge
            tone="neutral"
            class="h-5 px-1.5">No recipe</Badge
          >{/if}
      </span>
      <span class="truncate text-xs text-muted-foreground">
        <span class="lg:hidden">{categoryName.get(item.categoryId) ?? ''}</span>
        <span class="hidden lg:inline">{item.description ?? ''}</span>
      </span>
    </span>
  </span>
{/snippet}

{#snippet foodCostCell(item: CatalogItem)}
  {@const r = coverage.get(item.id)}
  {#if r?.foodCost}
    <span class="tabular-nums"
      >{formatMoney(r.foodCost, catalog.currency)}<span class="text-muted-foreground"
        >{r.foodCostPct ? ` · ${r.foodCostPct.replace(/\.0$/, '')} %` : ''}</span
      ></span
    >
  {:else}
    <span class="text-muted-foreground">—</span>
  {/if}
{/snippet}

{#snippet availabilityCell(item: CatalogItem)}
  {@const out = item.isAvailable && coverage.get(item.id)?.stockState === 'out'}
  {#if out}<Badge tone="warning" class="mr-2 align-middle">Out (stock)</Badge>{/if}
  {#if access.toggleAvailability}
    <span class="inline-flex items-center gap-2">
      {#if !item.isAvailable}
        <span class="hidden text-xs whitespace-nowrap text-muted-foreground xl:inline"
          >Sold out</span
        >
      {/if}
      <Switch
        aria-label="{item.name} available"
        checked={item.isAvailable}
        disabled={toggling.has(item.id)}
        onCheckedChange={() => toggle(item)}
      />
    </span>
  {:else if item.isAvailable}
    <span class="text-sm text-muted-foreground">Available</span>
  {:else}
    <Badge tone="warning">Sold out</Badge>
  {/if}
{/snippet}

<svelte:head><title>Items · Menu · {catalog.businessName}</title></svelte:head>

{#if categories.isError}
  <p class="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
    <Icon name="warning" class="text-warning" />
    Categories didn't load, so the category filter is off.
    <Button variant="link" size="sm" class="h-auto px-0" onclick={() => categories.refetch()}
      >Retry</Button
    >
  </p>
{/if}

{#if section.status === 'forbidden'}
  <StateNotice
    icon="forbidden"
    title="You can't see the items"
    body="Your role in this business doesn't include them. Ask an owner if you need access."
  />
{:else if section.status === 'feature-disabled' || section.status === 'plan-required'}
  <StateNotice icon="lock" title="Menu is turned off" body={section.error.message} />
{:else}
  <DataTable
    {model}
    label="Menu items"
    {status}
    errorMessage={section.status === 'error' ? section.error.message : undefined}
    onRetry={() => items.refetch()}
    retrying={items.isFetching}
    rowHref={(i) => `${catalog.base}/items/${i.id}`}
    rowLabel={(i) => i.name}
    stickyFirstColumn="mobile"
    skeletonRows={8}
  >
    {#snippet toolbarEnd()}
      {#if stock}
        <Select
          value={recipeFilter ?? ''}
          options={[
            { value: '', label: 'Recipe: Any' },
            { value: 'has', label: 'Has recipe' },
            { value: 'none', label: 'No recipe' },
          ]}
          onValueChange={setRecipeFilter}
          aria-label="Recipe"
          class="w-40"
        />
        {#if summary.isError}
          <Button variant="link" size="sm" onclick={() => summary.refetch()}
            >Recipe data didn’t load. Retry</Button
          >
        {:else if recipeFilter && (items.data?.total ?? 0) > 200}
          <span class="text-xs text-muted-foreground">Filtering the first 200 items</span>
        {/if}
      {/if}
      {#if access.editItems && !noCategories}
        {@const categoryId = filterValue('categoryId')}
        <Button
          href="{catalog.base}/items/new{typeof categoryId === 'string' && categoryId
            ? `?categoryId=${categoryId}`
            : ''}"
        >
          <Icon name="plus" /> Add item
        </Button>
      {/if}
    {/snippet}
    {#snippet selectionBar({ rows })}
      <BulkActions {catalog} selected={rows} />
    {/snippet}
    {#snippet empty()}
      {#if noCategories}
        {#if access.editCategories}
          <StateNotice
            icon="layers"
            title="Start with your categories"
            body="Items sit in categories such as Starters or Drinks; they're also the tabs on your POS. Add one, then add items to it."
            href="{catalog.base}/categories?new=1"
            action="Add a category"
          />
        {:else}
          <StateNotice
            icon="menu"
            title="No menu yet"
            body="Nothing has been added yet. A manager or owner builds the menu."
          />
        {/if}
      {:else if access.editItems}
        <StateNotice
          icon="menu"
          title="Add your first item"
          body="Give it a name, a price and a category. It shows on your POS as soon as you save."
          href="{catalog.base}/items/new"
          action="Add item"
        />
      {:else}
        <StateNotice
          icon="menu"
          title="No items yet"
          body="A manager or owner adds items to the menu."
        />
      {/if}
    {/snippet}
  </DataTable>
{/if}

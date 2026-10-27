<script lang="ts">
  import {
    brandOverrideKeys,
    fetchOutletBrandCatalog,
    invalidateCatalog,
    setBrandOverride,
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
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * Items (PRD 08 §5.2) on the shared data table in server mode: search,
   * category and availability filters and paging run on the API and live in
   * the URL (CAT-FR-07), so reload and back/forward keep them. The selection
   * is keyed by item id and survives paging (CAT-FR-25/26). Items and
   * categories load separately (CAT-FR-06): a failed category list only
   * switches the category filter off.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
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

  // RX-40: the brand's items here carry a "Brand item" chip; their
  // availability is this outlet's override, and the brand items it hid are
  // listed under the table so they can come back.
  const brand = createQuery(() => ({
    queryKey: brandOverrideKeys.brand(businessId),
    queryFn: () => fetchOutletBrandCatalog(client, businessId),
  }));
  const brandIds = $derived(new Set(brand.data?.itemIds ?? []));
  let unhiding = $state<string | null>(null);
  async function unhide(id: string, name: string) {
    unhiding = id;
    try {
      await setBrandOverride(client, businessId, 'item', id, { hidden: false });
      await invalidateCatalog(queryClient, businessId);
      toast.success(m.catalog_brand_unhidden({ name }));
    } catch (failure) {
      toast.error(m.catalog_brand_unhide_failed({ name }), {
        description: toPresentedError(failure).message,
      });
    } finally {
      unhiding = null;
    }
  }

  // ── Columns: cells are snippets, filters come from the column meta ─────
  const selectable = $derived(access.bulkAvailability || access.bulkPrice);
  // Options are a getter, so the category filter exists before categories load.
  // Read once: the inventory flags come from the layout and don't change here.
  const showFoodCost = untrack(() => !!catalog.stock?.seeCost);
  const columns = $derived<ColumnDef<CatalogItem>[]>([
    {
      id: 'name',
      accessorKey: 'name',
      header: m.catalog_col_item(),
      meta: { primary: true, label: m.catalog_col_item() },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'categoryId',
      accessorKey: 'categoryId',
      header: m.catalog_col_category(),
      meta: {
        label: m.catalog_col_category(),
        // Below lg the category sits under the item name instead.
        headerClass: 'max-lg:hidden',
        cellClass: 'max-lg:hidden text-muted-foreground',
        filter: {
          type: 'select' as const,
          allLabel: m.catalog_all_categories(),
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
      header: m.catalog_price(),
      meta: { numeric: true, label: m.catalog_price(), exportValue: (i: CatalogItem) => i.price },
      cell: ({ row }) => formatMoney(row.original.price, catalog.currency),
    },
    ...(showFoodCost
      ? [
          {
            id: 'foodCost',
            header: m.catalog_food_cost(),
            meta: {
              numeric: true,
              label: m.catalog_food_cost(),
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
      header: m.catalog_available(),
      meta: {
        label: m.catalog_available(),
        align: 'end',
        filter: {
          type: 'boolean',
          anyLabel: m.catalog_any_availability(),
          trueLabel: m.catalog_available(),
          falseLabel: m.catalog_sold_out(),
        },
        exportValue: (i: CatalogItem) =>
          i.isAvailable ? m.catalog_available() : m.catalog_sold_out(),
      },
      cell: ({ row }) => renderSnippet(availabilityCell, row.original),
    },
  ]);

  const model = createDataTable<CatalogItem>({
    get data() {
      return shown;
    },
    get rowCount() {
      return recipeFilter ? shown.length : (items.data?.total ?? 0);
    },
    get columns() {
      return columns;
    },
    getRowId: (i) => i.id,
    mode: 'server',
    get features() {
      return {
        globalFilter: access.search ? { placeholder: m.catalog_search_items() } : false,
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
      if (brandIds.has(item.id)) {
        // A brand item's availability is this outlet's override (RX-40).
        await setBrandOverride(client, businessId, 'item', item.id, {
          isAvailable: item.isAvailable ? false : null,
        });
        await invalidateCatalog(queryClient, businessId);
        return;
      }
      const saved = await toggleItemAvailability(client, businessId, item.id);
      applyItems(queryClient, businessId, [saved]);
      void queryClient.invalidateQueries({ queryKey: catalogKeys.menu(businessId) });
    } catch (failure) {
      applyItems(queryClient, businessId, [item]);
      toast.error(m.catalog_toggle_failed({ name: item.name }), {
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
        {#if item.isCombo}<Badge tone="outline" class="h-5 px-1.5">{m.catalog_combo()}</Badge>{/if}
        {#if brandIds.has(item.id)}<Badge
            tone="info"
            class="h-5 px-1.5 max-sm:hidden"
            data-brand-chip>{m.catalog_brand_item()}</Badge
          >{/if}
        {#if stock && summary.data && !coverage.get(item.id)?.hasRecipe}<Badge
            tone="neutral"
            class="h-5 px-1.5">{m.catalog_no_recipe()}</Badge
          >{/if}
      </span>
      <span class="truncate text-xs text-muted-foreground">
        <span class="lg:hidden"
          >{categoryName.get(item.categoryId) ?? ''}{#if brandIds.has(item.id)}<span
              class="sm:hidden"
            >
              · {m.catalog_brand_item()}</span
            >{/if}</span
        >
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
  {#if out}<Badge tone="warning" class="mr-2 align-middle">{m.catalog_out_stock()}</Badge>{/if}
  {#if access.toggleAvailability && brand.isSuccess && (!brandIds.has(item.id) || access.editItems)}
    <span class="inline-flex items-center gap-2">
      {#if !item.isAvailable}
        <span class="hidden text-xs whitespace-nowrap text-muted-foreground xl:inline"
          >{m.catalog_sold_out()}</span
        >
      {/if}
      <Switch
        aria-label={m.catalog_item_available_aria({ name: item.name })}
        checked={item.isAvailable}
        disabled={toggling.has(item.id)}
        onCheckedChange={() => toggle(item)}
      />
    </span>
  {:else if item.isAvailable}
    <span class="text-sm text-muted-foreground">{m.catalog_available()}</span>
  {:else}
    <Badge tone="warning">{m.catalog_sold_out()}</Badge>
  {/if}
{/snippet}

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: m.catalog_tab_items(),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

{#if categories.isError}
  <p class="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
    <Icon name="warning" class="text-warning" />
    {m.catalog_cats_load_failed_inline()}
    <Button variant="link" size="sm" class="h-auto px-0" onclick={() => categories.refetch()}
      >{m.common_retry()}</Button
    >
  </p>
{/if}

{#if section.status === 'forbidden'}
  <StateNotice
    icon="forbidden"
    title={m.catalog_items_forbidden_title()}
    body={m.catalog_items_forbidden_body()}
  />
{:else if section.status === 'feature-disabled' || section.status === 'plan-required'}
  <StateNotice icon="lock" title={m.catalog_menu_off({ vertical })} body={section.error.message} />
{:else}
  <DataTable
    {model}
    label={m.catalog_menu_items({ vertical })}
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
            { value: '', label: m.catalog_recipe_any() },
            { value: 'has', label: m.catalog_has_recipe() },
            { value: 'none', label: m.catalog_no_recipe() },
          ]}
          onValueChange={setRecipeFilter}
          aria-label={m.catalog_rec_title({ vertical })}
          class="w-40"
        />
        {#if summary.isError}
          <Button variant="link" size="sm" onclick={() => summary.refetch()}
            >{m.catalog_recipe_failed_retry()}</Button
          >
        {:else if recipeFilter && (items.data?.total ?? 0) > 200}
          <span class="text-xs text-muted-foreground">{m.catalog_filtering_first()}</span>
        {/if}
      {/if}
      {#if access.editItems && !noCategories}
        {@const categoryId = filterValue('categoryId')}
        <Button
          href="{catalog.base}/items/new{typeof categoryId === 'string' && categoryId
            ? `?categoryId=${categoryId}`
            : ''}"
        >
          <Icon name="plus" />
          {m.catalog_add_item()}
        </Button>
      {/if}
    {/snippet}
    {#snippet selectionBar({ rows })}
      <!-- RX-40: bulk writes are the outlet's own items; a brand item is overridden on its page. -->
      <BulkActions {catalog} selected={rows.filter((r) => !brandIds.has(r.id))} />
    {/snippet}
    {#snippet empty()}
      {#if noCategories}
        {#if access.editCategories}
          <StateNotice
            icon="layers"
            title={m.catalog_start_categories_title()}
            body={m.catalog_start_categories_body({ vertical: vertical })}
            href="{catalog.base}/categories?new=1"
            action={m.catalog_add_a_category()}
          />
        {:else}
          <StateNotice
            icon="menu"
            title={m.catalog_no_menu_title({ vertical })}
            body={m.catalog_no_menu_body({ vertical })}
          />
        {/if}
      {:else if access.editItems}
        <StateNotice
          icon="menu"
          title={m.catalog_first_item_title()}
          body={m.catalog_first_item_body()}
          href="{catalog.base}/items/new"
          action={m.catalog_add_item()}
        />
      {:else}
        <StateNotice
          icon="menu"
          title={m.catalog_no_items_title()}
          body={m.catalog_no_items_body({ vertical })}
        />
      {/if}
    {/snippet}
  </DataTable>
  {#if brand.data && brand.data.hidden.length > 0}
    <section class="mt-8 flex flex-col gap-3" aria-labelledby="brand-hidden-title">
      <div class="flex flex-col gap-0.5">
        <h2 id="brand-hidden-title" class="text-sm font-semibold text-foreground">
          {m.catalog_brand_hidden_title({ count: String(brand.data.hidden.length) })}
        </h2>
        <p class="text-sm text-muted-foreground">
          {m.catalog_brand_hidden_desc({ brand: brand.data.brandName })}
        </p>
      </div>
      <ul class="flex flex-col divide-y border-y">
        {#each brand.data.hidden as h (h.id)}
          <li class="flex min-h-12 items-center gap-3 py-2">
            <span class="min-w-0 flex-1 truncate text-sm text-foreground">{h.name}</span>
            {#if access.editItems}
              <Button
                size="sm"
                variant="ghost"
                loading={unhiding === h.id}
                disabled={unhiding !== null}
                onclick={() => unhide(h.id, h.name)}
                aria-label={m.catalog_brand_unhide_named({ name: h.name })}
                >{m.catalog_brand_unhide()}</Button
              >
            {/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
{/if}

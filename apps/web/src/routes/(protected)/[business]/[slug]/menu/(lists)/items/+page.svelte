<script lang="ts">
  import {
    brandOverrideKeys,
    catalogKeys,
    deleteCatalogItem,
    fetchCatalogCategories,
    fetchBrands,
    fetchCatalogItems,
    fetchItemStockSummary,
    fetchOutletBrandCatalog,
    fetchRecipeSummary,
    invalidateCatalog,
    inventoryKeys,
    isBrandOwner,
    MAX_SHARE_ITEMS,
    queryKeys,
    priceTagRows,
    setBrandOverride,
    toPresentedError,
    toSectionState,
    toggleItemAvailability,
    type CatalogItem,
    type CatalogItemPage,
    type ItemQuery,
    type ItemStockSummary,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    Cell,
    ConfirmDialog,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    Select,
    actionsColumn,
    cellMoneyText,
    countText,
    createDataTable,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    toast,
    type ColumnDef,
    type DataTableModel,
    type RowAction,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { catalogItemNeedsPrice, offersStarterLibrary } from '@ocopus/domain/browser';
  import { noun } from '@ocopus/i18n/nouns';
  import { m } from '@ocopus/i18n/messages';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { catalogPage, readOnlyReason } from '$lib/catalog/access';
  import BulkActions from '$lib/catalog/BulkActions.svelte';
  import CatalogTabs from '$lib/catalog/CatalogTabs.svelte';
  import { applyItems } from '$lib/catalog/cache';
  import ItemThumb from '$lib/catalog/ItemThumb.svelte';
  import ScanToAdd from '$lib/catalog/ScanToAdd.svelte';
  import ShareItemsDialog from '$lib/catalog/ShareItemsDialog.svelte';
  import { priceRangeText, stockText } from '$lib/catalog/list-figures';
  import { VegMark } from '@ocopus/ui';
  import { businessVertical } from '$lib/i18n/vertical';
  import PrintTagsDialog from '$lib/labels/PrintTagsDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Products (UI-4b, the approved List reference): the shared `DataTable` in
   * server mode (search, category, view and paging on the API, in the URL),
   * sticky name column, price as one value (a range across sizes), stock as
   * "81 pcs · 3 of 20 sold out" (`…/menu/stock-summary`, quantities only, so
   * STAFF and the accountant see it too), the till toggle and the rest in
   * the row menu, bulk actions in the toolbar bar, and the four empty kinds.
   * Restaurant-only parts (food cost, the recipe filter) never show in a
   * shop.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const retail = $derived(vertical === 'retail');

  // ── URL state ↔ API query ──────────────────────────────────────────────
  const URL_STATE: TableUrlOptions = {
    filters: { categoryId: 'select' },
    filterKeys: { categoryId: 'categoryId' },
    defaultPageSize: 25,
  };
  const VIEWS = ['all', 'out', 'hidden'] as const;
  type View = (typeof VIEWS)[number];
  const view = $derived(searchParamsToTableState(page.url.searchParams, URL_STATE));
  const shown = $derived<View>(
    (VIEWS as readonly string[]).includes(page.url.searchParams.get('view') ?? '')
      ? (page.url.searchParams.get('view') as View)
      : 'all',
  );
  const filterValue = (id: string) => view.columnFilters.find((f) => f.id === id)?.value;
  // Recipe coverage and food cost are a kitchen's (D16): restaurants with stock on only.
  const kitchen = $derived(!!catalog.stock && vertical === 'restaurant');
  const recipeFilter = $derived(
    kitchen && ['has', 'none'].includes(page.url.searchParams.get('recipe') ?? '')
      ? (page.url.searchParams.get('recipe') as 'has' | 'none')
      : null,
  );
  const search = $derived(access.search ? (view.globalFilter ?? '').trim() : '');
  const query = $derived.by<ItemQuery>(() => {
    const categoryId = filterValue('categoryId');
    return {
      limit: recipeFilter ? 200 : view.pagination.pageSize,
      offset: recipeFilter ? 0 : view.pagination.pageIndex * view.pagination.pageSize,
      ...(typeof categoryId === 'string' && categoryId ? { categoryId } : {}),
      ...(search ? { q: search } : {}),
      ...(shown === 'hidden' ? { isAvailable: false } : {}),
      ...(shown === 'out' ? { stock: 'out' as const } : {}),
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
  // The view counts ("Sold out 3", "Hidden 1"): one-row pages, business-wide.
  const outCount = createQuery(() => ({
    queryKey: catalogKeys.items(businessId, { limit: 1, offset: 0, stock: 'out' }),
    queryFn: () => fetchCatalogItems(client, businessId, { limit: 1, offset: 0, stock: 'out' }),
    enabled: !!catalog.stock,
  }));
  const hiddenCount = createQuery(() => ({
    queryKey: catalogKeys.items(businessId, { limit: 1, offset: 0, isAvailable: false }),
    queryFn: () =>
      fetchCatalogItems(client, businessId, { limit: 1, offset: 0, isAvailable: false }),
  }));

  const pageIds = $derived((items.data?.items ?? []).map((i) => i.id));
  const stock = createQuery(() => ({
    queryKey: catalogKeys.stockSummary(businessId, pageIds),
    queryFn: () => fetchItemStockSummary(client, businessId, pageIds),
    enabled: !!catalog.stock && pageIds.length > 0,
    placeholderData: (previous: ReadonlyMap<string, ItemStockSummary> | undefined) => previous,
  }));
  const stockOf = (id: string) => stock.data?.get(id) ?? null;
  const showStock = $derived(!!catalog.stock && (stock.data?.size ?? 0) > 0);

  const summary = createQuery(() => ({
    queryKey: inventoryKeys.recipeSummary(businessId),
    queryFn: () => fetchRecipeSummary(client, businessId),
    enabled: kitchen,
  }));
  const coverage = $derived(new Map((summary.data ?? []).map((r) => [r.menuItemId, r] as const)));
  const rows = $derived.by(() => {
    const all = (items.data?.items ?? []) as CatalogItem[];
    if (!recipeFilter) return all;
    // A filter that couldn't be checked claims no match (never the whole list).
    if (!summary.data) return [];
    return all.filter((i) => (coverage.get(i.id)?.hasRecipe ?? false) === (recipeFilter === 'has'));
  });
  function setParam(key: string, v: string | null) {
    const url = new URL(page.url);
    if (v) url.searchParams.set(key, v);
    else url.searchParams.delete(key);
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }

  const categoryName = $derived(
    new Map((categories.data ?? []).map((c) => [c.id, c.name] as const)),
  );
  const noCategories = $derived(categories.isSuccess && categories.data.length === 0);
  const section = $derived(
    toSectionState(items, { isEmpty: (p: CatalogItemPage) => p.items.length === 0 }),
  );
  const photos = $derived((items.data?.items ?? []).some((i) => i.image));
  const filtered = $derived(
    !!search || !!filterValue('categoryId') || shown !== 'all' || !!recipeFilter,
  );

  // RX-40: the brand's items here carry a "Brand item" tag; their
  // availability is this outlet's override, and the brand items it hid are
  // listed under the table so they can come back.
  const brand = createQuery(() => ({
    queryKey: brandOverrideKeys.brand(businessId),
    queryFn: () => fetchOutletBrandCatalog(client, businessId),
  }));
  const brandIds = $derived(new Set(brand.data?.itemIds ?? []));

  // ML-5: the brand's owner shares this location's own items with every
  // location (the dialog previews what is created and linked first). Only
  // for a location in a brand, and only for that brand's owners; the
  // server checks again.
  const franchiseId = $derived(data.outcome === 'ok' ? (data.context?.business.franchiseId ?? null) : null);
  const brands = createQuery(() => ({
    queryKey: queryKeys.account.brands(),
    queryFn: () => fetchBrands(client),
    enabled: !!franchiseId && access.editItems,
    staleTime: 5 * 60_000,
  }));
  const canShare = $derived(
    !!franchiseId &&
      access.editItems &&
      (brands.data ?? []).some((b) => b.id === franchiseId && isBrandOwner(b.role)),
  );
  let sharing = $state<string[]>([]);
  let shareOpen = $state(false);
  function share(ids: string[]) {
    sharing = ids;
    shareOpen = true;
  }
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

  // ── Row actions ────────────────────────────────────────────────────────
  async function toggle(item: CatalogItem) {
    applyItems(queryClient, businessId, [{ ...item, isAvailable: !item.isAvailable }]);
    try {
      if (brandIds.has(item.id)) {
        await setBrandOverride(client, businessId, 'item', item.id, {
          isAvailable: item.isAvailable ? false : null,
        });
      } else {
        applyItems(queryClient, businessId, [
          await toggleItemAvailability(client, businessId, item.id),
        ]);
      }
      await invalidateCatalog(queryClient, businessId);
      toast.success(
        item.isAvailable
          ? m.catalog_list_hidden_toast({ name: item.name })
          : m.catalog_list_shown_toast({ name: item.name }),
      );
    } catch (failure) {
      applyItems(queryClient, businessId, [item]);
      toast.error(m.catalog_toggle_failed({ name: item.name }), {
        description: toPresentedError(failure).message,
      });
    }
  }

  let tagging = $state<readonly CatalogItem[] | null>(null);
  let deleting = $state<CatalogItem | null>(null);
  let deleteBusy = $state(false);
  async function confirmDelete() {
    const item = deleting;
    if (!item) return;
    deleteBusy = true;
    try {
      await deleteCatalogItem(client, businessId, item.id);
      await invalidateCatalog(queryClient, businessId);
      toast.success(m.catalog_item_deleted_toast({ name: item.name }));
      deleting = null;
    } catch (failure) {
      toast.error(m.catalog_list_delete_failed({ name: item.name }), {
        description: toPresentedError(failure).message,
      });
    } finally {
      deleteBusy = false;
    }
  }

  // RX-71: an item that needs a price goes on the till by getting one, not by a toggle.
  const canToggle = (item: CatalogItem) =>
    access.toggleAvailability &&
    brand.isSuccess &&
    !catalogItemNeedsPrice(item) &&
    (!brandIds.has(item.id) || access.editItems);

  function actionsFor(item: CatalogItem): RowAction[] {
    const own = !brandIds.has(item.id);
    const list: RowAction[] = [];
    if (access.editItems)
      list.push({
        label: m.common_edit(),
        icon: 'edit',
        href: `${catalog.base}/items/${item.id}/edit`,
      });
    if (item.sku || item.barcode || item.variants.some((v) => v.sku || v.barcode))
      list.push({ label: m.catalog_tags_open(), icon: 'tag', onSelect: () => (tagging = [item]) });
    if (access.editItems && own)
      list.push({
        label: m.catalog_duplicate(),
        icon: 'copy',
        href: `${catalog.base}/items/new?from=${item.id}`,
      });
    if (canToggle(item))
      list.push({
        label: item.isAvailable ? m.catalog_list_hide_till() : m.catalog_list_show_till(),
        icon: item.isAvailable ? 'eye-off' : 'eye',
        onSelect: () => void toggle(item),
      });
    if (canShare && own)
      list.push({
        label: m.catalog_share_open(),
        icon: 'share',
        onSelect: () => share([item.id]),
      });
    if (access.editItems && own)
      list.push({
        label: m.catalog_delete_item(),
        icon: 'trash',
        variant: 'destructive',
        separatorBefore: true,
        onSelect: () => (deleting = item),
      });
    return list;
  }

  // ── Columns ────────────────────────────────────────────────────────────
  const selectable = $derived(access.bulkAvailability || access.bulkPrice);
  // Food cost is a column only when some item has one (no dead column of "—").
  const seeFoodCost = $derived(
    kitchen && !!catalog.stock?.seeCost && (summary.data ?? []).some((r) => !!r.foodCost),
  );
  const columns = $derived<ColumnDef<CatalogItem>[]>([
    {
      id: 'name',
      accessorKey: 'name',
      header: noun('catalogItem', vertical),
      size: 300,
      meta: { primary: true, label: noun('catalogItem', vertical) },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'categoryId',
      accessorKey: 'categoryId',
      header: m.catalog_col_category(),
      meta: {
        label: m.catalog_col_category(),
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
      cell: ({ row }) => categoryName.get(row.original.categoryId) ?? '',
    },
    {
      id: 'price',
      accessorKey: 'price',
      header: m.catalog_price(),
      meta: { numeric: true, label: m.catalog_price(), exportValue: (i: CatalogItem) => i.price },
      cell: ({ row }) => renderSnippet(priceCell, row.original),
    },
    ...(seeFoodCost
      ? [
          {
            id: 'foodCost',
            header: m.catalog_food_cost(),
            meta: {
              numeric: true,
              label: m.catalog_food_cost(),
              headerClass: 'max-xl:hidden',
              cellClass: 'max-xl:hidden',
              exportValue: (i: CatalogItem) => coverage.get(i.id)?.foodCost ?? '',
            },
            cell: ({ row }) => renderSnippet(foodCostCell, row.original),
          } satisfies ColumnDef<CatalogItem>,
        ]
      : []),
    ...(showStock
      ? [
          {
            id: 'stock',
            header: m.catalog_list_col_stock(),
            meta: {
              numeric: true,
              label: m.catalog_list_col_stock(),
              exportValue: (i: CatalogItem) => stockOf(i.id)?.onHand ?? '',
            },
            cell: ({ row }) => renderSnippet(stockCell, row.original),
          } satisfies ColumnDef<CatalogItem>,
        ]
      : []),
    actionsColumn<CatalogItem>({ label: (i) => i.name, actions: actionsFor }),
  ]);

  // Columns are read when a model is made, so a new set of columns (stock
  // once it loads, food cost, selection) makes a new model (as HqStockView).
  let made: { key: string; model: DataTableModel<CatalogItem> } | null = null;
  function modelFor(key: string, cols: ColumnDef<CatalogItem>[]): DataTableModel<CatalogItem> {
    if (made?.key === key) return made.model;
    made = { key, model: makeModel(cols) };
    return made.model;
  }
  const model = $derived(
    modelFor(`${showStock}|${seeFoodCost}|${selectable}|${kitchen}|${vertical}`, columns),
  );
  function makeModel(cols: ColumnDef<CatalogItem>[]) {
    return createDataTable<CatalogItem>({
      get data() {
        return rows;
      },
      get rowCount() {
        return recipeFilter ? rows.length : (items.data?.total ?? 0);
      },
      columns: cols,
      getRowId: (i) => i.id,
      mode: 'server',
      get features() {
        return {
          globalFilter: access.search
            ? { placeholder: m.catalog_list_search({ vertical }) }
            : (false as const),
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
  }

  function clearFilters() {
    const url = new URL(page.url);
    for (const k of ['q', 'categoryId', 'view', 'recipe', 'page']) url.searchParams.delete(k);
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }

  const status = $derived(
    section.status === 'loading'
      ? 'loading'
      : section.status === 'error'
        ? 'error'
        : section.status === 'empty' && !filtered
          ? 'empty'
          : 'data',
  );
  const total = $derived(items.data?.total ?? null);
  const variantsOnPage = $derived(
    (items.data?.items ?? []).reduce((n, i) => n + i.variants.length, 0),
  );
  const categoryLabel = $derived.by(() => {
    const id = filterValue('categoryId');
    return typeof id === 'string' ? (categoryName.get(id) ?? null) : null;
  });
  const noMatchTitle = $derived(
    search
      ? categoryLabel
        ? m.catalog_list_no_match_in({ vertical, q: search, category: categoryLabel })
        : m.catalog_list_no_match({ vertical, q: search })
      : shown === 'out'
        ? m.catalog_list_none_out({ vertical })
        : shown === 'hidden'
          ? m.catalog_list_none_hidden({ vertical })
          : m.catalog_list_no_match_filters({ vertical }),
  );
</script>

{#snippet nameCell(item: CatalogItem)}
  {@const variants = item.variants.length}
  {@const code = item.styleCode ?? item.sku ?? null}
  <span class="flex min-h-10 min-w-0 items-center gap-3">
    {#if photos}<ItemThumb name={item.name} src={item.image} />{/if}
    {#if !retail}<VegMark veg={item.isVegetarian} />{/if}
    <Cell
      strong
      value={item.name}
      tag={catalogItemNeedsPrice(item)
        ? m.catalog_starter_needs_price()
        : !item.isAvailable
          ? m.catalog_list_tag_hidden()
          : brandIds.has(item.id)
            ? m.catalog_brand_item()
            : kitchen && coverage.get(item.id)?.stockState === 'out'
              ? m.catalog_out_stock()
              : null}
      sub={[
        code,
        variants > 1 ? m.catalog_list_variants_count({ vertical, count: variants }) : null,
        item.isCombo ? m.catalog_combo() : null,
      ]
        .filter(Boolean)
        .join(' · ') || null}
    />
  </span>
{/snippet}

{#snippet priceCell(item: CatalogItem)}
  <Cell numeric value={priceRangeText(item, catalog.currency)} />
{/snippet}

{#snippet foodCostCell(item: CatalogItem)}
  {@const r = coverage.get(item.id)}
  <Cell
    numeric
    value={r?.foodCost ? (cellMoneyText(r.foodCost, catalog.currency)?.short ?? '—') : '—'}
    quiet={!r?.foodCost}
    sub={r?.foodCostPct ? `${r.foodCostPct.replace(/\.0$/, '')} %` : null}
  />
{/snippet}

{#snippet stockCell(item: CatalogItem)}
  {@const s = stockOf(item.id)}
  {#if !s}
    <Cell numeric value="—" quiet />
  {:else}
    {@const t = stockText(s, retail ? 'piece' : null)}
    <Cell numeric value={t.value} tone={t.out ? 'destructive' : 'default'} sub={t.sub} />
  {/if}
{/snippet}

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: noun('catalogItems', vertical),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

<div class="flex flex-col gap-6">
  <PageHeader
    title={noun('catalog', vertical)}
    description={readOnlyReason(access, vertical) ?? undefined}
  >
    {#snippet meta()}
      {#if total !== null && !filtered && total > 0}
        <span>{m.catalog_list_meta_count({ vertical, count: total, shown: countText(total) })}</span
        >
        {#if variantsOnPage > 0 && total <= rows.length}
          <span aria-hidden="true">·</span>
          <span>{m.catalog_list_variants_count({ vertical, count: variantsOnPage })}</span>
        {/if}
      {/if}
    {/snippet}
    {#snippet actions()}
      {#if access.editItems}
        <!-- RX-16: the outlet's spreadsheet import, on products. -->
        <Button variant="outline" href="{catalog.tenant}/settings/import?kind=items">
          <Icon name="upload" size={16} />
          {m.import_products_button()}
        </Button>
      {/if}
      {#if access.editItems && offersStarterLibrary( { type: catalog.businessType, currency: catalog.currency } )}
        <!-- RX-71: common items with HSN and GST filled in. -->
        <Button variant="outline" href="{catalog.base}/items/starter">
          <Icon name="template" size={16} />
          {m.catalog_starter_open()}
        </Button>
      {/if}
      {#if access.editItems && !noCategories}
        <ScanToAdd {catalog} />
        {@const categoryId = filterValue('categoryId')}
        <Button
          href="{catalog.base}/items/new{typeof categoryId === 'string' && categoryId
            ? `?categoryId=${categoryId}`
            : ''}"
        >
          <Icon name="plus" size={16} />
          {m.catalog_list_add({ vertical })}
        </Button>
      {/if}
    {/snippet}
    {#snippet tabs()}<CatalogTabs
        {catalog}
        counts={{ categories: categories.data?.length }}
      />{/snippet}
  </PageHeader>

  {#if section.status === 'forbidden'}
    <PageEmpty
      kind="restricted"
      title={m.catalog_items_forbidden_title()}
      description={m.catalog_items_forbidden_body()}
    />
  {:else if section.status === 'feature-disabled' || section.status === 'plan-required'}
    <PageEmpty
      kind="locked"
      title={m.catalog_menu_off({ vertical })}
      description={section.error.message}
    />
  {:else}
    {#if categories.isError}
      <p class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        <Icon name="warning" size={16} class="text-warning-ink" />
        {m.catalog_cats_load_failed_inline()}
        <Button variant="link" class="h-10 px-0" onclick={() => categories.refetch()}
          >{m.common_retry()}</Button
        >
      </p>
    {/if}
    <DataTable
      {model}
      label={m.catalog_menu_items({ vertical })}
      {status}
      errorMessage={section.status === 'error' ? m.catalog_list_error({ vertical }) : undefined}
      onRetry={() => items.refetch()}
      retrying={items.isFetching}
      rowHref={(i) => `${catalog.base}/items/${i.id}`}
      rowLabel={(i) => i.name}
      stickyFirstColumn
      selectionPlacement="toolbar"
      skeletonRows={10}
    >
      {#snippet toolbarEnd()}
        {#if kitchen}
          <Select
            value={recipeFilter ?? ''}
            options={[
              { value: '', label: m.catalog_recipe_any() },
              { value: 'has', label: m.catalog_has_recipe() },
              { value: 'none', label: m.catalog_no_recipe() },
            ]}
            onValueChange={(v) => setParam('recipe', v || null)}
            aria-label={m.catalog_rec_title({ vertical })}
            class="w-40"
          />
        {/if}
        {#if stock.isError}
          <Button variant="link" class="h-10" onclick={() => stock.refetch()}
            >{m.catalog_list_stock_failed()}</Button
          >
        {/if}
        <SegmentedControl
          size="touch"
          aria-label={m.catalog_list_view_label()}
          value={shown}
          onValueChange={(v) => setParam('view', v === 'all' ? null : v)}
          options={[
            { value: 'all', label: m.common_all() },
            ...(catalog.stock
              ? [
                  {
                    value: 'out',
                    label: m.catalog_sold_out(),
                    count: outCount.data?.total ?? undefined,
                  },
                ]
              : []),
            {
              value: 'hidden',
              label: m.catalog_hidden(),
              count: hiddenCount.data?.total ?? undefined,
            },
          ]}
        />
      {/snippet}
      {#snippet selectionBar({ rows: picked })}
        {#if picked.some((i) => i.sku || i.barcode || i.variants.length)}
          <Button variant="ghost" size="sm" onclick={() => (tagging = picked)}
            ><Icon name="tag" size={16} />{m.catalog_tags_open()}</Button
          >
        {/if}
        <!-- RX-40: bulk writes are the outlet's own items; a brand item is overridden on its page. -->
        <BulkActions {catalog} selected={picked.filter((r) => !brandIds.has(r.id))} />
        {@const ownPicked = picked.filter((r) => !brandIds.has(r.id))}
        {#if canShare && ownPicked.length > 0}
          <Button
            variant="ghost"
            size="sm"
            disabled={ownPicked.length > MAX_SHARE_ITEMS}
            title={ownPicked.length > MAX_SHARE_ITEMS
              ? m.catalog_share_too_many({ max: String(MAX_SHARE_ITEMS) })
              : undefined}
            onclick={() => share(ownPicked.map((r) => r.id))}
            ><Icon name="share" size={16} />{m.catalog_share_open()}</Button
          >
        {/if}
      {/snippet}
      {#snippet empty()}
        {#if noCategories}
          {#if access.editCategories}
            <PageEmpty
              kind="first-run"
              icon="layers"
              title={m.catalog_start_categories_title()}
              description={m.catalog_start_categories_body({ vertical })}
              action={{
                label: m.catalog_add_a_category(),
                href: `${catalog.base}/categories?new=1`,
                icon: 'plus',
              }}
            />
          {:else}
            <PageEmpty
              kind="first-run"
              icon="menu"
              title={m.catalog_no_menu_title({ vertical })}
              description={m.catalog_no_menu_body({ vertical })}
            />
          {/if}
        {:else if access.editItems}
          <PageEmpty
            kind="first-run"
            icon="menu"
            title={m.catalog_list_first_title({ vertical })}
            description={m.catalog_list_first_body({ vertical })}
            action={{
              label: m.catalog_list_add({ vertical }),
              href: `${catalog.base}/items/new`,
              icon: 'plus',
            }}
          >
            {#snippet preview()}
              <div class="flex flex-col divide-y divide-dashed rounded-2xl border border-dashed">
                {#each [0, 1, 2] as i (i)}
                  <div class="flex items-center gap-3 px-4 py-3">
                    <span class="size-10 rounded-lg hatch text-border"></span>
                    <span class="flex flex-1 flex-col gap-1.5">
                      <span class="h-3 w-40 rounded hatch text-border"></span>
                      <span class="h-2.5 w-24 rounded hatch text-border"></span>
                    </span>
                    <span class="h-3 w-14 rounded hatch text-border"></span>
                  </div>
                {/each}
              </div>
            {/snippet}
          </PageEmpty>
        {:else}
          <PageEmpty
            kind="first-run"
            icon="menu"
            title={m.catalog_no_items_title()}
            description={m.catalog_no_items_body({ vertical })}
          />
        {/if}
      {/snippet}
      {#snippet noResults()}
        <PageEmpty
          kind="filtered"
          title={noMatchTitle}
          description={search ? m.catalog_list_search_hint({ vertical }) : undefined}
          onClear={clearFilters}
        />
      {/snippet}
    </DataTable>

    {#if brand.data && brand.data.hidden.length > 0}
      <Section
        title={m.catalog_list_brand_hidden({ brand: brand.data.brandName })}
        count={brand.data.hidden.length}
        description={m.catalog_brand_hidden_desc({ brand: brand.data.brandName })}
      >
        <ul class="flex flex-col divide-y border-y">
          {#each brand.data.hidden as h (h.id)}
            <li class="flex min-h-14 items-center gap-3 py-2">
              <span class="min-w-0 flex-1 truncate text-sm text-foreground">{h.name}</span>
              {#if access.editItems}
                <Button
                  variant="outline"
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
      </Section>
    {/if}
  {/if}
</div>

{#if tagging}
  <PrintTagsDialog
    open={!!tagging}
    {businessId}
    rows={tagging.flatMap((i) => priceTagRows(i))}
    subject={tagging.length === 1
      ? tagging[0]!.name
      : m.catalog_list_tags_subject({ vertical, count: tagging.length })}
    onOpenChange={(o) => {
      if (!o) tagging = null;
    }}
  />
{/if}

{#if franchiseId && canShare}
  <ShareItemsDialog
    bind:open={shareOpen}
    {client}
    {franchiseId}
    {businessId}
    itemIds={sharing}
  />
{/if}

<ConfirmDialog
  open={!!deleting}
  title={deleting ? m.catalog_delete_named_q({ name: deleting.name }) : ''}
  description={m.catalog_delete_item_desc({ vertical })}
  confirmLabel={m.catalog_delete_item()}
  tone="destructive"
  busy={deleteBusy}
  onConfirm={confirmDelete}
  onCancel={() => (deleting = null)}
/>

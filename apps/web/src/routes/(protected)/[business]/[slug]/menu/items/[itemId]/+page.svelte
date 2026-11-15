<script lang="ts">
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    brandOverrideKeys,
    catalogKeys,
    deleteCatalogItem,
    fetchCatalogCategories,
    fetchCatalogItem,
    fetchItemSales,
    fetchItemStockSummary,
    fetchModifierGroups,
    fetchOutletBrandCatalog,
    fetchVariantStock,
    formatRelative,
    invalidateCatalog,
    priceTagRows,
    setBrandOverride,
    toPresentedError,
    toggleItemAvailability,
    type CatalogItem,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ConfirmDialog,
    DataTable,
    DropdownMenu,
    ErrorState,
    FactList,
    Icon,
    IconButton,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    Skeleton,
    StatusBadge,
    TableSkeleton,
    VegMark,
    cellMoneyText,
    cn,
    countText,
    createDataTable,
    renderSnippet,
    toast,
    type ColumnDef,
    type DataTableModel,
    type Fact,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { noun } from '@ocopus/i18n/nouns';
  import { catalogPage } from '$lib/catalog/access';
  import { itemOptionRows, type OptionRow } from '$lib/catalog/item-options';
  import { priceRange, priceRangeText, quantityText } from '$lib/catalog/list-figures';
  import { variantGrid, type GridRow } from '$lib/catalog/variant-grid';
  import { businessVertical } from '$lib/i18n/vertical';
  import StockElsewhere from '$lib/inventory/StockElsewhere.svelte';
  import PrintTagsDialog from '$lib/labels/PrintTagsDialog.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Product detail (UI-4b, the approved Detail reference): read-first with
   * Edit (the editor is `…/edit`), a facts row, the size × colour stock grid
   * on `DataTable` (sold-out cells soft red, sizes not sold hatched, a cell
   * opens its details under the grid), then "About". Quantities are for
   * every member (#392: STAFF and the accountant read variant stock); money
   * is never on this page for STAFF (the sales amount is the server's to
   * leave out). Delete lives in the overflow menu.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const catalog = $derived(catalogPage(data)!);
  const access = $derived(catalog.access);
  const businessId = $derived(catalog.businessId);
  const itemId = $derived(page.params.itemId ?? '');
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const retail = $derived(vertical === 'retail');

  const item = createQuery(() => ({
    queryKey: catalogKeys.item(businessId, itemId),
    queryFn: () => fetchCatalogItem(client, businessId, itemId),
  }));
  const categories = createQuery(() => ({
    queryKey: catalogKeys.categories(businessId),
    queryFn: () => fetchCatalogCategories(client, businessId),
  }));
  const brand = createQuery(() => ({
    queryKey: brandOverrideKeys.brand(businessId),
    queryFn: () => fetchOutletBrandCatalog(client, businessId),
  }));
  const isBrandItem = $derived(!!brand.data?.itemIds.includes(itemId));
  const stockOn = $derived(!!catalog.stock);
  const hasVariants = $derived((item.data?.variants.length ?? 0) > 0);
  const variantStock = createQuery(() => ({
    queryKey: catalogKeys.variantStock(businessId, itemId),
    queryFn: () => fetchVariantStock(client, businessId, itemId),
    enabled: browser && stockOn && hasVariants,
    retry: false,
  }));
  const summary = createQuery(() => ({
    queryKey: catalogKeys.stockSummary(businessId, [itemId]),
    queryFn: () => fetchItemStockSummary(client, businessId, [itemId]),
    enabled: browser && stockOn && !!item.data,
    retry: false,
  }));
  const sales = createQuery(() => ({
    queryKey: catalogKeys.itemSales(businessId, itemId, 30),
    queryFn: () => fetchItemSales(client, businessId, itemId, 30),
    enabled: browser && !!item.data,
    retry: false,
  }));

  // CQ-20 (R-14, A-31): the linked library groups, named on the page.
  const linkedIds = $derived(item.data?.modifierGroupIds ?? []);
  const groups = createQuery(() => ({
    queryKey: catalogKeys.modifierGroups(businessId),
    queryFn: () => fetchModifierGroups(client, businessId),
    enabled: browser && linkedIds.length > 0,
    retry: false,
  }));
  const groupNames = $derived.by(() => {
    if (!linkedIds.length || !groups.data) return null;
    const byId = new Map(groups.data.map((g) => [g.id, g.name]));
    const names = linkedIds.map((id) => byId.get(id)).filter((n): n is string => !!n);
    return names.length ? names.join(' · ') : null;
  });
  const optionRows = $derived(item.data ? itemOptionRows(item.data, catalog.currency) : []);
  const optionLabel = (key: OptionRow['key']): string =>
    key === 'sizes'
      ? m.catalog_sizes()
      : key === 'spiceLevels'
        ? m.catalog_spice_levels()
        : key === 'addOns'
          ? m.catalog_addons()
          : m.catalog_removals();

  const notFound = $derived(item.isError && (item.error as { status?: number })?.status === 404);
  const stockForbidden = $derived(
    (variantStock.error as { status?: number } | null)?.status === 403 ||
      (summary.error as { status?: number } | null)?.status === 403,
  );
  const categoryName = $derived(
    item.data ? (categories.data?.find((c) => c.id === item.data!.categoryId)?.name ?? null) : null,
  );

  // ── Facts ──────────────────────────────────────────────────────────────
  const stockRow = $derived(summary.data?.get(itemId) ?? null);
  const facts = $derived.by<Fact[]>(() => {
    const it = item.data;
    if (!it) return [];
    const list: Fact[] = [];
    const range = priceRange(it);
    const mrpNote = mrpText(it);
    list.push({
      id: 'price',
      label: m.catalog_price(),
      value: priceRangeText(it, catalog.currency),
      sub:
        [mrpNote, range && range.low !== range.high ? m.catalog_detail_price_varies() : null]
          .filter(Boolean)
          .join(' · ') || null,
    });
    if (it.variants.length) {
      list.push({
        id: 'variants',
        label: m.catalog_detail_variants_label({ vertical }),
        value: countText(it.variants.length),
        sub: grid ? grid.axisSummary : null,
      });
    }
    if (stockOn && stockRow) {
      list.push({
        id: 'stock',
        label: m.catalog_detail_in_stock_here(),
        value: quantityText(stockRow.onHand, retail ? 'piece' : null),
        sub:
          stockRow.soldOut > 0
            ? m.catalog_detail_sold_out_count({ count: stockRow.soldOut })
            : it.variants.length > 1
              ? m.catalog_detail_all_in_stock({ vertical })
              : null,
        tone: stockRow.soldOut > 0 ? 'warning' : 'default',
      });
    }
    if (sales.data) {
      const money = sales.data.currencies?.find((c) => c.currency === catalog.currency) ?? null;
      list.push({
        id: 'sold',
        label: m.catalog_detail_sold_30(),
        value: quantityText(sales.data.quantity, retail ? 'piece' : null),
        sub: money ? (cellMoneyText(money.net, catalog.currency)?.short ?? null) : null,
      });
    }
    return list;
  });
  function mrpText(it: CatalogItem): string | null {
    const mrps = new Set(
      (it.variants.length ? it.variants.map((v) => v.mrp ?? it.mrp) : [it.mrp]).filter(
        (x): x is string => !!x,
      ),
    );
    if (!mrps.size) return null;
    const prices = new Set(
      (it.variants.length ? it.variants.map((v) => v.price ?? it.price) : [it.price]).map(Number),
    );
    const same = [...mrps].every((x) => prices.has(Number(x))) && mrps.size === prices.size;
    if (same) return m.catalog_detail_mrp_same();
    return mrps.size === 1
      ? m.catalog_detail_mrp({ amount: cellMoneyText([...mrps][0], catalog.currency)?.short ?? '' })
      : m.catalog_detail_mrp_varies();
  }

  // ── Size × colour grid ─────────────────────────────────────────────────
  type Metric = 'stock' | 'sold';
  let metric = $state<Metric>('stock');
  let onlyOut = $state(false);
  // Scan to add: `?variant=<id>` (a variant's code was scanned) picks it out.
  let selected = $state<string | null>(page.url.searchParams.get('variant'));
  const grid = $derived(item.data && hasVariants ? variantGrid(item.data) : null);
  const onHandOf = (variantId: string) => {
    const s = variantStock.data?.get(variantId);
    return s ? Number(s.onHand) : null;
  };
  const soldOf = (variantId: string) => sales.data?.byVariant.get(variantId) ?? 0;
  const gridRows = $derived(
    grid
      ? grid.rows.filter(
          (r) =>
            !onlyOut ||
            r.cells.some((c) => c && c.variant.isAvailable && (onHandOf(c.variant.id) ?? 1) <= 0),
        )
      : [],
  );
  const showStockGrid = $derived(stockOn && !!variantStock.data && variantStock.data.size > 0);
  const gridColumns = $derived.by<ColumnDef<GridRow>[]>(() => {
    if (!grid) return [];
    return [
      {
        id: 'row',
        accessorKey: 'label',
        header: grid.rowHeader,
        enableSorting: false,
        meta: { primary: true, label: grid.rowHeader, cellClass: 'w-20 font-semibold' },
      },
      ...grid.columns.map((col, i): ColumnDef<GridRow> => ({
        id: `c${i}`,
        header: col,
        enableSorting: false,
        meta: { label: col, cellClass: 'px-1 first:pl-0' },
        cell: ({ row }) => renderSnippet(variantCell, { r: row.original, i }),
      })),
      ...(showStockGrid || metric === 'sold'
        ? [
            {
              id: 'total',
              header: m.catalog_detail_total(),
              enableSorting: false,
              meta: {
                numeric: true,
                label: m.catalog_detail_total(),
                cellClass: 'text-muted-foreground tabular-nums',
              },
              cell: ({ row }: { row: { original: GridRow } }) =>
                countText(
                  row.original.cells.reduce(
                    (s, c) =>
                      s +
                      (c
                        ? metric === 'sold'
                          ? soldOf(c.variant.id)
                          : Math.max(0, onHandOf(c.variant.id) ?? 0)
                        : 0),
                    0,
                  ),
                ),
            } satisfies ColumnDef<GridRow>,
          ]
        : []),
    ];
  });
  // Columns are read when a model is made: a new column set, a new model.
  let madeGrid: { key: string; model: DataTableModel<GridRow> } | null = null;
  function gridModelFor(key: string, cols: ColumnDef<GridRow>[]): DataTableModel<GridRow> {
    if (madeGrid?.key !== key) {
      madeGrid = {
        key,
        model: createDataTable<GridRow>({
          get data() {
            return gridRows;
          },
          columns: cols,
          getRowId: (r) => r.key,
          features: { sorting: false },
        }),
      };
    }
    return madeGrid.model;
  }
  const gridModel = $derived(
    gridModelFor(
      `${grid?.rowHeader}|${grid?.columns.join('|')}|${showStockGrid || metric === 'sold'}`,
      gridColumns,
    ),
  );
  const selectedCell = $derived(
    grid && selected
      ? (grid.rows.flatMap((r) => r.cells).find((c) => c?.variant.id === selected) ?? null)
      : null,
  );
  const extraPrice = $derived(
    grid?.highestExtra
      ? m.catalog_detail_price_up_to({
          amount: cellMoneyText(grid.highestExtra, catalog.currency)?.short ?? '',
        })
      : null,
  );

  // ── Actions ────────────────────────────────────────────────────────────
  let tagging = $state(false);
  let tagVariant = $state<string | null>(null);
  let deleting = $state(false);
  let deleteBusy = $state(false);
  let toggling = $state(false);
  const canEdit = $derived(access.editItems);
  const canToggle = $derived(
    access.toggleAvailability && brand.isSuccess && (!isBrandItem || access.editItems),
  );

  async function toggle() {
    const it = item.data;
    if (!it || toggling) return;
    toggling = true;
    try {
      if (isBrandItem) {
        await setBrandOverride(client, businessId, 'item', it.id, {
          isAvailable: it.isAvailable ? false : null,
        });
      } else {
        await toggleItemAvailability(client, businessId, it.id);
      }
      await invalidateCatalog(queryClient, businessId);
      toast.success(
        it.isAvailable
          ? m.catalog_list_hidden_toast({ name: it.name })
          : m.catalog_list_shown_toast({ name: it.name }),
      );
    } catch (failure) {
      toast.error(m.catalog_toggle_failed({ name: it.name }), {
        description: toPresentedError(failure).message,
      });
    } finally {
      toggling = false;
    }
  }
  async function confirmDelete() {
    const it = item.data;
    if (!it) return;
    deleteBusy = true;
    try {
      await deleteCatalogItem(client, businessId, it.id);
      await invalidateCatalog(queryClient, businessId);
      toast.success(m.catalog_item_deleted_toast({ name: it.name }));
      deleting = false;
      await goto(`${catalog.base}/items`);
    } catch (failure) {
      toast.error(m.catalog_list_delete_failed({ name: it.name }), {
        description: toPresentedError(failure).message,
      });
    } finally {
      deleteBusy = false;
    }
  }
  const tagRows = $derived(
    item.data
      ? priceTagRows(item.data).filter((r) => !tagVariant || r.variantId === tagVariant)
      : [],
  );
  const changed = $derived(item.data?.updatedAt ? formatRelative(item.data.updatedAt) : null);
  const translations = $derived.by(() => {
    const t = item.data?.translations as
      Record<string, { name?: string | null } | undefined> | undefined;
    return ['hi', 'mr']
      .map((l) => t?.[l]?.name?.trim())
      .filter((x): x is string => !!x)
      .join(' · ');
  });
  const stockLine = $derived.by(() => {
    if (!stockOn) return null;
    // A kitchen's dishes take stock through their recipe (the editor's
    // Recipe section); only a shop's "not linked" is worth saying here.
    if (!stockRow) return retail ? m.catalog_detail_stock_none({ vertical }) : null;
    return hasVariants ? m.catalog_detail_stock_each({ vertical }) : m.catalog_detail_stock_one();
  });
</script>

{#snippet variantCell({ r, i }: { r: GridRow; i: number })}
  {@const c = r.cells[i]}
  {#if !c}
    <span
      class="flex h-14 min-w-24 items-center rounded-lg hatch px-3 text-xs font-medium text-muted-foreground"
      >{m.catalog_detail_not_offered()}</span
    >
  {:else}
    {@const v = c.variant}
    {@const q = onHandOf(v.id)}
    {@const sold = soldOf(v.id)}
    {@const off = !v.isAvailable}
    {@const out = metric === 'stock' && !off && q !== null && q <= 0}
    {@const sel = selected === v.id}
    {@const price = v.price ?? item.data?.price ?? null}
    <Button
      variant="ghost"
      aria-pressed={sel}
      aria-label={m.catalog_detail_cell_aria({
        name: c.label,
        state: off
          ? m.catalog_detail_hidden_short()
          : metric === 'sold'
            ? m.catalog_detail_sold_n({ count: sold })
            : q === null
              ? (cellMoneyText(price, catalog.currency)?.short ?? '')
              : out
                ? m.catalog_sold_out()
                : m.catalog_detail_in_stock_n({ count: countText(q) }),
      })}
      onclick={() => (selected = sel ? null : v.id)}
      class={cn(
        'h-14 w-full min-w-24 flex-col items-start justify-center gap-0 rounded-lg px-3 font-normal ring-inset hover:ring-1 hover:ring-border',
        off ? 'hatch' : out ? 'bg-destructive-soft hover:bg-destructive-soft' : 'bg-muted/60',
        sel && 'ring-2 ring-primary hover:ring-2 hover:ring-primary',
      )}
    >
      {#if off}
        <span class="text-xs font-medium text-muted-foreground"
          >{m.catalog_detail_hidden_short()}</span
        >
      {:else if metric === 'sold'}
        <span class="text-base leading-5 font-semibold text-foreground tabular-nums"
          >{sold ? countText(sold) : '—'}</span
        >
      {:else if q === null}
        <span class="text-sm font-medium text-foreground tabular-nums"
          >{cellMoneyText(price, catalog.currency)?.short ?? '—'}</span
        >
      {:else}
        <span
          class={cn(
            'leading-5 font-semibold tabular-nums',
            out ? 'text-sm text-destructive-soft-foreground' : 'text-base text-foreground',
          )}>{out ? m.catalog_sold_out() : countText(q)}</span
        >
        {#if c.priceDiffers}
          <span class="text-xs leading-4 font-normal text-muted-foreground tabular-nums"
            >{cellMoneyText(price, catalog.currency)?.short}</span
          >
        {/if}
      {/if}
    </Button>
  {/if}
{/snippet}

<svelte:head
  ><title
    >{m.catalog_head({
      vertical,
      page: item.data?.name ?? noun('catalogItem', vertical),
      business: catalog.businessName,
    })}</title
  ></svelte:head
>

<div class="flex max-w-5xl flex-col gap-8">
  {#if notFound}
    <PageHeader
      title={noun('catalogItem', vertical)}
      back={{ href: `${catalog.base}/items`, label: noun('catalogItems', vertical) }}
    />
    <PageEmpty
      kind="first-run"
      icon="not-found"
      title={m.catalog_item_gone_title()}
      description={m.catalog_item_gone_body()}
      action={{ label: m.catalog_back_to_items(), href: `${catalog.base}/items` }}
    />
  {:else if item.isError}
    <PageHeader
      title={noun('catalogItem', vertical)}
      back={{ href: `${catalog.base}/items`, label: noun('catalogItems', vertical) }}
    />
    <ErrorState
      title={m.catalog_detail_error_title({ vertical })}
      message={m.catalog_detail_error_body({ vertical })}
      onRetry={() => item.refetch()}
      retrying={item.isFetching}
    />
  {:else if !item.data}
    <div class="flex flex-col gap-3" aria-busy="true">
      <Skeleton class="h-10 w-28" />
      <Skeleton class="h-9 w-72" />
      <Skeleton class="h-4 w-96 max-w-full" />
      <span class="sr-only">{m.catalog_loading_item()}</span>
    </div>
    <FactList label={m.catalog_detail_facts({ vertical })} facts={[]} loading skeleton={4} />
    <TableSkeleton columns={[{}, {}, {}, {}, { numeric: true }]} rows={5} />
  {:else}
    {@const it = item.data}
    <PageHeader
      title={it.name}
      back={{ href: `${catalog.base}/items`, label: noun('catalogItems', vertical) }}
    >
      {#snippet status()}
        {#if !it.isAvailable}
          <StatusBadge tone="warning" label={m.catalog_list_tag_hidden()} />
        {:else if stockRow && Number(stockRow.onHand) <= 0}
          <StatusBadge tone="destructive" label={m.catalog_sold_out()} />
        {:else}
          <StatusBadge tone="success" label={m.catalog_detail_on_sale()} />
        {/if}
        {#if isBrandItem}<StatusBadge tone="info" label={m.catalog_brand_item()} />{/if}
      {/snippet}
      {#snippet meta()}
        {@const parts = [
          it.styleCode ?? it.sku,
          categoryName,
          it.taxCode
            ? it.customTaxRate !== null
              ? m.catalog_detail_hsn_rate({ code: it.taxCode, rate: String(it.customTaxRate) })
              : m.catalog_detail_hsn({ code: it.taxCode })
            : null,
          changed ? m.catalog_detail_changed({ when: changed }) : null,
        ].filter((x): x is string => !!x)}
        {#each parts as part, i (i)}
          {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
        {/each}
      {/snippet}
      {#snippet actions()}
        {#if it.sku || it.barcode || it.variants.some((v) => v.sku || v.barcode)}
          <Button
            variant="outline"
            onclick={() => ((tagVariant = null), (tagging = true))}
            data-print-tags-open><Icon name="tag" size={16} />{m.catalog_tags_open()}</Button
          >
        {/if}
        {#if canEdit}
          <Button href="{catalog.base}/items/{it.id}/edit"
            ><Icon name="edit" size={16} />{m.common_edit()}</Button
          >
        {/if}
        {#if (canEdit && !isBrandItem) || canToggle}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <IconButton
                  {...props}
                  icon="more"
                  variant="ghost"
                  label={m.catalog_detail_more({ name: it.name })}
                />
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {#if canEdit && !isBrandItem}
                <DropdownMenu.Item onSelect={() => goto(`${catalog.base}/items/new?from=${it.id}`)}
                  ><Icon name="copy" size={16} />{m.catalog_duplicate()}</DropdownMenu.Item
                >
              {/if}
              {#if canToggle}
                <DropdownMenu.Item onSelect={() => void toggle()} disabled={toggling}
                  ><Icon name={it.isAvailable ? 'eye-off' : 'eye'} size={16} />{it.isAvailable
                    ? m.catalog_list_hide_till()
                    : m.catalog_list_show_till()}</DropdownMenu.Item
                >
              {/if}
              {#if canEdit && !isBrandItem}
                <DropdownMenu.Separator />
                <DropdownMenu.Item variant="destructive" onSelect={() => (deleting = true)}
                  ><Icon name="trash" size={16} />{m.catalog_delete_item()}</DropdownMenu.Item
                >
              {/if}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
        {/if}
      {/snippet}
    </PageHeader>

    <FactList
      label={m.catalog_detail_facts({ vertical })}
      {facts}
      loading={summary.isPending && stockOn}
    />

    {#if grid}
      <Section
        id="viz-sell-through-heatmap"
        title={metric === 'sold'
          ? m.catalog_detail_grid_sold_title({ vertical })
          : showStockGrid
            ? m.catalog_detail_grid_title({ vertical })
            : m.catalog_detail_grid_price_title({ vertical })}
        description={m.catalog_detail_grid_lead()}
      >
        {#snippet actions()}
          {#if showStockGrid && sales.data}
            <SegmentedControl
              size="touch"
              aria-label={m.catalog_detail_grid_metric()}
              value={metric}
              onValueChange={(v) => (metric = v as Metric)}
              options={[
                { value: 'stock', label: m.catalog_list_col_stock() },
                { value: 'sold', label: m.catalog_detail_sold_30_short() },
              ]}
            />
          {/if}
          {#if showStockGrid && metric === 'stock'}
            <SegmentedControl
              size="touch"
              aria-label={m.catalog_list_view_label()}
              value={onlyOut ? 'out' : 'all'}
              onValueChange={(v) => (onlyOut = v === 'out')}
              options={[
                { value: 'all', label: m.common_all() },
                { value: 'out', label: m.catalog_sold_out() },
              ]}
            />
          {/if}
        {/snippet}
        {#if stockForbidden}
          <PageEmpty kind="restricted" title={m.catalog_detail_stock_restricted()} level={3} />
        {:else if variantStock.isError}
          <ErrorState
            level={3}
            message={m.catalog_detail_stock_error()}
            onRetry={() => variantStock.refetch()}
            retrying={variantStock.isFetching}
          />
        {:else if stockOn && variantStock.isPending}
          <TableSkeleton
            columns={[{}, ...grid.columns.map(() => ({})), { numeric: true }]}
            rows={Math.min(grid.rows.length, 6)}
          />
        {:else if gridRows.length === 0}
          <PageEmpty
            kind="filtered"
            title={m.catalog_detail_none_out({ vertical })}
            onClear={() => (onlyOut = false)}
          />
        {:else}
          <DataTable
            model={gridModel}
            label={m.catalog_detail_grid_title({ vertical })}
            stickyFirstColumn
          />
          {#if selectedCell}
            {@const v = selectedCell.variant}
            {@const q = onHandOf(v.id)}
            <div class="mt-3 grid gap-6 rounded-xl border bg-card p-5 md:grid-cols-[1fr_1fr_auto]">
              <div class="flex flex-col gap-3">
                <div class="flex items-baseline gap-2">
                  <h3 class="text-base font-semibold">{selectedCell.label}</h3>
                  {#if q !== null}<span class="text-sm text-muted-foreground tabular-nums"
                      >{m.catalog_detail_here({ count: countText(Math.max(0, q)) })}</span
                    >{/if}
                </div>
                <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[0.8125rem]">
                  <dt class="text-muted-foreground">{m.catalog_detail_sku()}</dt>
                  <dd class="font-mono text-xs leading-5">{v.sku ?? '—'}</dd>
                  <dt class="text-muted-foreground">{m.catalog_detail_barcode()}</dt>
                  <dd class="font-mono text-xs leading-5">{v.barcode ?? '—'}</dd>
                  <dt class="text-muted-foreground">{m.catalog_price()}</dt>
                  <dd class="tabular-nums">
                    {[
                      cellMoneyText(v.price ?? it.price, catalog.currency)?.short,
                      (v.mrp ?? it.mrp)
                        ? m.catalog_detail_mrp({
                            amount: cellMoneyText(v.mrp ?? it.mrp, catalog.currency)?.short ?? '',
                          })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </dd>
                  {#if sales.data}
                    <dt class="text-muted-foreground">{m.catalog_detail_sold_30_short()}</dt>
                    <dd class="tabular-nums">{countText(soldOf(v.id))}</dd>
                  {/if}
                </dl>
              </div>
              <div class="flex flex-col items-start gap-2">
                {#if stockOn}
                  <span class="text-xs font-medium text-muted-foreground"
                    >{m.catalog_detail_elsewhere()}</span
                  >
                  <StockElsewhere
                    {client}
                    {businessId}
                    target={{ catalogItemId: it.id, variantId: v.id }}
                    name={`${it.name} · ${selectedCell.label}`}
                  />
                {/if}
              </div>
              <div class="flex flex-col gap-2 md:items-end">
                {#if canEdit}
                  <Button variant="outline" href="{catalog.base}/items/{it.id}/edit#variants"
                    ><Icon name="edit" size={16} />{m.catalog_detail_edit_one()}</Button
                  >
                {/if}
                {#if v.sku || v.barcode}
                  <Button variant="outline" onclick={() => ((tagVariant = v.id), (tagging = true))}
                    ><Icon name="tag" size={16} />{m.catalog_tags_open()}</Button
                  >
                {/if}
              </div>
            </div>
          {/if}
        {/if}
        {#snippet footnote()}
          <span class="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
            {#if showStockGrid && metric === 'stock'}
              <span class="inline-flex items-center gap-1.5"
                ><span class="size-3 rounded-[3px] bg-destructive-soft"
                ></span>{m.catalog_sold_out()}</span
              >
            {/if}
            <span class="inline-flex items-center gap-1.5"
              ><span class="size-3 rounded-[3px] hatch text-border"
              ></span>{m.catalog_detail_legend_off({
                vertical,
              })}</span
            >
            {#if extraPrice}<span>{extraPrice}</span>{/if}
            {#if metric === 'sold' && sales.data}<span>{m.catalog_detail_sold_note()}</span>{/if}
          </span>
        {/snippet}
      </Section>
    {/if}

    <Section id="about" title={m.catalog_detail_about({ vertical })}>
      <dl class="grid gap-x-10 gap-y-4 text-sm sm:grid-cols-2">
        <div class="flex flex-col gap-1 border-b pb-3">
          <dt class="text-xs text-muted-foreground">
            {m.catalog_detail_description({ vertical })}
          </dt>
          <dd class={cn('text-pretty', !it.description && 'text-muted-foreground')}>
            {it.description || m.catalog_detail_no_description()}
          </dd>
        </div>
        {#if !retail}
          <div class="flex flex-col gap-1 border-b pb-3" data-testid="item-food-type">
            <dt class="text-xs text-muted-foreground">{m.catalog_food_type()}</dt>
            <dd class="flex items-center gap-1.5">
              <VegMark veg={it.isVegetarian} />{it.isVegetarian === true
                ? m.catalog_food_veg()
                : it.isVegetarian === false
                  ? m.catalog_food_non_veg()
                  : m.catalog_food_unmarked()}
            </dd>
          </div>
        {/if}
        {#each optionRows as row (row.key)}
          <div class="flex flex-col gap-1 border-b pb-3" data-testid="item-options-{row.key}">
            <dt class="text-xs text-muted-foreground">{optionLabel(row.key)}</dt>
            <dd class="text-pretty tabular-nums">{row.text}</dd>
          </div>
        {/each}
        {#if groupNames}
          <div class="flex flex-col gap-1 border-b pb-3" data-testid="item-groups">
            <dt class="text-xs text-muted-foreground">{m.catalog_item_groups()}</dt>
            <dd class="text-pretty">{groupNames}</dd>
          </div>
        {/if}
        {#if translations}
          <div class="flex flex-col gap-1 border-b pb-3">
            <dt class="text-xs text-muted-foreground">{m.catalog_detail_other_names()}</dt>
            <dd>{translations}</dd>
          </div>
        {/if}
        {#if stockLine}
          <div class="flex flex-col gap-1 border-b pb-3">
            <dt class="text-xs text-muted-foreground">{m.catalog_detail_stock_label()}</dt>
            <dd>{stockLine}</dd>
          </div>
        {/if}
        <div class="flex flex-col gap-1 border-b pb-3">
          <dt class="text-xs text-muted-foreground">{m.catalog_detail_tax()}</dt>
          <dd class="tabular-nums">
            {it.taxCode
              ? it.customTaxRate !== null
                ? m.catalog_detail_hsn_rate({ code: it.taxCode, rate: String(it.customTaxRate) })
                : m.catalog_detail_hsn({ code: it.taxCode })
              : m.catalog_detail_tax_default()}
          </dd>
        </div>
        {#if !retail && it.isCombo && it.comboComponents.length}
          <div class="flex flex-col gap-1 border-b pb-3">
            <dt class="text-xs text-muted-foreground">{m.catalog_combo()}</dt>
            <dd>{it.comboComponents.map((c) => `${c.quantity} × ${c.name}`).join(', ')}</dd>
          </div>
        {/if}
      </dl>
    </Section>
  {/if}
</div>

{#if tagging && item.data}
  <PrintTagsDialog
    open={tagging}
    {businessId}
    rows={tagRows}
    subject={item.data.name}
    onOpenChange={(o) => (tagging = o)}
  />
{/if}

<ConfirmDialog
  open={deleting}
  title={item.data ? m.catalog_delete_named_q({ name: item.data.name }) : ''}
  description={m.catalog_delete_item_desc({ vertical })}
  confirmLabel={m.catalog_delete_item()}
  tone="destructive"
  busy={deleteBusy}
  onConfirm={confirmDelete}
  onCancel={() => (deleting = false)}
/>

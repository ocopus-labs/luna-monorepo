<script lang="ts">
  import type { TableState } from '@tanstack/table-core';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import SegmentedControl from '../segmented-control/SegmentedControl.svelte';
  import {
    DataTable,
    actionsColumn,
    createDataTable,
    renderSnippet,
    type DataTableStatus,
  } from '../data-table';
  import type { ColumnDef } from '@tanstack/table-core';
  import { Cell, PageEmpty, countText, moneyText } from '../page';
  import { CATEGORIES, type ItemListRow } from './products-data';

  /**
   * Storybook only: the Products list on the shared `DataTable` (UI-1 List
   * reference). Search, category filter, selection, sticky name column,
   * row actions and pagination are the table's own features; the page adds
   * cells (one value + one sub-line, an exception tag) and the empty states.
   */
  interface Props {
    rows: readonly ItemListRow[];
    status?: DataTableStatus;
    staff?: boolean;
    initialState?: Partial<TableState>;
    /** Matches across all pages (the API's `total`). */
    rowCount?: number;
  }

  let {
    rows,
    status = 'data',
    staff = false,
    initialState = {},
    rowCount = undefined,
  }: Props = $props();

  const rupees = (v: number) => moneyText(v, 'INR', { compactFrom: Infinity })?.short ?? '';
  const catName = (id: string) => CATEGORIES.find((c) => c.id === id)?.name ?? '';
  function priceText(r: ItemListRow): string {
    const prices = r.item.variants.map((v) => v.price ?? r.item.price);
    const lo = Math.min(...prices);
    const hi = Math.max(...prices);
    return lo === hi ? rupees(lo) : `${rupees(lo)}–${rupees(hi).replace('₹', '')}`;
  }

  // svelte-ignore state_referenced_locally
  const columns: ColumnDef<ItemListRow>[] = [
    {
      id: 'name',
      accessorFn: (r) => `${r.item.name} ${r.item.styleCode}`,
      header: 'Product',
      size: 300,
      meta: { primary: true, label: 'Product' },
      cell: ({ row }) => renderSnippet(productCell, row.original),
    },
    {
      id: 'category',
      accessorFn: (r) => r.item.categoryId,
      header: 'Category',
      filterFn: 'equals',
      meta: {
        label: 'Category',
        filter: {
          type: 'select',
          allLabel: 'All categories',
          options: CATEGORIES.map((c) => ({ value: c.id, label: c.name })),
        },
      },
      cell: ({ row }) => renderSnippet(categoryCell, row.original),
    },
    {
      id: 'price',
      accessorFn: (r) => r.item.price,
      header: 'Price',
      meta: { numeric: true, label: 'Price' },
      cell: ({ row }) => renderSnippet(priceCell, row.original),
    },
    ...(staff
      ? []
      : [
          {
            id: 'stock',
            accessorFn: (r: ItemListRow) => r.onHand,
            header: 'In stock',
            meta: { numeric: true, label: 'In stock' },
            cell: ({ row }: { row: { original: ItemListRow } }) =>
              renderSnippet(stockCell, row.original),
          } satisfies ColumnDef<ItemListRow>,
        ]),
    actionsColumn<ItemListRow>({
      label: (r) => r.item.name,
      actions: (r) => [
        { label: 'Edit', icon: 'edit', onSelect: () => {} },
        { label: 'Print tags', icon: 'tag', onSelect: () => {} },
        { label: 'Duplicate', icon: 'copy', onSelect: () => {} },
        {
          label: r.item.isAvailable ? 'Hide from the POS' : 'Show on the POS',
          icon: r.item.isAvailable ? 'eye-off' : 'eye',
          onSelect: () => {},
        },
        {
          label: 'Delete',
          icon: 'trash',
          variant: 'destructive',
          separatorBefore: true,
          onSelect: () => {},
        },
      ],
    }),
  ];

  // svelte-ignore state_referenced_locally
  const model = createDataTable<ItemListRow>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (r) => r.item.id,
    // The API pages, searches and filters (`MenuItemListResponseDto.total`).
    mode: 'server',
    get rowCount() {
      return rowCount ?? rows.length;
    },
    features: {
      sorting: true,
      globalFilter: { placeholder: 'Name, style code or barcode' },
      columnFilters: true,
      selection: true,
      pagination: { pageSizes: [25, 50, 100] },
    },
    initialState: { pagination: { pageIndex: 0, pageSize: 25 }, ...initialState },
  });
</script>

{#snippet productCell(r: ItemListRow)}
  <span class="flex min-h-10 items-center gap-3">
    <span
      aria-hidden="true"
      class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-sm font-semibold text-muted-foreground"
      >{r.item.name.charAt(0)}</span
    >
    <Cell
      strong
      value={r.item.name}
      tag={r.item.isAvailable ? null : 'Hidden from the POS'}
      sub={r.item.variants.length > 1
        ? `${r.item.styleCode} · ${r.item.variants.length} sizes and colours`
        : r.item.styleCode}
    />
  </span>
{/snippet}

{#snippet categoryCell(r: ItemListRow)}
  <span class="text-muted-foreground">{catName(r.item.categoryId)}</span>
{/snippet}

{#snippet priceCell(r: ItemListRow)}
  <Cell numeric value={priceText(r)} />
{/snippet}

{#snippet stockCell(r: ItemListRow)}
  <Cell
    numeric
    value={r.onHand ? `${countText(r.onHand)} pcs` : 'Sold out'}
    tone={r.onHand ? 'default' : 'destructive'}
    sub={r.soldOutVariants && r.onHand
      ? `${r.soldOutVariants} of ${r.item.variants.length} sold out`
      : null}
  />
{/snippet}

<DataTable
  {model}
  label="Products"
  {status}
  stickyFirstColumn
  rowHref={() => '#product'}
  rowLabel={(r) => r.item.name}
  exportFilename="products"
  errorMessage="The server didn’t answer. Nothing has changed in your catalog; try again in a moment."
  onRetry={() => {}}
>
  {#snippet toolbarEnd()}
    <SegmentedControl
      aria-label="Availability"
      value="all"
      options={[
        { value: 'all', label: 'All' },
        { value: 'out', label: 'Sold out', count: rows.filter((r) => r.onHand === 0).length },
        { value: 'hidden', label: 'Hidden', count: rows.filter((r) => !r.item.isAvailable).length },
      ]}
    />
  {/snippet}
  {#snippet empty()}
    <PageEmpty
      kind="first-run"
      icon="menu"
      title="Add the products you sell"
      description="Each product can come in sizes and colours, with its own price, barcode and stock. Bring your whole range in from a spreadsheet, or add the first one by hand."
    >
      {#snippet actions()}
        <Button><Icon name="upload" size={16} />Import from Excel or CSV</Button>
        <Button variant="outline"><Icon name="plus" size={16} />Add a product</Button>
      {/snippet}
      {#snippet preview()}
        <div class="flex flex-col divide-y divide-dashed rounded-2xl border border-dashed">
          {#each ['Anarkali Kurta', 'Slim Fit Oxford Shirt', 'Chiffon Dupatta'] as name (name)}
            <div class="flex items-center gap-3 px-4 py-3">
              <span class="size-10 rounded-lg hatch text-border"></span>
              <span class="flex flex-1 flex-col gap-1">
                <span class="text-sm font-medium text-muted-foreground">{name}</span>
                <span class="text-xs text-muted-foreground">20 sizes and colours</span>
              </span>
              <span class="text-sm text-muted-foreground tabular-nums">₹2,499</span>
            </div>
          {/each}
        </div>
      {/snippet}
    </PageEmpty>
  {/snippet}
  {#snippet noResults()}
    <PageEmpty
      kind="filtered"
      title={`No products match “${String(model.table.getState().globalFilter ?? '')}” in this category`}
      description="Search looks at names, style codes and barcodes."
    />
  {/snippet}
  {#snippet selectionBar()}
    <Button size="sm" variant="ghost"><Icon name="tag" size={16} />Print tags</Button>
    <Button size="sm" variant="ghost"><Icon name="minus-circle" size={16} />Mark sold out</Button>
    <Button size="sm" variant="ghost"><Icon name="layers" size={16} />Move to category</Button>
  {/snippet}
</DataTable>

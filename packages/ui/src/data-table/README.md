# DataTable

The one data table for every list in the app (menu items, orders, customers,
inventory, reports, team). TanStack **table-core v8** holds the state; our
`Table` markup renders it: a real `<table>` with hairline rows on the page
surface, no card wrapper, numeric columns right-aligned in tabular figures,
Solar icons and tokens only.

**Every feature is off until you turn it on.** A page builds a model with
`createDataTable({ … features })` and renders `<DataTable {model} … />`.

## The smallest table

```svelte
<script lang="ts">
  import { DataTable, createDataTable, type ColumnDef } from '@ocopus/ui';

  let { rows }: { rows: Dish[] } = $props();
  const columns: ColumnDef<Dish>[] = [
    { accessorKey: 'name', header: 'Item' },
    { accessorKey: 'price', header: 'Price', meta: { numeric: true } },
  ];
  const model = createDataTable<Dish>({
    get data() {
      return rows;
    }, // a getter, so the table follows `rows`
    columns,
    getRowId: (d) => d.id,
  });
</script>

<DataTable {model} label="Dishes" />
```

## Features (`createDataTable({ features })`)

| Feature           | Turn on                                               | What it adds                                                                                 |
| ----------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Sorting           | `sorting: true` or `{ multi: true }`                  | Header sort buttons, `aria-sort`, Shift-click for more columns, announced                    |
| Global search     | `globalFilter: true` or `{ placeholder, debounceMs }` | One debounced search box (`state.globalFilter`)                                              |
| Column filters    | `columnFilters: true` + `meta.filter` per column      | Text, select, multi-select, number range, date range, boolean controls                       |
| Pagination        | `pagination: true` or `{ pageSizes }`                 | "1–50 of 312", rows-per-page, first/prev/next/last                                           |
| Selection         | `selection: true`                                     | Checkbox column, select page, "Select all N", selection bar, kept across pages by row id     |
| Column visibility | `columnVisibility: true`                              | "Columns" menu, "Hide column" in each column menu                                            |
| Pinning           | `pinning: true`                                       | Pin left/right from the column menu; sticky while scrolling sideways                         |
| Resizing          | `resizing: true`                                      | Drag or arrow-key resize handle (a focusable separator)                                      |
| Reordering        | `reordering: true`                                    | Move left/right in each column menu                                                          |
| Expanding         | `expanding: true`                                     | Expand column; sub-rows (`getSubRows`) or a `detail` snippet (`getRowCanExpand`)             |
| Grouping          | `grouping: true`                                      | Group by from the column menu or `initialState.grouping`; `aggregationFn` + `aggregatedCell` |

Props on `<DataTable>` add the rest: `rowHref`, `selectionBar`, `detail`,
`cardRow`, `toolbarEnd`, `exportFilename`, `density`, `stickyHeader` +
`maxHeight`, `stickyFirstColumn`, `virtual`, and the states (`status`,
`errorMessage`, `onRetry`, `empty`, `noResults`).

## Column meta

```ts
meta: {
  label: 'Price',                 // menus, CSV header, announcements
  numeric: true,                  // right-aligned tabular figures
  align: 'end' | 'center',
  primary: true,                  // this column's cell is the row link (rowHref)
  filter: { type: 'select', options: [{ value: 'c1', label: 'Mains' }] },
  exportValue: (row) => row.price, // exact text for CSV (money as the decimal string); false = leave out
  hideOnMobile: true,
  headerClass: '…', cellClass: '…',
}
```

Cells render a value, or a snippet / component:

```ts
cell: ({ row }) => renderSnippet(priceCell, row.original),
cell: ({ row }) => renderComponent(Badge, { tone: 'success' }),
```

Row actions: `actionsColumn({ label: (r) => r.name, actions: (r) => [{ label: 'Delete', variant: 'destructive', onSelect }] })`.

## Server mode, synced to the URL

The API does the sorting, filtering and paging; the table reports what to fetch.

```svelte
<script lang="ts">
  import {
    DataTable,
    createDataTable,
    searchParamsToTableState,
    tableStateToSearchParams,
    type ColumnDef,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';

  const url: TableUrlOptions = {
    filters: { categoryId: 'select', isAvailable: 'boolean' },
    filterKeys: { categoryId: 'categoryId', isAvailable: 'status' },
    defaultPageSize: 50,
  };
  const view = $derived(searchParamsToTableState(page.url.searchParams, url));

  const items = createQuery(() => ({
    // your data layer
    queryKey: ['items', view],
    queryFn: () =>
      api.items({
        q: view.globalFilter,
        categoryId: view.columnFilters.find((f) => f.id === 'categoryId')?.value,
        page: view.pagination.pageIndex + 1,
        limit: view.pagination.pageSize,
      }),
  }));

  const columns: ColumnDef<Item>[] = [
    { accessorKey: 'name', header: 'Item', meta: { primary: true } },
    {
      accessorKey: 'categoryId',
      header: 'Category',
      meta: { filter: { type: 'select', options: categoryOptions } },
    },
    { accessorKey: 'price', header: 'Price', meta: { numeric: true, exportValue: (i) => i.price } },
  ];

  const model = createDataTable<Item>({
    get data() {
      return items.data?.items ?? [];
    },
    get rowCount() {
      return items.data?.total ?? 0;
    },
    columns,
    getRowId: (i) => i.id,
    mode: 'server',
    features: {
      globalFilter: true,
      columnFilters: true,
      pagination: true,
      selection: true,
      pinning: true,
    },
    initialState: { columnPinning: { left: ['__select', 'name'], right: [] } },
    // The URL owns these keys; the table reads them and reports changes.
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
        url,
        page.url.searchParams,
      );
      goto(`?${params}`, { keepFocus: true, noScroll: true, replaceState: false });
    },
    selectAllMatching: () => api.itemIds(view), // optional: "Select all 312"
  });
</script>

<DataTable
  {model}
  label="Menu items"
  status={items.isPending ? 'loading' : items.isError ? 'error' : 'data'}
  errorMessage={presentedError}
  onRetry={() => items.refetch()}
  rowHref={(i) => `${base}/items/${i.id}`}
  stickyFirstColumn="mobile"
>
  {#snippet toolbarEnd()}<Button href="{base}/items/new">Add item</Button>{/snippet}
  {#snippet empty()}<StateNotice … action="Add item" />{/snippet}
  {#snippet selectionBar({ count, ids, rows, clear })}
    <Button size="sm" variant="outline" onclick={() => markSoldOut(ids).then(clear)}>
      Mark {count} sold out
    </Button>
  {/snippet}
</DataTable>
```

`state` keys you pass win over the table's own; `onStateChange` receives the
full next state on every change, so put the controlled keys back (here, into
the URL). Keys you don't pass (selection, visibility, sizing) live inside the
model.

## States

`status` takes the section-state status: `'loading'` draws a skeleton of the
visible columns, `'error'` shows `errorMessage` with Retry, `'empty'` (or no
rows) renders the `empty` snippet (one teaching action). When filters hide
every row it shows "Nothing matches these filters" with Clear filters
(override with `noResults`).

## Keyboard and screen readers

Rows are one tab stop: arrows, Home/End and PageUp/PageDown move; Space
toggles the row's selection; Enter opens the row link. Sort, filter and page
changes are announced in a polite live region. Resize handles are focusable
separators (arrow keys, Shift for 50 px). Column menus are the keyboard path
for moving, pinning, grouping and hiding columns.

## Virtual rows

`virtual` (with `maxHeight`) renders only the rows in view, padded with
spacer rows, so it stays a real `<table>` (`aria-rowcount`, `aria-rowindex`).
The header stays sticky and pinned columns keep working. Use it for long
**client** lists; in server mode, page instead. Row focus moves among the
rendered rows.

## CSV

`exportFilename` adds Export (the view, or the selection when rows are
selected). Or call `exportTableCsv(table, { rows })` + `downloadCsv(name, csv)`
yourself. Values come from `meta.exportValue` (money as the exact decimal
string; nothing is parsed into a float), RFC 4180 quoting, UTF-8 with BOM.

## Narrow screens

The table scrolls sideways in its own region, never the page. Pin the select
and primary columns with `stickyFirstColumn` (`'mobile'` = below `sm` only),
hide minor columns with `meta.hideOnMobile`, or pass `cardRow` for a stacked
row below `sm` (hairline rows, not boxed cards).

## v2 page behaviours (UI-2, `docs/frontend/design/archetypes.md` §4, §8–9)

- **Figure columns.** `moneyColumn({ id, header, amount, currency, sub?, tone? })` shows whole units in the row's own currency (never compact), `countColumn({ count, unit? })` en-IN digits, `textColumn({ value, sub?, tag?, primary? })` the name with one muted sub-line. Zeros are a quiet "—" read as "none". All sort on the raw number and export the exact decimal.
- **Sticky name column**: `stickyFirstColumn` (the select column too).
- **Folded zero rows**: split with `foldRows(rows, isEmpty)` and pass `folded={m.…({ count, names: namesText(names) })}`; the sentence sits under the table.
- **Row menu links**: `actionsColumn` items take `href` (navigates through the router) or `onSelect`.
- **Bulk bar in place**: `selectionPlacement="toolbar"` puts "3 selected · actions · Clear" where the toolbar was (List pages); the default stays the floating bar.
- **Filtered empty** is one `PageEmpty kind="filtered"` line with Clear filters (override with `noResults`).
- Sortable headers are 40 px tall.

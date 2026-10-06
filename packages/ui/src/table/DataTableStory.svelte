<script lang="ts">
  // Story-only: the server-mode data table (createTable under Table). Not exported.
  import {
    Button,
    Checkbox,
    Table,
    createTable,
    getCoreRowModel,
    type ColumnDef,
    type PaginationState,
    type RowSelectionState,
  } from '../index';

  /**
   * A server-mode table as the catalog uses it: the "server" here is a slice
   * of `all`, the table only knows the current page plus `rowCount`, and the
   * selection is keyed by row id so it survives paging.
   */
  interface Dish {
    id: string;
    name: string;
    price: string;
  }

  let { all, pageSize = 2 }: { all: Dish[]; pageSize?: number } = $props();

  let pagination = $state<PaginationState>({ pageIndex: 0, pageSize: 2 });
  let rowSelection = $state<RowSelectionState>({});
  const page = $derived(
    all.slice(
      pagination.pageIndex * pagination.pageSize,
      (pagination.pageIndex + 1) * pagination.pageSize,
    ),
  );
  const columns: ColumnDef<Dish>[] = [
    { id: 'select' },
    { accessorKey: 'name', header: 'Name' },
    { accessorKey: 'price', header: 'Price' },
  ];

  const table = createTable<Dish>({
    get data() {
      return page;
    },
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
    manualPagination: true,
    manualFiltering: true,
    manualSorting: true,
    get rowCount() {
      return all.length;
    },
    state: {
      get pagination() {
        return { ...pagination, pageSize };
      },
      get rowSelection() {
        return rowSelection;
      },
    },
    onPaginationChange: (u) => (pagination = typeof u === 'function' ? u(pagination) : u),
    onRowSelectionChange: (u) => (rowSelection = typeof u === 'function' ? u(rowSelection) : u),
  });
</script>

<Table.Root label="Dishes" rowNavigation>
  <Table.Header>
    <tr>
      <Table.Head>
        <Checkbox
          aria-label="Select page"
          checked={table.getIsAllPageRowsSelected()}
          indeterminate={table.getIsSomePageRowsSelected()}
          onCheckedChange={(on) => table.toggleAllPageRowsSelected(on)}
        />
      </Table.Head>
      <Table.Head>Name</Table.Head>
      <Table.Head numeric>Price</Table.Head>
    </tr>
  </Table.Header>
  <Table.Body>
    {#each table.getRowModel().rows as row (row.id)}
      <Table.Row interactive selected={row.getIsSelected()} aria-label={row.original.name}>
        <Table.Cell>
          <Checkbox
            aria-label="Select {row.original.name}"
            checked={row.getIsSelected()}
            onCheckedChange={(on) => row.toggleSelected(on)}
          />
        </Table.Cell>
        <Table.Cell><a href="#{row.id}" data-row-primary>{row.original.name}</a></Table.Cell>
        <Table.Cell numeric>{row.original.price}</Table.Cell>
      </Table.Row>
    {/each}
  </Table.Body>
</Table.Root>

<p data-testid="page">Page {table.getState().pagination.pageIndex + 1} of {table.getPageCount()}</p>
<p data-testid="selected">{Object.keys(rowSelection).sort().join(',')}</p>
<Button disabled={!table.getCanPreviousPage()} onclick={() => table.previousPage()}>Previous</Button
>
<Button disabled={!table.getCanNextPage()} onclick={() => table.nextPage()}>Next</Button>

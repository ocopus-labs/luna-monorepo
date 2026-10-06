<script lang="ts" module>
  export interface Dish {
    id: string;
    name: string;
    category: string;
    price: string;
    available: boolean;
    added: string;
    children?: Dish[];
  }
</script>

<script lang="ts">
  import {
    Button,
    DataTable,
    actionsColumn,
    createDataTable,
    type ColumnDef,
    type DataTableFeatures,
    type DataTableStatus,
    type TableState,
  } from '../../src';

  interface Props {
    rows: Dish[];
    features?: DataTableFeatures;
    mode?: 'client' | 'server';
    /** Server mode: the full list the "server" pages through. */
    initialState?: Partial<TableState>;
    status?: DataTableStatus;
    href?: boolean;
    expandable?: boolean;
    actions?: boolean;
    subRows?: boolean;
    virtual?: boolean;
    onChange?: (state: TableState) => void;
    onRetry?: () => void;
    onRemove?: (id: string) => void;
  }

  let {
    rows,
    features = {},
    mode = 'client',
    initialState,
    status = 'data',
    href = false,
    expandable = false,
    actions = false,
    subRows = false,
    virtual = false,
    onChange,
    onRetry,
    onRemove,
  }: Props = $props();

  let serverState = $state<Partial<TableState>>({});
  // Server mode: slice the list as an API would, using the table's own state.
  const page = $derived.by(() => {
    if (mode !== 'server') return rows;
    const p = serverState.pagination ?? { pageIndex: 0, pageSize: 2 };
    return rows.slice(p.pageIndex * p.pageSize, (p.pageIndex + 1) * p.pageSize);
  });

  // svelte-ignore state_referenced_locally
  const columns: ColumnDef<Dish>[] = [
    {
      accessorKey: 'name',
      header: 'Name',
      meta: { filter: { type: 'text' } },
    },
    {
      accessorKey: 'category',
      header: 'Category',
      meta: {
        filter: {
          type: 'select',
          options: [
            { value: 'Breakfast', label: 'Breakfast' },
            { value: 'Drinks', label: 'Drinks' },
          ],
        },
      },
    },
    {
      accessorKey: 'price',
      header: 'Price',
      meta: { numeric: true, exportValue: (d) => d.price },
      sortingFn: (a, b) => Number(a.original.price) - Number(b.original.price),
      cell: ({ getValue }) => `₹${getValue<string>()}`,
      aggregationFn: 'count',
      aggregatedCell: ({ getValue }) => `${getValue<number>()} items`,
    },
    {
      accessorKey: 'available',
      header: 'Available',
      meta: { filter: { type: 'boolean', trueLabel: 'Available', falseLabel: 'Sold out' } },
      cell: ({ getValue }) => (getValue<boolean>() ? 'Yes' : 'No'),
    },
    ...(actions
      ? [
          actionsColumn<Dish>({
            label: (d) => d.name,
            actions: (d) => [
              { label: 'Remove', variant: 'destructive', onSelect: () => onRemove?.(d.id) },
            ],
          }),
        ]
      : []),
  ];

  // svelte-ignore state_referenced_locally
  const model = createDataTable<Dish>({
    get data() {
      return page;
    },
    columns,
    getRowId: (d) => d.id,
    mode,
    get rowCount() {
      return rows.length;
    },
    features,
    initialState: { pagination: { pageIndex: 0, pageSize: 2 }, ...initialState },
    getSubRows: subRows ? (d) => d.children : undefined,
    getRowCanExpand: expandable ? () => true : undefined,
    selectAllMatching: async () => rows.map((r) => r.id),
    onStateChange: (next) => {
      serverState = next;
      onChange?.(next);
    },
  });
</script>

<DataTable
  {model}
  label="Dishes"
  {status}
  {onRetry}
  errorMessage="Can't reach the server."
  rowHref={href ? (d) => `/dishes/${d.id}` : undefined}
  virtual={virtual ? { estimateRowHeight: 40 } : false}
  maxHeight={virtual ? '300px' : null}
  exportFilename="dishes"
>
  {#snippet empty()}
    <p>No dishes yet</p>
    <Button>Add a dish</Button>
  {/snippet}
  {#snippet selectionBar({ count, ids })}
    <span data-testid="bar">{count}:{ids.join(',')}</span>
  {/snippet}
  {#snippet detail(row)}
    <p data-testid="detail">Details for {row.original.name}</p>
  {/snippet}
</DataTable>

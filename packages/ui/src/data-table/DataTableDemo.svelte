<script lang="ts" module>
  export interface DemoItem {
    id: string;
    name: string;
    category: string;
    price: string;
    available: boolean;
    added: string;
    orders: number;
  }

  const NAMES = [
    'Idli',
    'Masala dosa',
    'Medu vada',
    'Filter coffee',
    'Paneer tikka',
    'Dal makhani',
    'Butter naan',
    'Veg biryani',
    'Masala chai',
    'Sweet lassi',
    'Gulab jamun',
    'Rava kesari',
  ];
  const CATEGORIES = ['Breakfast', 'Mains', 'Breads', 'Drinks', 'Desserts'];

  /** Deterministic sample menu rows for stories. */
  export function demoRows(count: number): DemoItem[] {
    return Array.from({ length: count }, (_, i) => ({
      id: `item-${i + 1}`,
      name: `${NAMES[i % NAMES.length]}${i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ''}`,
      category: CATEGORIES[i % CATEGORIES.length]!,
      price: `${(35 + ((i * 37) % 400)).toFixed(0)}.${i % 2 ? '50' : '00'}`,
      available: i % 7 !== 3,
      added: `2026-${String((i % 9) + 1).padStart(2, '0')}-${String((i % 27) + 1).padStart(2, '0')}`,
      orders: (i * 53) % 900,
    }));
  }
</script>

<script lang="ts">
  import Badge from '../badge/Badge.svelte';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import { actionsColumn } from './columns';
  import { createDataTable, type DataTableFeatures } from './create-data-table.svelte';
  import DataTable from './DataTable.svelte';
  import { renderSnippet } from './render';
  import type { DataTableStatus, Density } from './types';
  import type { ColumnDef, Row, TableState } from '@tanstack/table-core';

  /**
   * Story-only: the shared DataTable over sample menu rows, with any mix of
   * features (not exported). Server mode slices the rows like an API would.
   */
  interface Props {
    count?: number;
    features?: DataTableFeatures;
    mode?: 'client' | 'server';
    status?: DataTableStatus;
    density?: Density;
    href?: boolean;
    actions?: boolean;
    detail?: boolean;
    cards?: boolean;
    virtual?: boolean;
    stickyHeader?: boolean;
    exportable?: boolean;
    initialState?: Partial<TableState>;
  }

  let {
    count = 12,
    features = {},
    mode = 'client',
    status = 'data',
    density = 'comfortable',
    href = false,
    actions = false,
    detail = false,
    cards = false,
    virtual = false,
    stickyHeader = false,
    exportable = false,
    initialState,
  }: Props = $props();

  // svelte-ignore state_referenced_locally
  const all = demoRows(count);
  let view = $state<Partial<TableState>>({});
  const page = $derived.by(() => {
    if (mode !== 'server') return all;
    const p = view.pagination ?? { pageIndex: 0, pageSize: 25 };
    const q = String(view.globalFilter ?? '').toLowerCase();
    const matched = all.filter((r) => !q || r.name.toLowerCase().includes(q));
    return matched.slice(p.pageIndex * p.pageSize, (p.pageIndex + 1) * p.pageSize);
  });

  // svelte-ignore state_referenced_locally
  const columns: ColumnDef<DemoItem>[] = [
    {
      accessorKey: 'name',
      header: 'Item',
      size: 240,
      meta: { primary: true, filter: { type: 'text', placeholder: 'Item name' } },
    },
    {
      accessorKey: 'category',
      header: 'Category',
      meta: {
        hideOnMobile: true,
        filter: {
          type: 'multi-select',
          options: CATEGORIES_OPTIONS(),
        },
      },
    },
    {
      accessorKey: 'price',
      header: 'Price',
      meta: { numeric: true, exportValue: (r) => r.price },
      sortingFn: (a, b) => Number(a.original.price) - Number(b.original.price),
      cell: ({ getValue }) => `₹${getValue<string>()}`,
      aggregationFn: 'count',
      aggregatedCell: ({ getValue }) => `${getValue<number>()} items`,
    },
    {
      accessorKey: 'orders',
      header: 'Orders',
      meta: { numeric: true, filter: { type: 'number-range' } },
    },
    {
      accessorKey: 'added',
      header: 'Added',
      meta: { filter: { type: 'date-range' } },
    },
    {
      accessorKey: 'available',
      header: 'Status',
      meta: {
        filter: {
          type: 'boolean',
          trueLabel: 'Available',
          falseLabel: 'Sold out',
          anyLabel: 'Any status',
        },
        exportValue: (r) => (r.available ? 'Available' : 'Sold out'),
      },
      cell: ({ row }) => renderSnippet(statusCell, row.original.available),
    },
    ...(actions
      ? [
          actionsColumn<DemoItem>({
            label: (r) => r.name,
            actions: () => [
              { label: 'Edit', icon: 'edit', onSelect: () => {} },
              { label: 'Duplicate', icon: 'copy', onSelect: () => {} },
              {
                label: 'Delete',
                icon: 'trash',
                variant: 'destructive',
                separatorBefore: true,
                onSelect: () => {},
              },
            ],
          }),
        ]
      : []),
  ];

  function CATEGORIES_OPTIONS() {
    return ['Breakfast', 'Mains', 'Breads', 'Drinks', 'Desserts'].map((c) => ({
      value: c,
      label: c,
    }));
  }

  // svelte-ignore state_referenced_locally
  const model = createDataTable<DemoItem>({
    get data() {
      return page;
    },
    columns,
    getRowId: (r) => r.id,
    mode,
    get rowCount() {
      const q = String(view.globalFilter ?? '').toLowerCase();
      return all.filter((r) => !q || r.name.toLowerCase().includes(q)).length;
    },
    features,
    initialState: { pagination: { pageIndex: 0, pageSize: 25 }, ...initialState },
    getRowCanExpand: detail ? () => true : undefined,
    selectAllMatching: async () => all.map((r) => r.id),
    onStateChange: (next) => (view = next),
  });
</script>

{#snippet statusCell(available: boolean)}
  <Badge tone={available ? 'success' : 'neutral'}>{available ? 'Available' : 'Sold out'}</Badge>
{/snippet}

{#snippet card(row: Row<DemoItem>)}
  <div class="flex items-center justify-between gap-3">
    <div class="flex min-w-0 flex-col">
      <span class="truncate font-medium">{row.original.name}</span>
      <span class="text-xs text-muted-foreground">{row.original.category}</span>
    </div>
    <span class="font-medium tabular-nums">₹{row.original.price}</span>
  </div>
{/snippet}

<DataTable
  {model}
  cardRow={cards ? card : undefined}
  label="Menu items"
  {status}
  {density}
  {stickyHeader}
  maxHeight={virtual || stickyHeader ? '420px' : null}
  virtual={virtual ? { estimateRowHeight: density === 'compact' ? 40 : 56 } : false}
  stickyFirstColumn="mobile"
  rowHref={href ? (r) => `#${r.id}` : undefined}
  exportFilename={exportable ? 'menu-items' : null}
  errorMessage="Can't reach the server. Check your connection and try again."
  onRetry={() => {}}
>
  {#snippet toolbarEnd()}
    <Button><Icon name="plus" size={16} /> Add item</Button>
  {/snippet}
  {#snippet empty()}
    <div class="flex flex-col items-start gap-3 py-8">
      <h2 class="text-lg font-semibold">Add your first item</h2>
      <p class="text-sm text-muted-foreground">It shows on your POS as soon as you save.</p>
      <Button>Add item</Button>
    </div>
  {/snippet}
  {#snippet selectionBar({ count: selected })}
    <Button variant="outline" size="sm">Mark sold out ({selected})</Button>
  {/snippet}
  {#snippet detail(row)}
    <p class="text-sm text-muted-foreground">
      {row.original.name} has had {row.original.orders} orders since {row.original.added}.
    </p>
  {/snippet}
</DataTable>

<script lang="ts">
  import type { ColumnDef } from '@tanstack/table-core';
  import Button from '../button/Button.svelte';
  import { PageEmpty, foldRows, namesText } from '../page';
  import {
    actionsColumn,
    countColumn,
    createDataTable,
    moneyColumn,
    textColumn,
    type DataTableStatus,
  } from '../data-table';
  import DataTable from '../data-table/DataTable.svelte';

  /** Storybook only: the DataTable v2 behaviours over HQ outlet rows. */
  interface Outlet {
    id: string;
    name: string;
    city: string;
    owed: string;
    overdue: string;
    onOrder: string;
    pos: number;
    late: number;
  }

  interface Props {
    status?: DataTableStatus;
    selected?: string[];
    density?: 'comfortable' | 'compact';
    money?: boolean;
    currency?: string;
    server?: boolean;
    search?: string;
  }

  let {
    status = 'data',
    selected = [],
    density = 'comfortable',
    money = true,
    currency = 'INR',
    server = false,
    search = '',
  }: Props = $props();

  const o = (
    id: string,
    name: string,
    owed: string,
    overdue: string,
    onOrder: string,
    pos: number,
    late = 0,
  ): Outlet => ({ id, name, city: 'Mumbai', owed, overdue, onOrder, pos, late });

  const ALL: Outlet[] = [
    o('bandra', 'Trendz Bandra', '742044.00', '125000.00', '310000.00', 3, 1),
    o('andheri', 'Trendz Andheri West', '1250000.00', '0.00', '98000.00', 2),
    o('pune', 'Trendz Koregaon Park', '96000.00', '0.00', '0.00', 0),
    o('colaba', 'Trendz Colaba', '0.00', '0.00', '0.00', 0),
    o('dadar', 'Trendz Dadar', '0.00', '0.00', '0.00', 0),
    o('powai', 'Trendz Powai', '0.00', '0.00', '0.00', 0),
    o('thane', 'Trendz Thane', '0.00', '0.00', '0.00', 0),
  ];

  const split = foldRows(ALL, (r) => Number(r.owed) === 0 && r.pos === 0);
  const folded = `Nothing open at ${split.folded.length} outlets: ${namesText(split.folded.map((r) => r.name))}.`;
  const cur = () => currency;

  // svelte-ignore state_referenced_locally
  const columns: ColumnDef<Outlet>[] = [
    textColumn<Outlet>({
      id: 'name',
      header: 'Outlet',
      value: (r) => r.name,
      sub: (r) => r.city,
      primary: true,
    }),
    ...(money
      ? [
          moneyColumn<Outlet>({
            id: 'onOrder',
            header: 'On order',
            amount: (r) => r.onOrder,
            currency: cur,
            sub: (r) => (r.pos ? `${r.pos} POs${r.late ? ` · ${r.late} late` : ''}` : null),
          }),
          moneyColumn<Outlet>({ id: 'owed', header: 'Owed', amount: (r) => r.owed, currency: cur }),
          moneyColumn<Outlet>({
            id: 'overdue',
            header: 'Past due',
            amount: (r) => r.overdue,
            currency: cur,
            tone: (r) => (Number(r.overdue) > 0 ? 'warning' : 'default'),
          }),
        ]
      : [
          countColumn<Outlet>({ id: 'pos', header: 'Open POs', count: (r) => r.pos }),
          countColumn<Outlet>({ id: 'late', header: 'Late', count: (r) => r.late }),
        ]),
    actionsColumn<Outlet>({
      label: (r) => r.name,
      actions: (r) => [
        { label: 'Open purchase orders', icon: 'receipts', href: `#po-${r.id}` },
        { label: 'Open payables', icon: 'payments', href: `#pay-${r.id}` },
        {
          label: 'Stop ordering',
          icon: 'close',
          variant: 'destructive',
          separatorBefore: true,
          onSelect: () => {},
        },
      ],
    }),
  ];

  // svelte-ignore state_referenced_locally
  const model = createDataTable<Outlet>({
    get data() {
      return server ? split.rows.slice(0, 2) : split.rows;
    },
    columns,
    getRowId: (r) => r.id,
    mode: server ? 'server' : 'client',
    rowCount: server ? 41 : undefined,
    features: {
      sorting: true,
      selection: true,
      globalFilter: true,
      pagination: server ? { pageSizes: [25, 50] } : false,
    },
    initialState: {
      rowSelection: Object.fromEntries(selected.map((id) => [id, true])),
      globalFilter: search,
      pagination: { pageIndex: 0, pageSize: 25 },
    },
  });
</script>

<div class="max-w-[55.625rem]">
  <DataTable
    {model}
    label="Outlets"
    {status}
    {density}
    stickyFirstColumn
    selectionPlacement="toolbar"
    folded={search ? null : folded}
    errorMessage="The outlets didn’t load. Figures above are still current."
    onRetry={() => {}}
    rowHref={(r) => `#outlet-${r.id}`}
  >
    {#snippet empty()}
      <PageEmpty
        kind="first-run"
        title="No purchase orders yet"
        description="When outlets order from suppliers, each outlet's figures show here."
        action={{ label: 'New purchase order', href: '#new', icon: 'plus' }}
      />
    {/snippet}
    {#snippet selectionBar()}
      <Button variant="ghost" size="sm">Send reminder</Button>
      <Button variant="ghost" size="sm">Export</Button>
    {/snippet}
  </DataTable>
</div>

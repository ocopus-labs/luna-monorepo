<script lang="ts" module>
  export interface Outlet {
    id: string;
    name: string;
    city: string;
    currency: string;
    owed: string;
    overdue: string;
    pos: number;
  }
</script>

<script lang="ts">
  import {
    DataTable,
    actionsColumn,
    countColumn,
    createDataTable,
    foldRows,
    moneyColumn,
    namesText,
    textColumn,
    type ColumnDef,
    type DataTableStatus,
  } from '../../src';

  interface Props {
    rows: Outlet[];
    status?: DataTableStatus;
    placement?: 'floating' | 'toolbar';
    fold?: boolean;
    density?: 'comfortable' | 'compact';
  }

  let { rows, status = 'data', placement = 'floating', fold = false, density }: Props = $props();

  const split = $derived(
    fold ? foldRows(rows, (o) => Number(o.owed) === 0 && o.pos === 0) : { rows, folded: [] },
  );
  const folded = $derived(
    split.folded.length > 0
      ? `Nothing open at ${split.folded.length} outlets: ${namesText(split.folded.map((o) => o.name))}`
      : null,
  );

  const columns: ColumnDef<Outlet>[] = [
    textColumn<Outlet>({
      id: 'name',
      header: 'Outlet',
      value: (o) => o.name,
      sub: (o) => o.city,
      primary: true,
    }),
    moneyColumn<Outlet>({
      id: 'owed',
      header: 'Owed',
      amount: (o) => o.owed,
      currency: (o) => o.currency,
      sub: (o) => (o.pos ? `${o.pos} POs` : null),
    }),
    moneyColumn<Outlet>({
      id: 'overdue',
      header: 'Past due',
      amount: (o) => o.overdue,
      currency: (o) => o.currency,
      tone: (o) => (Number(o.overdue) > 0 ? 'warning' : 'default'),
    }),
    countColumn<Outlet>({ id: 'pos', header: 'Open POs', count: (o) => o.pos, unit: 'POs' }),
    actionsColumn<Outlet>({
      label: (o) => o.name,
      actions: (o) => [{ label: 'Open purchase orders', href: `#po-${o.id}` }],
    }),
  ];

  const model = createDataTable<Outlet>({
    get data() {
      return split.rows;
    },
    columns,
    getRowId: (o) => o.id,
    features: { sorting: true, selection: true },
  });
</script>

<DataTable
  {model}
  label="Outlets"
  {status}
  stickyFirstColumn
  selectionPlacement={placement}
  {folded}
  {density}
/>

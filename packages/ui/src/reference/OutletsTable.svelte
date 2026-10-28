<script lang="ts">
  import type { ColumnDef } from '@tanstack/table-core';
  import { DataTable, actionsColumn, createDataTable, renderSnippet } from '../data-table';
  import { Cell, countText, moneyText } from '../page';
  import type { PurchasingOutlet } from './purchasing-data';

  /**
   * Storybook only: HQ › Purchasing's outlet table on the shared `DataTable`
   * (UI-1 Report reference). Sorting, the sticky outlet column and the row
   * menu are the table's; each cell is one value plus one sub-line, zeros
   * are quiet, and all-zero outlets never reach the table (the page folds
   * them into its footnote).
   */
  interface Props {
    rows: readonly PurchasingOutlet[];
    money: boolean;
  }

  let { rows, money }: Props = $props();

  const rupees = (v: string | null) =>
    moneyText(v, 'INR', { compactFrom: Infinity }) ?? { short: '—', exact: '' };
  const n = (v: string | null) => Number(v ?? 0);
  const day = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';

  // svelte-ignore state_referenced_locally
  const columns: ColumnDef<PurchasingOutlet>[] = [
    {
      accessorKey: 'name',
      header: 'Outlet',
      meta: { primary: true, label: 'Outlet' },
      cell: ({ row }) => renderSnippet(outletCell, row.original),
    },
    {
      id: 'onOrder',
      accessorFn: (o) => (money ? n(o.openPoValue) : o.openPos),
      header: 'On order',
      meta: { numeric: true, label: 'On order' },
      cell: ({ row }) => renderSnippet(onOrderCell, row.original),
    },
    {
      id: 'toBill',
      accessorFn: (o) => (money ? n(o.receiptsToBillValue) : o.receiptsToBill),
      header: 'Received, not billed',
      meta: { numeric: true, label: 'Received, not billed' },
      cell: ({ row }) => renderSnippet(toBillCell, row.original),
    },
    {
      id: 'owed',
      accessorFn: (o) => (money ? n(o.balance) : o.suppliersOwed),
      header: money ? 'Owed' : 'Suppliers owed',
      meta: { numeric: true, label: 'Owed' },
      cell: ({ row }) => renderSnippet(owedCell, row.original),
    },
    {
      id: 'overdue',
      accessorFn: (o) => (money ? n(o.overdue) : o.suppliersOverdue),
      header: 'Past due',
      meta: { numeric: true, label: 'Past due' },
      cell: ({ row }) => renderSnippet(overdueCell, row.original),
    },
    actionsColumn<PurchasingOutlet>({
      label: (o) => o.name,
      actions: (o) => [
        { label: 'Open purchase orders', icon: 'receipts', onSelect: () => {} },
        { label: 'Open payables', icon: 'payments', onSelect: () => {} },
        ...(o.awaitingApproval
          ? [{ label: 'Review the approval', icon: 'approval' as const, onSelect: () => {} }]
          : []),
      ],
    }),
  ];

  const model = createDataTable<PurchasingOutlet>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (o) => o.businessId,
    features: { sorting: true },
    initialState: { sorting: [{ id: 'owed', desc: true }] },
  });
</script>

{#snippet outletCell(o: PurchasingOutlet)}
  <Cell
    strong
    value={o.name}
    sub={[
      o.kind === 'warehouse' ? 'Warehouse' : null,
      o.awaitingApproval ? `${o.awaitingApproval} to approve` : null,
      o.draftPos ? `${o.draftPos} draft` : null,
    ]
      .filter(Boolean)
      .join(' · ') || null}
  />
{/snippet}

{#snippet onOrderCell(o: PurchasingOutlet)}
  <Cell
    numeric
    value={money ? rupees(o.openPoValue).short : countText(o.openPos)}
    exact={money ? rupees(o.openPoValue).exact : null}
    quiet={o.openPos === 0}
    sub={o.openPos
      ? [
          money ? `${o.openPos} PO${o.openPos > 1 ? 's' : ''}` : null,
          o.overduePos ? `${o.overduePos} late` : null,
        ]
          .filter(Boolean)
          .join(' · ') || null
      : null}
  />
{/snippet}

{#snippet toBillCell(o: PurchasingOutlet)}
  <Cell
    numeric
    value={o.receiptsToBill === 0
      ? '—'
      : money
        ? rupees(o.receiptsToBillValue).short
        : countText(o.receiptsToBill)}
    quiet={o.receiptsToBill === 0}
    sub={o.receiptsToBill
      ? `${money ? `${o.receiptsToBill} receipts · ` : ''}since ${day(o.oldestReceiptToBill)}`
      : null}
  />
{/snippet}

{#snippet owedCell(o: PurchasingOutlet)}
  <Cell
    numeric
    value={o.suppliersOwed === 0
      ? '—'
      : money
        ? rupees(o.balance).short
        : countText(o.suppliersOwed)}
    exact={money ? rupees(o.balance).exact : null}
    quiet={o.suppliersOwed === 0}
    sub={o.suppliersOwed && money
      ? `${o.suppliersOwed} supplier${o.suppliersOwed > 1 ? 's' : ''}`
      : null}
  />
{/snippet}

{#snippet overdueCell(o: PurchasingOutlet)}
  <Cell
    numeric
    value={o.suppliersOverdue === 0
      ? '—'
      : money
        ? rupees(o.overdue).short
        : countText(o.suppliersOverdue)}
    tone="warning"
    quiet={o.suppliersOverdue === 0}
    sub={o.suppliersOverdue && money
      ? `${o.suppliersOverdue} supplier${o.suppliersOverdue > 1 ? 's' : ''}`
      : null}
  />
{/snippet}

<DataTable {model} label="Purchasing by outlet" stickyFirstColumn rowHref={() => '#outlet'} />

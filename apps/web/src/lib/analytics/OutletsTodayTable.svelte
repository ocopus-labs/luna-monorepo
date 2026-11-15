<script lang="ts">
  import type { OutletToday } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import {
    DataTable,
    countColumn,
    createDataTable,
    moneyColumn,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { tenantBase } from '$lib/tenant/paths';

  /**
   * The caller's outlets today on the shared `DataTable`: name ("Closed"
   * under it when it is), orders, and net sales in each outlet's own currency
   * when any row shows money. A row opens that outlet's dashboard. The
   * column set is fixed at creation, so the parent keys this on `money`.
   */
  interface Props {
    rows: readonly OutletToday[];
    money: boolean;
    label: string;
    /** A search box across the outlets (the "See all" sheet). */
    search?: boolean;
    /** The quiet outlets folded into one sentence under the rows. */
    folded?: string | null;
  }
  let { rows, money, label, search = false, folded = null }: Props = $props();

  // svelte-ignore state_referenced_locally
  const columns: ColumnDef<OutletToday>[] = [
    textColumn<OutletToday>({
      id: 'name',
      header: m.dash_outlets_col_outlet(),
      value: (o) => o.name,
      // Exceptions only (archetypes §4): "Closed", never "Open" on every row.
      sub: (o) => (o.isOpenNow ? null : m.dash_outlets_closed()),
      primary: true,
      // CQ-19 (VE-20): in the phone's sheet a long outlet name wraps, so
      // Net sales stays on screen.
      wrap: true,
    }),
    countColumn<OutletToday>({
      id: 'orders',
      header: m.dash_outlets_col_orders(),
      count: (o) => o.orders,
    }),
    ...(money
      ? [
          moneyColumn<OutletToday>({
            id: 'netSales',
            header: m.dash_outlets_col_sales(),
            amount: (o) => o.netSales,
            currency: (o) => o.currency,
            sub: (o) => (o.netSales === null ? m.dash_outlets_sales_hidden() : null),
          }),
        ]
      : []),
  ];

  // svelte-ignore state_referenced_locally
  const model = createDataTable<OutletToday>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (o) => o.businessId,
    features: search
      ? { sorting: true, globalFilter: { placeholder: m.dash_outlets_search() } }
      : {},
  });
</script>

<DataTable
  {model}
  {label}
  {folded}
  density="compact"
  rowHref={(o) => `${tenantBase(o.type, o.slug)}/dashboard`}
/>

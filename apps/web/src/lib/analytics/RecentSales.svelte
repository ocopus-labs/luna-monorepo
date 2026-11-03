<script lang="ts">
  import { formatTime, type HomeData, type OverviewData } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import {
    DataTable,
    createDataTable,
    moneyColumn,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { orderStatus, placeLabel, shortNumber, sourceLabel } from '$lib/orders/format';

  /**
   * The dashboard's recent sales on the shared `DataTable` (archetypes §4,
   * the Overview reference): the bill (time · source under it), where it
   * was, and its amount for revenue roles only (STAFF never get money;
   * the column isn't there). Status is an exception tag: "Completed" is
   * never written on every row. A bill taken on this device and not sent
   * yet has no page to open. The column set is fixed at creation, so the
   * parent keys this on `money`.
   */
  type Recent = HomeData['recentOrders'][number];
  interface Props {
    rows: readonly Recent[];
    amounts: OverviewData['recentOrders'] | undefined;
    money: boolean;
    currency: string;
    timeZone: string;
    base: string;
    label: string;
  }
  let { rows, amounts, money, currency, timeZone, base, label }: Props = $props();

  const byId = $derived(new Map((amounts ?? []).map((r) => [r.id, r] as const)));
  const local = (r: Recent) => 'notSent' in r;

  // svelte-ignore state_referenced_locally
  const columns: ColumnDef<Recent>[] = [
    textColumn<Recent>({
      id: 'bill',
      header: m.dash_recent_col_bill(),
      value: (r) => (local(r) ? r.orderNumber : shortNumber(r)),
      sub: (r) =>
        local(r)
          ? m.dash_on_this_device({ time: formatTime(r.createdAt, { timeZone }) })
          : [formatTime(r.createdAt, { timeZone }), sourceLabel(r)].filter(Boolean).join(' · '),
      primary: true,
    }),
    textColumn<Recent>({
      id: 'where',
      header: m.dash_recent_col_where(),
      value: (r) => placeLabel(r),
      tag: (r) =>
        local(r)
          ? m.dash_waiting_to_send()
          : r.status === 'completed'
            ? null
            : orderStatus(r.status).label,
    }),
    ...(money
      ? [
          moneyColumn<Recent>({
            id: 'amount',
            header: m.dash_recent_col_amount(),
            amount: (r) => byId.get(r.id)?.total ?? null,
            currency: (r) => byId.get(r.id)?.currency ?? currency,
          }),
        ]
      : []),
  ];

  // svelte-ignore state_referenced_locally
  const model = createDataTable<Recent>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (r) => r.id,
  });
</script>

<div data-recent>
  <DataTable
    {model}
    {label}
    density="compact"
    rowHref={(r) => (local(r) ? null : `${base}/orders/${r.id}`)}
  />
</div>

<script lang="ts">
  import { callNumber, type DrawerMovement } from '@ocopus/client-core';
  import {
    Button,
    DataTable,
    actionsColumn,
    createDataTable,
    moneyColumn,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { MOVEMENT_LABELS, clock } from './format';

  /**
   * Cash movements of a session (finance-brief §5.2; UI-4d on `DataTable`):
   * what moved, when, by whom and for which order ("#9C93", the number staff
   * call, not the internal id), newest first, from the server's list. The
   * first 12 show; the rest on request.
   */
  interface Props {
    movements: readonly DrawerMovement[];
    currency: string;
    timezone: string;
    tenant: string;
    caption?: string;
  }
  let { movements, currency, timezone, tenant, caption }: Props = $props();

  const LIMIT = 12;
  let all = $state(false);
  const shown = $derived(all ? movements : movements.slice(0, LIMIT));
  const kind = (mv: DrawerMovement) => MOVEMENT_LABELS[mv.kind]?.() ?? mv.kind;
  const orderRef = (mv: DrawerMovement) =>
    mv.orderNumber ? `#${callNumber({ orderNumber: mv.orderNumber })}` : null;

  const columns: ColumnDef<DrawerMovement>[] = [
    textColumn<DrawerMovement>({
      id: 'kind',
      header: m.finance_col_type(),
      value: kind,
      sub: (mv) => clock(mv.performedAt, timezone),
      tag: (mv) => (mv.late ? m.fin_u4_drawer_late() : null),
      primary: true,
      def: { enableSorting: false },
    }),
    textColumn<DrawerMovement>({
      id: 'order',
      header: m.finance_col_order(),
      value: (mv) => orderRef(mv) ?? '',
      sub: (mv) => mv.performedBy?.name ?? null,
      def: { enableSorting: false },
    }),
    moneyColumn<DrawerMovement>({
      id: 'amount',
      header: m.finance_col_amount(),
      amount: (mv) => mv.amount,
      currency: () => currency,
      tone: (mv) => (mv.amount < 0 ? 'destructive' : 'default'),
      def: { enableSorting: false },
    }),
    actionsColumn<DrawerMovement>({
      label: (mv) => `${kind(mv)} ${orderRef(mv) ?? ''}`.trim(),
      actions: (mv) =>
        mv.orderId
          ? [{ label: m.fin_u4_open_order(), href: `${tenant}/orders/${mv.orderId}` }]
          : [],
    }),
  ];
  const model = createDataTable<DrawerMovement>({
    get data() {
      return [...shown];
    },
    columns,
    getRowId: (mv) => `${mv.id}-${mv.performedAt}`,
  });
</script>

{#if movements.length === 0}
  <p class="border-y py-4 text-[0.875rem] text-muted-foreground">
    {m.finance_movements_empty()}
  </p>
{:else}
  <DataTable
    {model}
    label={caption ?? m.finance_movements_caption()}
  />
  {#if movements.length > LIMIT}
    <Button variant="ghost" size="touch" class="self-start" onclick={() => (all = !all)}>
      {all ? m.finance_show_fewer() : m.finance_show_all({ count: movements.length })}
    </Button>
  {/if}
{/if}

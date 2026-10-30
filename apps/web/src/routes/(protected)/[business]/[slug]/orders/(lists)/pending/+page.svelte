<script lang="ts">
  import AppOrderChip from '$lib/orders/AppOrderChip.svelte';
  import {
    browserStorage,
    readPendingView,
    toSectionState,
    writePendingView,
    type OrderView,
    type PendingView,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    DataTable,
    DropdownMenu,
    IconButton,
    PageEmpty,
    Section,
    SegmentedControl,
    createDataTable,
    renderSnippet,
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { reprintKot } from '@ocopus/client-core';
  import { goto } from '$app/navigation';
  import AgeText from '$lib/orders/AgeText.svelte';
  import {
    itemCount,
    itemsSummary,
    paymentStatus,
    placeLabel,
    shortNumber,
    sourceLabel,
  } from '$lib/orders/format';
  import OpenOrderRow from '$lib/orders/OpenOrderRow.svelte';
  import OrderPeek from '$lib/orders/OrderPeek.svelte';
  import { MediaQuery } from 'svelte/reactivity';
  import OrderVerb from '$lib/orders/OrderVerb.svelte';
  import Readiness from '$lib/orders/Readiness.svelte';
  import { activeQuery, getWorkspace, openOrders, refreshLive } from '$lib/orders/workspace';
  import { money } from '$lib/pos/money';
  import { m } from '@ocopus/i18n/messages';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * Open orders (orders-kds-brief §5; ORD-FR-07, -08, -14). Everything on the
   * floor from `orders/active`, oldest first: search and the type tabs run
   * over that full, unpaginated result. Each row offers only its one legal
   * next step (ORD-FR-01). Below 640 px the table becomes stacked rows with
   * the action at the thumb edge. "By table" groups dine-in orders under
   * their table (device preference). UI-4d: the type tabs and "By table"
   * show only where there are tables, the Kitchen column only where there
   * is a kitchen; a shop sees one plain list.
   */
  const w = getWorkspace();
  const o = $derived(w.page);
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const refresh = () => refreshLive(queryClient, o.businessId);

  const vertical = $derived(businessVertical());
  const active = createQuery(() => activeQuery(w));
  const all = $derived(
    openOrders(active.data).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  );

  type TypeFilter = 'all' | 'dine_in' | 'takeaway' | 'delivery';
  let type = $state<TypeFilter>('all');
  const counts = $derived({
    all: all.length,
    dine_in: all.filter((x) => x.orderType === 'dine_in').length,
    takeaway: all.filter((x) => x.orderType === 'takeaway').length,
    delivery: all.filter((x) => x.orderType === 'delivery').length,
  });
  const tables = $derived(o.access.tables);
  const rows = $derived(type === 'all' || !tables ? all : all.filter((x) => x.orderType === type));
  let stored = $state<PendingView>(readPendingView(browserStorage()));
  const view = $derived<PendingView>(tables ? stored : 'table');
  const grouped = $derived.by(() => {
    if (view !== 'by-table') return null;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const tables = new Map<string, OrderView[]>();
    const rest: OrderView[] = [];
    for (const r of rows) {
      if (r.orderType === 'dine_in' && r.tableNumber)
        tables.set(r.tableNumber, [...(tables.get(r.tableNumber) ?? []), r]);
      else rest.push(r);
    }
    return {
      tables: [...tables.entries()].sort(([a], [b]) =>
        a.localeCompare(b, undefined, { numeric: true }),
      ),
      rest,
    };
  });

  const section = $derived(toSectionState(active, { isEmpty: () => all.length === 0 }));
  const takePayment = (order: OrderView) => goto(`${o.tenant}/orders/${order.id}?pay=1`);

  // ORD-FR-78 peek: at 1280 px and wider a row opens beside the list (a
  // modified click, or a narrower screen, still goes to the order page).
  const wide = new MediaQuery('min-width: 1280px', false);
  let peekId = $state<string | null>(null);
  let peekOpen = $state(false);
  const peekInitial = $derived(all.find((x) => x.id === peekId) ?? null);
  function peekClick(event: MouseEvent) {
    if (!wide.current || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>(
      'a[data-row-primary]',
    );
    const id = link?.getAttribute('href')?.split('/orders/')[1]?.split(/[?#]/)[0];
    if (!id) return;
    event.preventDefault();
    peekId = id;
    peekOpen = true;
  }

  async function kot(order: OrderView) {
    try {
      await reprintKot(w.client, o.businessId, order.id);
      toast.success(m.orders_kot_sent_for({ number: shortNumber(order) }));
    } catch (failure) {
      toast.error(m.orders_detail_couldnt_reprint(), { description: (failure as Error).message });
    }
  }

  const columns = $derived<ColumnDef<OrderView>[]>([
    {
      id: 'order',
      header: m.orders_col_order(),
      accessorFn: (r) =>
        `${r.orderNumber} ${r.tableNumber ?? ''} ${r.lines.map((l) => l.name).join(' ')}`,
      meta: { primary: true, label: m.orders_col_order() },
      cell: ({ row }) => renderSnippet(orderCell, row.original),
    },
    {
      id: 'items',
      header: m.orders_items_label(),
      accessorFn: (r) => itemCount(r),
      meta: {
        label: m.orders_items_label(),
        headerClass: 'max-xl:hidden',
        cellClass: 'max-xl:hidden',
      },
      cell: ({ row }) => renderSnippet(itemsCell, row.original),
    },
    ...(o.access.kitchen
      ? [
          {
            id: 'kitchen',
            header: m.orders_col_kitchen(),
            accessorFn: (r: OrderView) => r.status,
            meta: { label: m.orders_col_kitchen() },
            cell: ({ row }: { row: { original: OrderView } }) =>
              renderSnippet(kitchenCell, row.original),
          } satisfies ColumnDef<OrderView>,
        ]
      : []),
    {
      id: 'age',
      header: m.orders_col_age(),
      accessorFn: (r) => Date.parse(r.createdAt),
      meta: { label: m.orders_col_age() },
      cell: ({ row }) => renderSnippet(ageCell, row.original),
    },
    {
      id: 'payment',
      header: m.orders_col_payment(),
      accessorFn: (r) => r.paymentStatus,
      meta: {
        label: m.orders_col_payment(),
        headerClass: 'max-lg:hidden',
        cellClass: 'max-lg:hidden',
      },
      cell: ({ row }) => renderSnippet(paymentCell, row.original),
    },
    {
      id: 'total',
      header: m.orders_total(),
      accessorFn: (r) => Number(r.pricing.totalMinor),
      meta: { numeric: true, label: m.orders_total() },
      cell: ({ row }) => money(row.original.pricing.totalMinor, row.original.currency),
    },
    {
      id: 'actions',
      header: () => '',
      enableSorting: false,
      meta: { label: m.orders_col_actions(), align: 'end' },
      cell: ({ row }) => renderSnippet(actionsCell, row.original),
    },
  ]);

  const model = createDataTable<OrderView>({
    get data() {
      return rows;
    },
    get columns() {
      return columns;
    },
    getRowId: (r) => r.id,
    mode: 'client',
    features: {
      // A getter: the table reads it when it renders, in the UI language.
      get globalFilter() {
        return { placeholder: m.orders_search_placeholder({ vertical }) };
      },
      sorting: true,
    },
  });
</script>

{#snippet orderCell(r: OrderView)}
  {@const source = sourceLabel(r)}
  <span class="flex min-w-0 flex-col">
    <span class="flex items-center gap-2">
      <span class="text-[1.0625rem] leading-6 font-semibold tracking-tight tabular-nums"
        >{shortNumber(r)}</span
      >
      {#if source}<Badge tone="info" class="h-5 px-1.5">{source}</Badge>{/if}
      {#if r.channel}<AppOrderChip
          channel={r.channel}
          externalOrderId={r.externalOrderId}
          size="sm"
        />{/if}
    </span>
    <span class="truncate text-[0.8125rem] text-muted-foreground">{placeLabel(r)}</span>
  </span>
{/snippet}

{#snippet itemsCell(r: OrderView)}
  <span class="block max-w-64 truncate text-sm text-muted-foreground">{itemsSummary(r)}</span>
{/snippet}

{#snippet kitchenCell(r: OrderView)}
  <Readiness order={r} />
{/snippet}

{#snippet ageCell(r: OrderView)}
  <AgeText from={r.createdAt} target={r.targetAt} now={now.current} />
{/snippet}

{#snippet paymentCell(r: OrderView)}
  {@const pay = paymentStatus(r.paymentStatus)}
  <span class="flex flex-col">
    <span class="text-sm">{pay.label}</span>
    {#if r.balanceDueMinor > 0n}<span class="text-[0.8125rem] text-muted-foreground tabular-nums"
        >{m.orders_amount_due({ amount: money(r.balanceDueMinor, r.currency) })}</span
      >{/if}
  </span>
{/snippet}

{#snippet actionsCell(r: OrderView)}
  <span class="flex items-center justify-end gap-1">
    {#if o.access.changeStatus}
      <OrderVerb
        size="md"
        order={r}
        businessId={o.businessId}
        client={w.client}
        onChanged={refresh}
        onTakePayment={o.access.pay ? takePayment : undefined}
      />
    {/if}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <IconButton
            {...props}
            label={m.orders_more_for_order({ number: shortNumber(r) })}
            icon="more"
            variant="ghost"
          />
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="end">
        <DropdownMenu.Item onSelect={() => goto(`${o.tenant}/orders/${r.id}`)}
          >{m.orders_open_order()}</DropdownMenu.Item
        >
        {#if o.access.pay && r.balanceDueMinor > 0n}
          <DropdownMenu.Item onSelect={() => takePayment(r)}
            >{m.orders_take_payment()}</DropdownMenu.Item
          >
        {/if}
        {#if o.access.reprintKot}
          <DropdownMenu.Item onSelect={() => kot(r)}>{m.orders_reprint_kot()}</DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  </span>
{/snippet}

{#snippet row(r: OrderView)}
  <OpenOrderRow
    order={r}
    href="{o.tenant}/orders/{r.id}"
    now={now.current}
    businessId={o.businessId}
    client={w.client}
    canAct={o.access.changeStatus}
    onChanged={refresh}
    onTakePayment={o.access.pay ? takePayment : undefined}
  />
{/snippet}

<svelte:head
  ><title>{m.orders_page_title({ label: m.orders_open_orders(), business: o.businessName })}</title
  ></svelte:head
>

<div class="flex flex-col gap-6">
  {#if tables}
    <div class="flex flex-wrap items-center justify-between gap-3">
      <SegmentedControl
        aria-label={m.orders_type_label()}
        size="touch"
        bind:value={type}
        options={[
          { value: 'all', label: m.common_all(), count: counts.all },
          { value: 'dine_in', label: orderTypeLabel('dine_in'), count: counts.dine_in },
          { value: 'takeaway', label: orderTypeLabel('takeaway'), count: counts.takeaway },
          ...(counts.delivery > 0
            ? [{ value: 'delivery', label: orderTypeLabel('delivery'), count: counts.delivery }]
            : []),
        ]}
      />
      <SegmentedControl
        aria-label={m.orders_layout_label()}
        value={view}
        onValueChange={(v) => {
          stored = v as PendingView;
          writePendingView(browserStorage(), stored);
        }}
        options={[
          { value: 'table', label: m.orders_layout_list(), icon: 'orders' },
          { value: 'by-table', label: m.orders_layout_by_table(), icon: 'tables' },
        ]}
      />
    </div>
  {/if}

  {#if section.status === 'forbidden'}
    <PageEmpty
      kind="restricted"
      title={m.orders_open_forbidden_title()}
      description={m.orders_open_forbidden_body()}
    />
  {:else if grouped && section.status === 'data'}
    <div class="flex flex-col gap-8">
      {#each grouped.tables as [table, orders] (table)}
        {@const due = orders.reduce((n, x) => n + x.balanceDueMinor, 0n)}
        <Section
          title={m.orders_table_section({ table })}
          description={due > 0n
            ? m.orders_group_count_due({ count: orders.length, amount: money(due, o.currency) })
            : m.orders_group_count({ count: orders.length })}
        >
          <ul class="flex flex-col divide-y">
            {#each orders as r (r.id)}<li>{@render row(r)}</li>{/each}
          </ul>
        </Section>
      {/each}
      {#if grouped.rest.length > 0}
        <Section title={m.orders_takeaway_delivery()}>
          <ul class="flex flex-col divide-y">
            {#each grouped.rest as r (r.id)}<li>{@render row(r)}</li>{/each}
          </ul>
        </Section>
      {/if}
    </div>
  {:else}
    <div onclickcapture={peekClick}>
      <DataTable
        {model}
        label={m.orders_open_orders()}
        status={section.status === 'loading'
          ? 'loading'
          : section.status === 'error'
            ? 'error'
            : section.status === 'empty'
              ? 'empty'
              : 'data'}
        errorMessage={section.status === 'error' ? section.error.message : undefined}
        onRetry={() => active.refetch()}
        retrying={active.isFetching}
        rowHref={(r) => `${o.tenant}/orders/${r.id}`}
        rowLabel={(r) => m.orders_order_number({ number: shortNumber(r) })}
        skeletonRows={6}
      >
        {#snippet cardRow(r)}{@render row(r.original)}{/snippet}
        {#snippet empty()}
          <PageEmpty
            kind="first-run"
            icon="orders"
            title={m.orders_open_empty_title()}
            description={m.orders_open_empty_body({ vertical })}
            action={o.access.tillSale
              ? { label: m.orders_open_pos(), href: `${o.tenant}/pos`, icon: 'arrow-right' }
              : null}
          />
        {/snippet}
      </DataTable>
    </div>
  {/if}
</div>

<OrderPeek
  open={peekOpen}
  orderId={peekId}
  initial={peekInitial}
  businessId={o.businessId}
  client={w.client}
  tenant={o.tenant}
  timezone={o.timezone}
  now={now.current}
  canAct={o.access.changeStatus}
  onTakePayment={o.access.pay ? takePayment : undefined}
  onChanged={refresh}
  onOpenChange={(v) => (peekOpen = v)}
/>

<script lang="ts">
  import { saveFile } from '$lib/files/save';
  import AppOrderChip from './AppOrderChip.svelte';
  import {
    dateKey,
    exportOrders,
    fetchOrderSummary,
    fetchOrders,
    fetchSalespeople,
    ordersKeys,
    posKeys,
    toSectionState,
    type OrderListFilters,
    type OrderPage,
    type OrderView,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    ORDER_PAYMENT_STATUSES,
    ORDER_STATUSES,
    POLL_INTERVALS,
    posLayoutFor,
  } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    DataTable,
    Icon,
    SegmentedControl,
    StatusBadge,
    createDataTable,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    toast,
    type ColumnDef,
    type TableState,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { orderPaymentStatusLabel, orderStatusLabel, orderTypeLabel } from '$lib/i18n/labels';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { money } from '$lib/pos/money';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import {
    shortDateTime,
    itemCount,
    orderStatus,
    paymentStatus,
    placeLabel,
    shortNumber,
    sourceLabel,
  } from './format';
  import type { OrdersWorkspace } from './workspace';

  /**
   * History and Completed (orders-kds-brief §7; ORD-FR-09..14). Server-side
   * filters and paging, all in the URL; dates are business-timezone days.
   * Totals come from the server aggregate for the same filter (BE-ORD-01),
   * never a page sum. A row expands in place with its lines and payments
   * (R17). Completed filters by completion time (BE-ORD-02) with Today /
   * Yesterday / All, and follows events on Today; History doesn't.
   */
  interface Props {
    w: OrdersWorkspace;
    mode: 'history' | 'completed';
  }
  let { w, mode }: Props = $props();
  const o = $derived(w.page);

  const URL_STATE: TableUrlOptions = {
    filters: {
      status: 'select',
      orderType: 'select',
      paymentStatus: 'select',
      placed: 'date-range',
      salesperson: 'select',
    },
    filterKeys: {
      status: 'status',
      orderType: 'type',
      paymentStatus: 'payment',
      placed: 'date',
      salesperson: 'seller',
    },
    defaultPageSize: 50,
  };
  const view = $derived(searchParamsToTableState(page.url.searchParams, URL_STATE));
  const filterValue = (id: string) => view.columnFilters.find((f) => f.id === id)?.value;

  // Completed: Today / Yesterday / All on completion time.
  type Range = 'today' | 'yesterday' | 'all';
  const range = $derived((page.url.searchParams.get('range') as Range | null) ?? 'today');
  const todayKey = $derived(dateKey(Date.now(), { timeZone: o.timezone }));
  const yesterdayKey = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const d = new Date(`${todayKey}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  });

  // RX-20: a shop's orders can be filtered by who sold them.
  const sellers = $derived(posLayoutFor(o.businessType).salesperson);
  const salespeopleQuery = createQuery(() => ({
    queryKey: posKeys.salespeople(o.businessId),
    queryFn: () => fetchSalespeople(w.client, o.businessId),
    enabled: sellers,
    staleTime: 5 * 60_000,
  }));
  /** Everyone who may have sold (former members too); two of one first name are numbered. */
  const sellerOptions = $derived.by(() => {
    const list = salespeopleQuery.data ?? [];
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const count = new Map<string, number>();
    for (const s of list) count.set(s.firstName, (count.get(s.firstName) ?? 0) + 1);
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const seen = new Map<string, number>();
    return list.map((s) => {
      const n = (seen.get(s.firstName) ?? 0) + 1;
      seen.set(s.firstName, n);
      return {
        value: s.userId,
        label: (count.get(s.firstName) ?? 0) > 1 ? `${s.firstName} ${n}` : s.firstName,
      };
    });
  });
  const sellerName = (userId: string | null) =>
    userId ? (sellerOptions.find((s) => s.value === userId)?.label ?? '—') : '—';

  const filters = $derived.by((): OrderListFilters => {
    const base = {
      limit: view.pagination.pageSize,
      offset: view.pagination.pageIndex * view.pagination.pageSize,
    };
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    if (mode === 'completed') {
      const day = range === 'today' ? todayKey : range === 'yesterday' ? yesterdayKey : null;
      return {
        ...base,
        status: 'completed',
        by: 'completed',
        from: day,
        to: day,
        paymentStatus: str(filterValue('paymentStatus')),
      };
    }
    const placed = filterValue('placed');
    const [from, to] = Array.isArray(placed) ? (placed as (string | undefined)[]) : [];
    return {
      ...base,
      by: 'created',
      status: str(filterValue('status')),
      orderType: str(filterValue('orderType')),
      paymentStatus: str(filterValue('paymentStatus')),
      ...(sellers ? { salesStaffId: str(filterValue('salesperson')) } : {}),
      from: from || null,
      to: to || null,
    };
  });
  const badRange = $derived(!!filters.from && !!filters.to && filters.to < filters.from);
  const liveToday = $derived(mode === 'completed' && range === 'today');

  const list = createQuery(() => ({
    queryKey: ordersKeys.list(o.businessId, filters),
    queryFn: () => fetchOrders(w.client, o.businessId, filters, o.timezone),
    enabled: !badRange,
    placeholderData: (prev: OrderPage | undefined) => prev,
    refetchInterval: () => (liveToday ? w.live.poll(POLL_INTERVALS.lists) : false),
  }));
  const summaryFilters = $derived({ ...filters, limit: 0, offset: 0 });
  const summary = createQuery(() => ({
    queryKey: ordersKeys.summary(o.businessId, summaryFilters),
    queryFn: () => fetchOrderSummary(w.client, o.businessId, filters, o.timezone, o.currency),
    enabled: !badRange,
  }));
  const section = $derived(
    toSectionState(list, { isEmpty: (p: OrderPage) => p.orders.length === 0 }),
  );
  const filtered = $derived(view.columnFilters.length > 0);

  const statusOptions = $derived(
    ORDER_STATUSES.map((s) => ({
      value: s,
      label: orderStatusLabel(s),
    })),
  );
  const paymentOptions = $derived(
    ORDER_PAYMENT_STATUSES.map((s) => ({
      value: s,
      label: orderPaymentStatusLabel(s),
    })),
  );
  const typeOptions = $derived(
    (['dine_in', 'takeaway', 'delivery'] as const).map((t) => ({
      value: t,
      label: orderTypeLabel(t),
    })),
  );

  const columns = $derived<ColumnDef<OrderView>[]>([
    {
      id: 'order',
      header: m.orders_col_order(),
      accessorFn: (r) => r.orderNumber,
      meta: { primary: true, label: m.orders_col_order() },
      cell: ({ row }) => renderSnippet(orderCell, row.original),
    },
    {
      id: 'placed',
      header: mode === 'completed' ? m.orders_col_completed() : m.orders_col_placed(),
      accessorFn: (r) => (mode === 'completed' ? r.completedAt : r.createdAt),
      meta:
        mode === 'completed'
          ? { label: m.orders_col_completed() }
          : { label: m.orders_col_placed(), filter: { type: 'date-range' as const } },
      cell: ({ row }) =>
        shortDateTime(
          mode === 'completed' ? row.original.completedAt : row.original.createdAt,
          o.timezone,
        ),
    },
    {
      id: 'orderType',
      header: m.orders_col_place(),
      accessorFn: (r) => r.orderType,
      meta: {
        label: m.orders_col_type(),
        headerClass: 'max-lg:hidden',
        cellClass: 'max-lg:hidden text-muted-foreground whitespace-nowrap',
        ...(mode === 'history'
          ? {
              filter: {
                type: 'select' as const,
                options: typeOptions,
                allLabel: m.orders_any_type(),
              },
            }
          : {}),
      },
      cell: ({ row }) => placeLabel(row.original),
    },
    {
      id: 'customer',
      header: m.orders_col_customer(),
      accessorFn: (r) => r.customerName ?? '',
      meta: {
        label: m.orders_col_customer(),
        headerClass: 'max-xl:hidden',
        cellClass: 'max-xl:hidden text-muted-foreground whitespace-nowrap max-w-40 truncate',
      },
      cell: ({ row }) => row.original.customerName ?? '—',
    },
    {
      id: 'items',
      header: m.orders_items_label(),
      accessorFn: (r) => itemCount(r),
      meta: {
        numeric: true,
        label: m.orders_items_label(),
        headerClass: 'max-xl:hidden',
        cellClass: 'max-xl:hidden',
      },
    },
    {
      id: 'status',
      header: m.orders_col_status(),
      accessorFn: (r) => r.status,
      meta: {
        label: m.orders_col_status(),
        ...(mode === 'history'
          ? {
              filter: {
                type: 'select' as const,
                options: statusOptions,
                allLabel: m.orders_any_status(),
              },
            }
          : {}),
      },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    {
      id: 'paymentStatus',
      header: m.orders_col_payment(),
      accessorFn: (r) => r.paymentStatus,
      meta: {
        label: m.orders_col_payment(),
        headerClass: 'max-md:hidden',
        cellClass: 'max-md:hidden',
        filter: {
          type: 'select' as const,
          options: paymentOptions,
          allLabel: m.orders_any_payment(),
        },
      },
      cell: ({ row }) => paymentStatus(row.original.paymentStatus).label,
    },
    ...(sellers && mode === 'history'
      ? [
          {
            id: 'salesperson',
            header: m.pos_salesperson(),
            accessorFn: (r: OrderView) => r.salesStaffId ?? '',
            meta: {
              label: m.pos_salesperson(),
              headerClass: 'max-xl:hidden',
              cellClass: 'max-xl:hidden text-muted-foreground whitespace-nowrap',
              filter: {
                type: 'select' as const,
                options: sellerOptions,
                allLabel: m.orders_any_salesperson(),
              },
            },
            cell: ({ row }: { row: { original: OrderView } }) =>
              sellerName(row.original.salesStaffId),
          } satisfies ColumnDef<OrderView>,
        ]
      : []),
    {
      id: 'total',
      header: m.orders_total(),
      accessorFn: (r) => Number(r.pricing.totalMinor),
      meta: { numeric: true, label: m.orders_total() },
      cell: ({ row }) => renderSnippet(totalCell, row.original),
    },
  ]);

  const model = createDataTable<OrderView>({
    get data() {
      return (list.data?.orders ?? []) as OrderView[];
    },
    get rowCount() {
      return list.data?.total ?? 0;
    },
    get columns() {
      return columns;
    },
    getRowId: (r: OrderView) => r.id,
    mode: 'server',
    features: { columnFilters: true, pagination: { pageSizes: [25, 50, 100] }, expanding: true },
    getRowCanExpand: () => true,
    state: {
      get columnFilters() {
        return view.columnFilters;
      },
      get pagination() {
        return view.pagination;
      },
    },
    onStateChange: (next: TableState, previous: TableState) => {
      const reset = JSON.stringify(next.columnFilters) !== JSON.stringify(previous.columnFilters);
      const params = tableStateToSearchParams(
        { ...next, pagination: reset ? { ...next.pagination, pageIndex: 0 } : next.pagination },
        URL_STATE,
        page.url.searchParams,
      );
      void goto(`?${params}`, { keepFocus: true, noScroll: true });
    },
  });

  function setRange(next: string) {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const params = new URLSearchParams(page.url.searchParams);
    if (next === 'today') params.delete('range');
    else params.set('range', next);
    params.delete('page');
    void goto(`?${params}`, { keepFocus: true, noScroll: true });
  }

  let exporting = $state(false);
  async function exportCsv() {
    exporting = true;
    try {
      // The sales register (BE-ANA-16): every bill and credit note of the
      // range, named as the server names it. Status filters don't apply.
      const from = filters.from ?? filters.to;
      const to = filters.to ?? filters.from;
      if (!from || !to) return;
      const blob = await exportOrders(w.client, o.businessId, { from, to }, o.timezone);
      const name = `sales-${from}-to-${to}.csv`;
      await saveFile(blob, name);
      toast.success(m.orders_history_export_ready(), { description: name });
    } catch (failure) {
      toast.error(m.orders_history_export_failed(), { description: (failure as Error).message });
    } finally {
      exporting = false;
    }
  }

  const s = $derived(summary.data);
</script>

{#snippet orderCell(r: OrderView)}
  {@const source = sourceLabel(r)}
  <span class="flex items-center gap-2">
    <span class="font-semibold tracking-tight tabular-nums">{shortNumber(r)}</span>
    {#if source}<Badge tone="info" class="h-5 px-1.5">{source}</Badge>{/if}
    {#if r.channel}<AppOrderChip
        channel={r.channel}
        externalOrderId={r.externalOrderId}
        size="sm"
      />{/if}
    <span class="text-[0.8125rem] text-muted-foreground lg:hidden">{placeLabel(r)}</span>
  </span>
{/snippet}

{#snippet totalCell(r: OrderView)}
  {#if r.status === 'cancelled'}
    <!-- QA P3-5: a cancelled order's total was never owed. -->
    <span class="text-muted-foreground line-through" data-cancelled-total
      >{money(r.pricing.totalMinor, r.currency)}</span
    ><span class="sr-only"> {m.orders_total_cancelled()}</span>
  {:else}
    {money(r.pricing.totalMinor, r.currency)}
  {/if}
{/snippet}

{#snippet statusCell(r: OrderView)}
  {@const st = orderStatus(r.status)}
  <StatusBadge tone={st.tone === 'primary' ? 'info' : st.tone} label={st.label} />
{/snippet}

{#snippet detail(row: { original: OrderView })}
  {@const r = row.original}
  <div class="grid gap-6 py-2 md:grid-cols-[minmax(0,1fr)_16rem]">
    <ul class="flex flex-col gap-1.5">
      {#each r.lines as line (line.id)}
        <li
          class="flex justify-between gap-4 text-sm {line.status === 'cancelled'
            ? 'text-muted-foreground line-through'
            : ''}"
        >
          <span class="min-w-0"
            ><span class="mr-2 font-semibold tabular-nums">{line.quantity}</span
            >{line.name}{#if line.options.length > 0}<span class="text-muted-foreground">
                · {line.options.join(', ')}</span
              >{/if}</span
          >
          <span class="tabular-nums">{money(line.totalMinor, r.currency)}</span>
        </li>
      {/each}
    </ul>
    <div class="flex flex-col gap-1 text-sm">
      {#each r.pricing.taxLines as t (t.label)}
        <p class="flex justify-between text-muted-foreground">
          <span>{t.label}</span><span class="tabular-nums">{money(t.amountMinor, r.currency)}</span>
        </p>
      {/each}
      <p class="flex justify-between font-semibold">
        <span>{m.orders_total()}</span><span class="tabular-nums"
          >{money(r.pricing.totalMinor, r.currency)}</span
        >
      </p>
      <p class="text-muted-foreground">
        {paymentStatus(r.paymentStatus).label}{r.staffName
          ? ` · ${m.orders_detail_by({ name: r.staffName })}`
          : ''}
      </p>
      <a
        href="{o.tenant}/orders/{r.id}"
        class="mt-1 inline-flex items-center gap-0.5 font-medium text-primary underline-offset-4 hover:underline"
        >{m.orders_open_order()}<Icon name="chevron-right" class="size-4" /></a
      >
    </div>
  </div>
{/snippet}

<div class="flex flex-col gap-4">
  {#if mode === 'completed'}
    <SegmentedControl
      aria-label={m.orders_col_completed()}
      value={range}
      onValueChange={setRange}
      options={[
        { value: 'today', label: m.common_today() },
        { value: 'yesterday', label: m.orders_range_yesterday() },
        { value: 'all', label: m.common_all() },
      ]}
    />
  {/if}

  <p
    class="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm text-muted-foreground"
    aria-live="polite"
  >
    {#if badRange}
      <span class="flex items-center gap-1.5 text-destructive"
        ><Icon name="warning" class="size-4" />{m.orders_bad_range()}</span
      >
    {:else if summary.isError}
      <span
        >{list.data
          ? `${m.orders_count_rich({ count: list.data.total, n: list.data.total.toLocaleString('en-IN') })} · `
          : ' · '}{m.orders_totals_failed()}</span
      >
      <Button variant="link" size="sm" class="h-auto px-0" onclick={() => summary.refetch()}
        >{m.common_retry()}</Button
      >
    {:else if s}
      <span
        ><RichText text={m.orders_count_rich({ count: s.count, n: slot('n') })}
          >{#snippet part()}<span class="font-semibold text-foreground tabular-nums"
              >{s.count.toLocaleString('en-IN')}</span
            >{/snippet}</RichText
        ></span
      >
      {#if s.grossMinor !== null}
        <span
          ><RichText text={m.orders_gross_rich({ amount: slot('amount') })}
            >{#snippet part()}<span class="font-medium text-foreground tabular-nums"
                >{money(s.grossMinor!, o.currency)}</span
              >{/snippet}</RichText
          ></span
        >
        {#if s.refundsMinor !== null && s.refundsMinor > 0n}
          <span
            ><RichText text={m.orders_refunds_rich({ amount: slot('amount') })}
              >{#snippet part()}<span class="font-medium text-foreground tabular-nums"
                  >−{money(s.refundsMinor!, o.currency)}</span
                >{/snippet}</RichText
            ></span
          >
        {/if}
        {#if s.netMinor !== null}
          <span
            ><RichText text={m.orders_net_rich({ amount: slot('amount') })}
              >{#snippet part()}<span class="font-semibold text-foreground tabular-nums"
                  >{money(s.netMinor!, o.currency)}</span
                >{/snippet}</RichText
            ></span
          >
        {/if}
        <span class="text-[0.8125rem]"
          >{m.orders_money_from({
            count: s.revenueOrders,
            n: s.revenueOrders.toLocaleString('en-IN'),
          })}</span
        >
      {/if}
    {:else}
      <span class="h-5"></span>
    {/if}
  </p>

  {#if section.status === 'forbidden'}
    <StateNotice
      icon="forbidden"
      title={m.orders_history_forbidden_title()}
      body={m.orders_history_forbidden_body()}
    />
  {:else}
    <DataTable
      {model}
      label={mode === 'completed' ? m.orders_completed_orders() : m.orders_history_link()}
      status={badRange
        ? 'empty'
        : section.status === 'loading'
          ? 'loading'
          : section.status === 'error'
            ? 'error'
            : section.status === 'empty'
              ? 'empty'
              : 'data'}
      errorMessage={section.status === 'error' ? section.error.message : undefined}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
      rowHref={(r) => `${o.tenant}/orders/${r.id}`}
      rowLabel={(r) => m.orders_order_number({ number: shortNumber(r) })}
      density="compact"
      skeletonRows={10}
      {detail}
    >
      {#snippet toolbarEnd()}
        {#if o.access.export && mode === 'history'}
          <Button
            variant="outline"
            disabled={exporting || (!filters.from && !filters.to)}
            title={!filters.from && !filters.to ? m.orders_export_pick_range() : undefined}
            aria-busy={exporting}
            onclick={exportCsv}
          >
            <Icon name="export" />{exporting ? m.orders_exporting() : m.orders_export_sales()}
          </Button>
        {/if}
      {/snippet}
      {#snippet empty()}
        {#if badRange}
          <StateNotice
            icon="date"
            title={m.orders_check_dates_title()}
            body={m.orders_check_dates_body()}
          />
        {:else if filtered || (mode === 'completed' && range !== 'all')}
          <StateNotice
            icon="filter"
            title={m.orders_no_match_title()}
            body={m.orders_no_match_body()}
          />
        {:else}
          <StateNotice
            icon="history"
            title={m.orders_history_empty_title()}
            body={m.orders_history_empty_body()}
          />
        {/if}
      {/snippet}
    </DataTable>
  {/if}
</div>

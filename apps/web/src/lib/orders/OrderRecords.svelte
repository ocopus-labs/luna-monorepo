<script lang="ts">
  import { saveFile } from '$lib/files/save';
  import AppOrderChip from './AppOrderChip.svelte';
  import {
    dateKey,
    exportOrders,
    fetchOrderActivity,
    fetchOrderSummary,
    fetchOrders,
    fetchSalespeople,
    formatDateKey,
    ordersKeys,
    posKeys,
    toPresentedError,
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
    PageEmpty,
    Section,
    SegmentedControl,
    StatusBadge,
    countText,
    createDataTable,
    renderSnippet,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    toast,
    type ColumnDef,
    type TableState,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { CalendarHeatmap } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { orderPaymentStatusLabel, orderStatusLabel, orderTypeLabel } from '$lib/i18n/labels';
  import { money } from '$lib/pos/money';
  import { addDays, calendarDays, totalOrders } from './busy';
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
   * History and Completed (orders-kds-brief §7; ORD-FR-09..14; UI-4d List).
   * Server-side filters and paging, all in the URL; dates are business-
   * timezone days. The totals line is the server aggregate for the same
   * filter (BE-ORD-01), never a page sum; money only when the server sends
   * it (MANAGER+ and ACCOUNTANT). A row opens the order and expands in place
   * with its lines (R17). History leads with the outlet's order days for the
   * last 26 weeks (`GET …/orders/activity`, counts only); a tap on a day
   * filters the list to it. Columns are exceptions only: Status shows what
   * isn't completed, Place only where there are tables, Customer only when a
   * row on the page has one. Completed filters by completion time (BE-ORD-02)
   * with Today / Yesterday / All, and follows events on Today.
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
  const yesterdayKey = $derived(addDays(todayKey, -1));

  // RX-20: a shop's orders can be filtered by who sold them.
  const sellers = $derived(posLayoutFor(o.businessType).salesperson);
  // Place (dine-in / takeaway / delivery) means something only with tables.
  const places = $derived(o.access.tables);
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
    userId ? (sellerOptions.find((s) => s.value === userId)?.label ?? null) : null;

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
      orderType: places ? str(filterValue('orderType')) : null,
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

  // ── Order days (history only) ─────────────────────────────────────────
  const calFrom = $derived(addDays(todayKey, -181));
  const activity = createQuery(() => ({
    queryKey: ordersKeys.activity(o.businessId, calFrom, todayKey),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrderActivity(w.client, o.businessId, { from: calFrom, to: todayKey }, { signal }),
    enabled: mode === 'history',
    staleTime: 5 * 60_000,
  }));
  const calendar = $derived(
    activity.data
      ? calendarDays(activity.data, (count) => m.orders_u4_orders_count({ count }))
      : [],
  );
  const calendarTotal = $derived(totalOrders(activity.data));
  /** The one day the list is filtered to, ringed on the calendar. */
  const pickedDay = $derived(filters.from && filters.from === filters.to ? filters.from : null);

  function pickDay(day: string) {
    const others = view.columnFilters.filter((f) => f.id !== 'placed');
    const next = {
      ...view,
      columnFilters: pickedDay === day ? others : [...others, { id: 'placed', value: [day, day] }],
      pagination: { ...view.pagination, pageIndex: 0 },
    };
    void goto(`?${tableStateToSearchParams(next, URL_STATE, page.url.searchParams)}`, {
      keepFocus: true,
      noScroll: true,
    });
  }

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

  const rows = $derived((list.data?.orders ?? []) as OrderView[]);
  const anyCustomer = $derived(rows.some((r) => !!r.customerName));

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
          ? { label: m.orders_col_completed(), cellClass: 'whitespace-nowrap' }
          : {
              label: m.orders_col_placed(),
              cellClass: 'whitespace-nowrap',
              filter: { type: 'date-range' as const },
            },
      cell: ({ row }) =>
        shortDateTime(
          mode === 'completed' ? row.original.completedAt : row.original.createdAt,
          o.timezone,
        ),
    },
    ...(places
      ? [
          {
            id: 'orderType',
            header: m.orders_col_place(),
            accessorFn: (r: OrderView) => r.orderType,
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
            cell: ({ row }: { row: { original: OrderView } }) => placeLabel(row.original),
          } satisfies ColumnDef<OrderView>,
        ]
      : []),
    ...(anyCustomer
      ? [
          textColumn<OrderView>({
            id: 'customer',
            header: m.orders_col_customer(),
            value: (r) => r.customerName ?? null,
            def: {
              enableSorting: false,
              meta: { headerClass: 'max-xl:hidden', cellClass: 'max-xl:hidden max-w-48' },
            },
          }),
        ]
      : []),
    ...(sellers && mode === 'history'
      ? [
          textColumn<OrderView>({
            id: 'salesperson',
            header: m.pos_salesperson(),
            value: (r) => sellerName(r.salesStaffId),
            def: {
              accessorFn: (r: OrderView) => r.salesStaffId ?? '',
              meta: {
                headerClass: 'max-xl:hidden',
                cellClass: 'max-xl:hidden',
                filter: {
                  type: 'select' as const,
                  options: sellerOptions,
                  allLabel: m.orders_any_salesperson(),
                },
              },
            },
          }),
        ]
      : []),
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
    // Exceptions only: a completed order leaves the cell blank.
    ...(mode === 'history'
      ? [
          {
            id: 'status',
            header: m.orders_col_status(),
            accessorFn: (r: OrderView) => r.status,
            meta: {
              label: m.orders_col_status(),
              filter: {
                type: 'select' as const,
                options: statusOptions,
                allLabel: m.orders_any_status(),
              },
            },
            cell: ({ row }: { row: { original: OrderView } }) =>
              renderSnippet(statusCell, row.original),
          } satisfies ColumnDef<OrderView>,
        ]
      : []),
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
      cell: ({ row }) => renderSnippet(paymentCell, row.original),
    },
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
      return rows;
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
      // No dead column: Status only while a row on the page isn't completed
      // (or a status filter is set); its filter stays in the toolbar.
      get columnVisibility() {
        return {
          status: !!filterValue('status') || rows.some((r) => r.status !== 'completed'),
        };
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
  function clearFilters() {
    void goto(
      `?${tableStateToSearchParams({ ...view, columnFilters: [], pagination: { ...view.pagination, pageIndex: 0 } }, URL_STATE, page.url.searchParams)}`,
      {
        keepFocus: true,
        noScroll: true,
      },
    );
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
  /** The totals line as plain words: count · gross · refunds · net. */
  const totals = $derived.by(() => {
    if (!s) return null;
    const parts = [m.orders_u4_orders_count({ count: s.count })];
    if (s.grossMinor !== null) {
      parts.push(m.orders_u4_gross({ amount: money(s.grossMinor, o.currency) }));
      if (s.refundsMinor !== null && s.refundsMinor > 0n)
        parts.push(m.orders_u4_refunds({ amount: money(s.refundsMinor, o.currency) }));
      if (s.netMinor !== null)
        parts.push(m.orders_u4_net({ amount: money(s.netMinor, o.currency) }));
    }
    return parts.join(' · ');
  });
  const firstRun = $derived(
    section.status === 'empty' && !filtered && !badRange && (mode === 'history' || range === 'all'),
  );
  const status = $derived(
    badRange
      ? 'empty'
      : section.status === 'loading'
        ? 'loading'
        : section.status === 'error'
          ? 'error'
          : section.status === 'empty'
            ? 'empty'
            : 'data',
  );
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
    {#if places}<span class="text-[0.8125rem] text-muted-foreground lg:hidden">{placeLabel(r)}</span
      >{/if}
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
  {#if r.status !== 'completed'}
    {@const st = orderStatus(r.status)}
    <StatusBadge tone={st.tone === 'primary' ? 'info' : st.tone} label={st.label} />
  {/if}
{/snippet}

{#snippet paymentCell(r: OrderView)}
  <span class={r.paymentStatus === 'paid' ? 'text-muted-foreground' : 'text-foreground'}
    >{paymentStatus(r.paymentStatus).label}</span
  >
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
      <Button variant="link" href="{o.tenant}/orders/{r.id}" class="mt-1 h-10 w-fit px-0"
        >{m.orders_open_order()}<Icon name="chevron-right" class="size-4" /></Button
      >
    </div>
  </div>
{/snippet}

{#if section.status === 'forbidden'}
  <PageEmpty
    kind="restricted"
    title={m.orders_history_forbidden_title()}
    description={m.orders_history_forbidden_body()}
  />
{:else if firstRun}
  <PageEmpty
    kind="first-run"
    icon="history"
    title={m.orders_history_empty_title()}
    description={m.orders_history_empty_body()}
    action={o.access.tillSale
      ? { label: m.orders_u4_open_till(), href: `${o.tenant}/pos`, icon: 'arrow-right' }
      : null}
  />
{:else}
  <div class="flex flex-col gap-10">
    {#if mode === 'history' && (activity.isPending || activity.isError || calendarTotal > 0)}
      <Section
        title={m.orders_u4_days_title()}
        description={m.orders_u4_days_lead()}
        id="order-days"
      >
        <CalendarHeatmap
          label={m.orders_u4_days_title()}
          description={m.orders_u4_days_lead()}
          days={calendar}
          timeZone={o.timezone}
          from={calFrom}
          to={todayKey}
          valueLabel={m.orders_u4_orders()}
          scale={{ kind: 'count' }}
          selected={pickedDay}
          onDayClick={pickDay}
          loading={activity.isPending}
          error={activity.isError && !activity.data
            ? {
                message: toPresentedError(activity.error).message,
                onRetry: () => void activity.refetch(),
              }
            : null}
        />
        {#snippet footnote()}
          {pickedDay
            ? m.orders_u4_days_picked({ day: formatDateKey(pickedDay) })
            : m.orders_u4_days_total({
                count: calendarTotal,
                n: countText(calendarTotal),
              })}
        {/snippet}
      </Section>
    {/if}

    <Section
      title={mode === 'completed' ? m.orders_completed_orders() : m.orders_u4_all_orders()}
      count={list.data?.total ?? null}
      id="orders-list"
    >
      {#snippet actions()}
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
      {/snippet}
      <DataTable
        {model}
        label={mode === 'completed' ? m.orders_completed_orders() : m.orders_history_link()}
        {status}
        errorMessage={section.status === 'error' ? section.error.message : undefined}
        onRetry={() => list.refetch()}
        retrying={list.isFetching}
        rowHref={(r) => `${o.tenant}/orders/${r.id}`}
        rowLabel={(r) => m.orders_order_number({ number: shortNumber(r) })}
        stickyFirstColumn
        skeletonRows={8}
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
            <PageEmpty
              kind="filtered"
              title={m.orders_check_dates_title()}
              description={m.orders_check_dates_body()}
              onClear={clearFilters}
            />
          {:else if mode === 'completed' && range !== 'all' && !filtered}
            <PageEmpty
              kind="filtered"
              title={range === 'today'
                ? m.orders_u4_none_completed_today()
                : m.orders_u4_none_completed_yesterday()}
            >
              {#snippet actions()}
                <Button variant="outline" onclick={() => setRange('all')}
                  >{m.orders_u4_show_all_completed()}</Button
                >
              {/snippet}
            </PageEmpty>
          {:else}
            <PageEmpty kind="filtered" title={m.orders_no_match_title()} onClear={clearFilters} />
          {/if}
        {/snippet}
      </DataTable>
      {#snippet footnote()}
        <span aria-live="polite" data-orders-totals>
          {#if badRange}
            {m.orders_bad_range()}
          {:else if summary.isError}
            {m.orders_totals_failed()}
            <Button variant="link" class="h-10 px-1" onclick={() => summary.refetch()}
              >{m.common_retry()}</Button
            >
          {:else if totals}
            {totals}{s && s.grossMinor !== null
              ? ` · ${m.orders_money_from({ count: s.revenueOrders, n: s.revenueOrders.toLocaleString('en-IN') })}`
              : ''}
          {/if}
        </span>
      {/snippet}
    </Section>
  </div>
{/if}

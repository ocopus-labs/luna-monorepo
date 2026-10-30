<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    dateKey,
    fetchOrderActivity,
    fetchOrderSummary,
    fetchOrders,
    formatTime,
    fromMinorUnits,
    localOrderLabel,
    ordersKeys,
    toPresentedError,
    type OrderView,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    ErrorState,
    Kpi,
    KpiGrid,
    ListSkeleton,
    PageEmpty,
    Section,
    StatusBadge,
    countText,
    type KpiDelta,
  } from '@ocopus/ui';
  import { RoseChart } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { canDecidePendingOrder } from '@ocopus/domain/browser';
  import ApprovalRow from '$lib/orders/ApprovalRow.svelte';
  import { useLocalFigures } from '$lib/offline/local-figures.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import OpenOrderRow from '$lib/orders/OpenOrderRow.svelte';
  import {
    addDays,
    busiestHours,
    hourInZone,
    hourRange,
    ordersBy,
    rosePetals,
    weekdayShort,
  } from '$lib/orders/busy';
  import { orderStatus, placeLabel } from '$lib/orders/format';
  import {
    activeQuery,
    approvalsQuery,
    countsQuery,
    getWorkspace,
    openOrders,
    refreshLive,
  } from '$lib/orders/workspace';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Orders overview (orders-kds-brief §4; ORD-FR-05, -06, -73; UI-4d
   * Overview). One summary surface for today: the lead is today's sales for
   * MANAGER+ and ACCOUNTANT (the server sends money only to them, Q33), else
   * today's orders; then the orders count against the same weekday last week
   * *by this hour* (never a whole day against a half one), what is open now,
   * and what waits for an accept where orders can wait (QR/online). Below:
   * the live queue (oldest first), the approval rail, and today's orders by
   * hour on the outlet's clock (`GET …/orders/activity`, counts only). Each
   * part loads, fails and retries on its own; offline, saved figures stay and
   * unsent work on this device is listed first.
   */
  const w = getWorkspace();
  const o = $derived(w.page);
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const refresh = () => refreshLive(queryClient, o.businessId);

  const today = $derived(dateKey(now.current, { timeZone: o.timezone }));
  const lastWeek = $derived(addDays(today, -7));
  const hourNow = $derived(hourInZone(now.current, o.timezone));

  const dayFilter = (key: string) => ({ from: key, to: key, limit: 1, offset: 0 });
  const todaySummary = createQuery(() => ({
    queryKey: [...ordersKeys.summary(o.businessId, dayFilter(today)), 'day'],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrderSummary(w.client, o.businessId, dayFilter(today), o.timezone, o.currency, {
        signal,
      }),
    refetchInterval: () => w.live.poll(15_000),
  }));
  const todayActivity = createQuery(() => ({
    queryKey: ordersKeys.activity(o.businessId, today, today),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrderActivity(w.client, o.businessId, { from: today, to: today }, { signal }),
    refetchInterval: () => w.live.poll(60_000),
  }));
  // A closed day: kept out of the live refresh (perf-plan §2.3).
  const lastWeekActivity = createQuery(() => ({
    queryKey: ordersKeys.activity(o.businessId, lastWeek, lastWeek),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrderActivity(w.client, o.businessId, { from: lastWeek, to: lastWeek }, { signal }),
    staleTime: 30 * 60_000,
  }));
  const active = createQuery(() => activeQuery(w));
  const approvals = createQuery(() => approvalsQuery(w, 0, 5));
  // The tile's count is the shared `orders/counts` (the nav badge's figure).
  const counts = createQuery(() => countsQuery(w.client, o.businessId));
  const waiting = $derived(counts.data?.pendingApproval ?? approvals.data?.total ?? null);

  // OFF-04b: orders this device holds that the server hasn't got yet, live.
  const local = useLocalFigures(
    () => o.businessId,
    () => o.timezone,
  );
  const unsent = $derived(
    local.views
      // Only work the server doesn't have yet (a synced order closed online
      // keeps an open local copy; its close never went through the outbox).
      .filter((v) => v.pendingCount > 0)
      .toSorted((a, b) => b.order.createdAt.localeCompare(a.order.createdAt)),
  );
  const offline = $derived(offlineState.active);
  const retry = (fn: () => unknown) => (offline ? null : () => void fn());

  const open = $derived(
    openOrders(active.data).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  );

  // ── Today's figures ──────────────────────────────────────────────────
  const t = $derived(todaySummary.data);
  const ordersToday = $derived(
    todaySummary.isError || !t ? null : t.count + local.current.newOrders,
  );
  const salesToday = $derived(t?.netMinor != null ? fromMinorUnits(t.netMinor, o.currency) : null);
  // Revenue renders only when the server sends it (BE-ORD-09: STAFF never
  // receive it). The role hint keeps the skeleton/error tile stable.
  const showSales = $derived(
    (todaySummary.isSuccess && t?.netMinor != null) ||
      (o.access.revenue && !todaySummary.isSuccess),
  );
  const lastWeekDay = $derived(weekdayShort(lastWeek));
  const soFar = $derived(ordersBy(todayActivity.data, hourNow));
  const soFarLastWeek = $derived(ordersBy(lastWeekActivity.data, hourNow));
  /** Orders so far against the same weekday last week by this hour, in words. */
  const ordersDelta = $derived.by((): KpiDelta | null => {
    if (soFar === null || soFarLastWeek === null) return null;
    const day = lastWeekDay;
    const d = soFar - soFarLastWeek;
    if (soFarLastWeek === 0 && soFar === 0) return null;
    if (d === 0) return { text: m.orders_u4_same_as({ day }), tone: 'neutral', direction: 'flat' };
    return {
      text: m.orders_u4_more_fewer({
        delta: `${d > 0 ? '+' : '−'}${Math.abs(d).toLocaleString('en-IN')}`,
        day,
      }),
      tone: 'neutral',
      direction: d > 0 ? 'up' : 'down',
    };
  });
  const ready = $derived(open.filter((x) => x.status === 'ready' || x.status === 'serving').length);
  const showWaiting = $derived(o.guestOrdering || (waiting ?? 0) > 0);

  // ── First run: no order ever (checked only on an empty day) ───────────
  const quietDay = $derived(ordersToday === 0 && active.isSuccess && open.length === 0);
  const anyOrder = createQuery(() => ({
    queryKey: ordersKeys.list(o.businessId, { limit: 1, offset: 0, by: 'created' }),
    queryFn: () =>
      fetchOrders(w.client, o.businessId, { limit: 1, offset: 0, by: 'created' }, o.timezone),
    enabled: quietDay && unsent.length === 0,
    staleTime: 5 * 60_000,
  }));
  const firstRun = $derived(quietDay && unsent.length === 0 && anyOrder.data?.total === 0);

  // ── Orders by hour ────────────────────────────────────────────────────
  const petals = $derived(
    todayActivity.data
      ? rosePetals(todayActivity.data, {
          to: m.orders_u4_hour_to(),
          orders: (count) => m.orders_u4_orders_count({ count }),
        })
      : [],
  );
  const peak = $derived(todayActivity.data ? busiestHours(todayActivity.data) : []);
  const peakHour = $derived(peak.length === 1 ? Number(peak[0]!.slice(2)) : null);

  const showRail = $derived(approvals.isError || (approvals.data?.total ?? 0) > 0);
  const quietHours = $derived(
    todayActivity.isSuccess && (todayActivity.data.hours ?? []).every((h) => h.orders === 0),
  );

  // The hour chart is on plans with full analytics (the peak-hours gate):
  // the API sends `hours: null` otherwise, and the section is left out.
  const hoursShown = $derived(!todayActivity.isSuccess || todayActivity.data.hours !== null);

  let expanded = $state<string | null>(null);
  const takePayment = (order: OrderView) => goto(`${o.tenant}/orders/${order.id}?pay=1`);
</script>

<svelte:head
  ><title
    >{m.orders_page_title({ label: m.orders_back_to_orders(), business: o.businessName })}</title
  ></svelte:head
>

{#if firstRun}
  <PageEmpty
    kind="first-run"
    icon="history"
    title={m.orders_history_empty_title()}
    description={m.orders_u4_first_run_body()}
    action={o.access.tillSale
      ? { label: m.orders_u4_open_till(), href: `${o.tenant}/pos`, icon: 'arrow-right' }
      : null}
  />
{:else}
  <div class="flex flex-col gap-10">
    <KpiGrid label={m.orders_u4_today_label()}>
      {#snippet lead()}
        {#if showSales}
          <Kpi
            emphasis="lead"
            label={m.orders_u4_sales_today()}
            amount={salesToday}
            currency={o.currency}
            sub={t
              ? t.revenueOrders > 0
                ? m.orders_u4_paid_orders({ count: t.revenueOrders })
                : m.orders_u4_no_paid_yet()
              : null}
            loading={todaySummary.isPending}
            onRetry={retry(() => todaySummary.refetch())}
          />
        {:else}
          <Kpi
            emphasis="lead"
            label={m.orders_stat_today()}
            value={ordersToday === null ? null : countText(ordersToday)}
            delta={ordersDelta}
            loading={todaySummary.isPending}
            onRetry={retry(() => todaySummary.refetch())}
          />
        {/if}
      {/snippet}
      {#if showSales}
        <Kpi
          label={m.orders_stat_today()}
          value={ordersToday === null ? null : countText(ordersToday)}
          delta={ordersDelta}
          loading={todaySummary.isPending}
          onRetry={retry(() => todaySummary.refetch())}
        />
      {/if}
      <Kpi
        label={m.orders_u4_open_now()}
        value={active.isError && !active.data ? null : countText(open.length)}
        sub={open.length > 0 && ready > 0 ? m.orders_u4_ready_count({ count: ready }) : null}
        quietLine={active.isSuccess && open.length === 0 ? m.orders_u4_nothing_open() : null}
        action={open.length > 0
          ? { href: `${o.tenant}/orders/pending`, label: m.orders_u4_see_open() }
          : null}
        loading={active.isPending}
        onRetry={retry(() => active.refetch())}
      />
      {#if showWaiting}
        <Kpi
          label={m.orders_u4_waiting_accept()}
          value={waiting === null ? null : countText(waiting)}
          tone={(waiting ?? 0) > 0 ? 'warning' : 'default'}
          quietLine={waiting === 0 ? m.orders_u4_nothing_waiting() : null}
          action={(waiting ?? 0) > 0
            ? { href: `${o.tenant}/orders/pending-approval`, label: m.orders_stat_review() }
            : null}
          loading={counts.isPending && approvals.isPending}
          onRetry={retry(() => counts.refetch())}
        />
      {/if}
    </KpiGrid>

    {#if unsent.length > 0}
      <Section
        title={m.offline_local_title()}
        description={m.offline_local_not_sent({ count: unsent.length })}
        id="on-device"
      >
        <ul class="flex flex-col divide-y" data-local-orders>
          {#each unsent as v (v.order.id)}
            {@const st = orderStatus(v.order.status)}
            <li class="flex min-h-14 items-center gap-3 py-2.5" data-local-order={v.order.id}>
              <span class="w-16 shrink-0 text-sm font-semibold tabular-nums">
                {localOrderLabel(v.order)}
              </span>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate text-sm">
                  {placeLabel({
                    orderType: v.order.orderType,
                    tableNumber: v.order.tableNumber ?? null,
                  })}
                </span>
                <span class="truncate text-xs text-muted-foreground">
                  {formatTime(v.order.createdAt, { timeZone: o.timezone })} · {m.offline_item_count(
                    {
                      count: v.order.items.length,
                    },
                  )}
                </span>
              </span>
              <StatusBadge tone={st.tone} label={st.label} />
              <StatusBadge tone="warning" label={m.offline_waiting_to_send()} />
            </li>
          {/each}
        </ul>
      </Section>
    {/if}

    <div
      class={showRail
        ? 'grid gap-10 xl:grid-cols-[minmax(0,1fr)_22.5rem]'
        : 'flex min-w-0 flex-col gap-10'}
    >
      <Section
        title={m.orders_live_queue()}
        count={active.data ? open.length : null}
        id="live-queue"
      >
        {#snippet actions()}
          {#if open.length > 8}
            <Button variant="ghost" href="{o.tenant}/orders/pending"
              >{m.orders_open_all({ count: open.length })}</Button
            >
          {/if}
        {/snippet}
        {#if active.isPending}
          <div aria-busy="true">
            <span class="sr-only">{m.orders_loading_open()}</span>
            <ListSkeleton rows={4} />
          </div>
        {:else if active.isError && !active.data}
          <ErrorState
            level={3}
            title={m.orders_move_open_failed()}
            message={toPresentedError(active.error).message}
            onRetry={() => active.refetch()}
            class="items-start py-6 text-left"
          />
        {:else if open.length === 0}
          <p class="py-2 text-sm text-muted-foreground">
            {m.orders_queue_empty({ vertical: businessVertical() })}
          </p>
        {:else}
          <ul class="flex flex-col divide-y">
            {#each open.slice(0, 8) as order (order.id)}
              <li>
                <OpenOrderRow
                  {order}
                  href="{o.tenant}/orders/{order.id}"
                  now={now.current}
                  businessId={o.businessId}
                  client={w.client}
                  canAct={o.access.changeStatus}
                  onChanged={refresh}
                  onTakePayment={o.access.pay ? takePayment : undefined}
                />
              </li>
            {/each}
          </ul>
        {/if}
      </Section>

      {#if showRail}
        <Section
          title={m.orders_needs_approval()}
          count={approvals.data?.total ?? null}
          id="needs-approval"
        >
          {#snippet actions()}
            <Button variant="ghost" href="{o.tenant}/orders/pending-approval"
              >{m.orders_view_all()}</Button
            >
          {/snippet}
          {#if approvals.isError && !approvals.data}
            <ErrorState
              level={3}
              title={m.orders_approvals_failed()}
              message={toPresentedError(approvals.error).message}
              onRetry={() => approvals.refetch()}
              class="items-start py-6 text-left"
            />
          {:else}
            <ul class="flex flex-col divide-y">
              {#each approvals.data?.orders ?? [] as order (order.id)}
                <li>
                  <ApprovalRow
                    {order}
                    compact
                    href="{o.tenant}/orders/{order.id}"
                    now={now.current}
                    businessId={o.businessId}
                    client={w.client}
                    canDecide={o.access.approve && canDecidePendingOrder(o.access.role, order)}
                    expanded={expanded === order.id}
                    onToggle={() => (expanded = expanded === order.id ? null : order.id)}
                    onDecided={() => {}}
                    onChanged={refresh}
                  />
                </li>
              {/each}
            </ul>
          {/if}
        </Section>
      {/if}
    </div>

    {#if hoursShown}
      <Section
        title={m.orders_u4_by_hour()}
        description={peakHour !== null
          ? m.orders_u4_by_hour_peak({ hours: hourRange(peakHour, m.orders_u4_hour_to()) })
          : m.orders_u4_by_hour_lead()}
        id="orders-by-hour"
      >
        {#if quietHours}
          <p class="text-sm text-muted-foreground">{m.orders_u4_no_orders_today()}</p>
        {:else}
          <RoseChart
            label={m.orders_u4_by_hour()}
            description={m.orders_u4_by_hour_lead()}
            data={petals}
            highlight={peak}
            highlightLabel={m.orders_u4_busiest_hour()}
            valueLabel={m.orders_u4_orders()}
            categoryLabel={m.orders_u4_hour()}
            loading={todayActivity.isPending}
            error={todayActivity.isError && !todayActivity.data
              ? {
                  message: toPresentedError(todayActivity.error).message,
                  onRetry: () => void todayActivity.refetch(),
                }
              : null}
            emptyText={m.orders_u4_no_orders_today()}
            class="max-w-xl"
          />
        {/if}
      </Section>
    {/if}
  </div>
{/if}

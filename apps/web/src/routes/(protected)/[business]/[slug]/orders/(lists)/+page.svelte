<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    dateKey,
    fetchOrderSummary,
    ordersKeys,
    toPresentedError,
    type OrderSummary,
    type OrderView,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { ErrorState, Icon, Skeleton, StatStrip, type Stat } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { canDecidePendingOrder } from '@ocopus/domain/browser';
  import ApprovalRow from '$lib/orders/ApprovalRow.svelte';
  import LocalOrdersSection from '$lib/orders/LocalOrdersSection.svelte';
  import { useLocalFigures } from '$lib/offline/local-figures.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import OpenOrderRow from '$lib/orders/OpenOrderRow.svelte';
  import {
    activeQuery,
    approvalsQuery,
    countsQuery,
    getWorkspace,
    openOrders,
    refreshLive,
  } from '$lib/orders/workspace';
  import { money } from '$lib/pos/money';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Orders overview (orders-kds-brief §4; ORD-FR-05, -06, -73). A plain KPI
   * strip, the live queue (oldest first), and the approval rail. Each figure
   * loads on its own: a failed one shows "—" with Retry and the rest render.
   * Counts and money come from the server aggregate for the business day
   * (BE-ORD-01), never a sum over a loaded list; revenue renders only for
   * MANAGER+ and ACCOUNTANT (Q33), and yesterday's delta only when
   * yesterday's own read succeeded.
   */
  const w = getWorkspace();
  const o = $derived(w.page);
  const queryClient = useQueryClient();
  const now = useNow(30_000);
  const refresh = () => refreshLive(queryClient, o.businessId);

  const today = $derived(dateKey(now.current, { timeZone: o.timezone }));
  const yesterday = $derived.by(() => {
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- local, not state
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  });

  const dayFilter = (key: string) => ({ from: key, to: key, limit: 1, offset: 0 });
  const todaySummary = createQuery(() => ({
    queryKey: [...ordersKeys.summary(o.businessId, dayFilter(today)), 'day'],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrderSummary(w.client, o.businessId, dayFilter(today), o.timezone, o.currency, {
        signal,
      }),
    refetchInterval: () => w.live.poll(15_000),
  }));
  // A closed day: `'past'` keeps it out of the live refresh (perf-plan §2.3).
  const yesterdaySummary = createQuery(() => ({
    queryKey: [...ordersKeys.summary(o.businessId, dayFilter(yesterday)), 'past'],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      fetchOrderSummary(w.client, o.businessId, dayFilter(yesterday), o.timezone, o.currency, {
        signal,
      }),
    staleTime: 5 * 60_000,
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
  const offline = $derived(offlineState.active);
  const retry = (fn: () => unknown) => (offline ? undefined : () => void fn());

  const open = $derived(
    openOrders(active.data).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  );
  const inKitchen = $derived(
    open.filter((x) => x.status === 'active' || x.status === 'preparing').length,
  );

  function countDelta(
    t: OrderSummary | null | undefined,
    y: OrderSummary | null | undefined,
  ): Stat['delta'] {
    if (!t || !y) return null;
    const d = t.count - y.count;
    return {
      text: m.orders_vs_yesterday({ delta: `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)}` }),
      tone: 'neutral',
      direction: d > 0 ? 'up' : d < 0 ? 'down' : 'flat',
    };
  }
  function moneyDelta(
    t: OrderSummary | null | undefined,
    y: OrderSummary | null | undefined,
  ): Stat['delta'] {
    if (!t?.netMinor || y?.netMinor === null || y?.netMinor === undefined) return null;
    const d = t.netMinor - y.netMinor;
    const abs = d < 0n ? -d : d;
    return {
      text: m.orders_vs_yesterday({
        delta: `${d > 0n ? '+' : d < 0n ? '−' : '±'}${money(abs, o.currency)}`,
      }),
      tone: d > 0n ? 'success' : d < 0n ? 'destructive' : 'neutral',
      direction: d > 0n ? 'up' : d < 0n ? 'down' : 'flat',
    };
  }

  const stats = $derived.by((): Stat[] => {
    const t = todaySummary.data;
    const y = yesterdaySummary.isSuccess ? yesterdaySummary.data : null;
    const list: Stat[] = [
      {
        id: 'orders',
        label: m.orders_stat_today(),
        loading: todaySummary.isPending,
        value: todaySummary.isError || !t ? null : String(t.count + local.current.newOrders),
        delta: countDelta(t, y),
        onRetry: retry(() => todaySummary.refetch()),
      },
      {
        id: 'kitchen',
        label: m.orders_stat_kitchen({ vertical: businessVertical() }),
        loading: active.isPending,
        value: active.isError && !active.data ? null : String(inKitchen),
        onRetry: retry(() => active.refetch()),
      },
      {
        id: 'approval',
        label: m.orders_stat_waiting(),
        loading: counts.isPending && approvals.isPending,
        value: waiting === null ? null : String(waiting),
        href: (waiting ?? 0) > 0 ? `${o.tenant}/orders/pending-approval` : null,
        hrefLabel: m.orders_stat_review(),
        onRetry: retry(() => counts.refetch()),
      },
    ];
    // Revenue renders only when the server sends it (BE-ORD-09: STAFF never
    // receive it). The role hint just keeps the skeleton/error tile stable.
    const serverRevenue = todaySummary.isSuccess && t?.netMinor != null;
    if (serverRevenue || (o.access.revenue && !todaySummary.isSuccess)) {
      list.push({
        id: 'revenue',
        label: m.orders_stat_revenue(),
        loading: todaySummary.isPending,
        value:
          todaySummary.isError || !t || t.netMinor === null ? null : money(t.netMinor, o.currency),
        delta: moneyDelta(t, y),
        onRetry: retry(() => todaySummary.refetch()),
      });
    }
    return list;
  });

  let expanded = $state<string | null>(null);
  const takePayment = (order: OrderView) => goto(`${o.tenant}/orders/${order.id}?pay=1`);
</script>

<svelte:head
  ><title
    >{m.orders_page_title({ label: m.orders_back_to_orders(), business: o.businessName })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <StatStrip {stats} />

  <LocalOrdersSection views={local.views} timeZone={o.timezone} />

  <div class="grid gap-10 xl:grid-cols-[minmax(0,1fr)_22.5rem]">
    <section aria-labelledby="live-queue" class="flex min-w-0 flex-col">
      <div class="flex items-baseline justify-between gap-4 border-b pb-3">
        <h2 id="live-queue" class="text-base font-semibold text-foreground">
          {m.orders_live_queue()}
        </h2>
        {#if open.length > 0}
          <a
            href="{o.tenant}/orders/pending"
            class="inline-flex items-center gap-0.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >{m.orders_open_all({ count: open.length })}<Icon
              name="chevron-right"
              class="size-4"
            /></a
          >
        {/if}
      </div>
      {#if active.isPending}
        <div class="flex flex-col divide-y" aria-busy="true">
          <span class="sr-only">{m.orders_loading_open()}</span>
          {#each [0, 1, 2, 3] as i (i)}
            <div class="flex flex-col gap-2 py-3">
              <Skeleton class="h-5 w-40" /><Skeleton class="h-4 w-64" /><Skeleton
                class="h-9 w-full max-w-md"
              />
            </div>
          {/each}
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
        <p class="py-6 text-sm text-muted-foreground">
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
    </section>

    {#if approvals.isError || (approvals.data?.total ?? 0) > 0}
      <section aria-labelledby="needs-approval" class="flex min-w-0 flex-col">
        <div class="flex items-baseline justify-between gap-4 border-b pb-3">
          <h2
            id="needs-approval"
            class="flex items-center gap-2 text-base font-semibold text-foreground"
          >
            {m.orders_needs_approval()}
            {#if approvals.data}<span
                class="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-warning-soft px-1.5 text-xs font-semibold text-warning-soft-foreground tabular-nums"
                >{approvals.data.total}</span
              >{/if}
          </h2>
          <a
            href="{o.tenant}/orders/pending-approval"
            class="inline-flex items-center gap-0.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >{m.orders_view_all()}<Icon name="chevron-right" class="size-4" /></a
          >
        </div>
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
      </section>
    {/if}
  </div>
</div>

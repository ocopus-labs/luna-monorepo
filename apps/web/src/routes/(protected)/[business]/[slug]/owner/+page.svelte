<script lang="ts">
  import {
    chartHours,
    clockLeft,
    comparisonLabel,
    dateKey,
    deltaView,
    discountWords,
    fetchOwnerAlerts,
    fetchOwnerToday,
    fetchPendingApprovals,
    formatMoney,
    formatMoneyCompact,
    formatRelative,
    formatTime,
    hourLabel,
    ordersSocketManager,
    overlayOwnerToday,
    ownerKeys,
    safeAlertPath,
    secondsUntil,
    shortDay,
    toSectionState,
    weekdayOf,
    type NativePushStatus,
    type PendingApproval,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient, useRoom } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    OWNER_RELOCK_MINUTES,
    REMOTE_APPROVAL_SOCKET_EVENT,
    type OwnerRelockMinutes,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    ConnectionIndicator,
    ErrorState,
    Icon,
    Kpi,
    KpiGrid,
    ListSkeleton,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    Skeleton,
    countText,
    toast,
    type Delta,
  } from '@ocopus/ui';
  import { ComparisonBars, type ComparisonDatum } from '@ocopus/ui/charts';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { onMount } from 'svelte';
  import { useHomeLive } from '$lib/analytics/live.svelte';
  import { alertsStatus, askForAlerts } from '$lib/device/alerts';
  import { ownerLock } from '$lib/device/owner-lock.svelte';
  import { publicEnv } from '$lib/env';
  import { persisted } from '$lib/local/persisted';
  import { useLocalFigures } from '$lib/offline/local-figures.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import ApprovalSheet from '$lib/owner/ApprovalSheet.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Owner home (NAT-08; native-apps-brief §2.1, §2.2): the owner's phone.
   * How today is going (server aggregates in the outlet's currency and
   * business day), what is waiting for them (remote approvals from the
   * till), and their own alerts from the last seven days. One page surface,
   * hairline-divided sections, no boxes. On a personal phone in the app the
   * figures re-lock behind the system biometric after the app has been in
   * the background (`ownerLock`).
   */
  let { data }: PageProps = $props();
  const o = $derived(data.owner);
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const businessId = $derived(o?.businessId ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const cur = $derived(business?.currency ?? 'INR');
  const appName = publicEnv().PUBLIC_APP_NAME;
  const client = browserStaffClient();

  const firstName = $derived((data.user.name ?? '').trim().split(/\s+/)[0] ?? '');
  // The greeting follows the outlet's clock, like everything else here.
  const hour = $derived(
    Number(
      new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: tz }).format(
        Date.now(),
      ),
    ),
  );
  const greeting = $derived.by(() => {
    const name = firstName;
    if (hour < 12)
      return name ? m.dash_owner_good_morning_named({ name }) : m.dash_owner_good_morning();
    if (hour < 17)
      return name ? m.dash_owner_good_afternoon_named({ name }) : m.dash_owner_good_afternoon();
    return name ? m.dash_owner_good_evening_named({ name }) : m.dash_owner_good_evening();
  });
  const todayKey = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');

  // ── Lock (personal phone in the app) ──────────────────────────────────
  onMount(() => (o?.allowed ? ownerLock.start() : undefined));
  const locked = $derived(ownerLock.applies && ownerLock.locked);

  // ── Today ────────────────────────────────────────────────────────────
  const live = useHomeLive({
    businessId: () => (o?.today && !locked ? businessId : null),
    enabled: () => true,
    onLive: () => void today.refetch(),
    onMoney: () => void today.refetch(),
  });
  // OFF-04b: on an owner's or manager's device the figures are kept
  // (encrypted, `persistFor: 'manager'`), so offline they show from the
  // device, with this device's unsent sales added on top.
  const queryClient = useQueryClient();
  const today = createQuery(() =>
    persisted(
      {
        queryKey: ownerKeys.today(businessId),
        queryFn: () => fetchOwnerToday(client, businessId),
        enabled: browser && !!o?.today && !locked,
        refetchInterval: live.down ? live.poll(60_000) : false,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  const local = useLocalFigures(
    () => businessId,
    () => tz,
  );
  const t = $derived(
    today.data ? overlayOwnerToday(today.data, local.current, todayKey) : undefined,
  );
  const notSent = $derived(local.current.orders.length);
  const offline = $derived(offlineState.active);
  const savedAt = $derived(
    offline && today.data ? formatTime(today.data.asOf, { timeZone: tz }) : null,
  );
  const money = (v: number) => formatMoney(v, t?.currency ?? cur);
  const cmpWords = $derived(t ? comparisonLabel(t.comparison) : '');
  const asOf = $derived(t ? formatTime(t.asOf, { timeZone: tz }) : null);
  const netDelta = $derived(t ? deltaView(t.netSales.compare) : null);

  /** "↑ 12% vs last Tuesday": only with a basis (never "New"). */
  const netKpiDelta = $derived.by<Delta | null>(() => {
    const c = t?.netSales.compare;
    if (!netDelta || !c || c.changePct === null || netDelta.direction === 'new') return null;
    return {
      text: cmpWords ? `${netDelta.amount} ${cmpWords}` : netDelta.amount,
      tone:
        netDelta.tone === 'success'
          ? 'success'
          : netDelta.tone === 'destructive'
            ? 'destructive'
            : 'neutral',
      direction:
        netDelta.direction === 'up' ? 'up' : netDelta.direction === 'down' ? 'down' : 'flat',
    };
  });
  const stamp = $derived(
    savedAt ? m.dash_saved_at({ time: savedAt }) : asOf ? m.dash_as_of({ time: asOf }) : null,
  );

  const hourData = $derived.by<ComparisonDatum[]>(() => {
    if (!t) return [];
    const buckets = t.hours.map((h) => ({
      hour: h.hour,
      orders: h.value,
      previousOrders: h.previousValue,
    }));
    return chartHours(buckets, t.tradingHours, t.currentHour).map((hr) => {
      const b = t.hours[hr];
      const future = hr > t.currentHour;
      return {
        id: `h-${hr}`,
        label: hourLabel(hr),
        longLabel: m.dash_hour_range({ from: hourLabel(hr), to: hourLabel((hr + 1) % 24) }),
        value: future ? 0 : (b?.value ?? 0),
        ghost: b?.previousValue ?? 0,
        pending: hr === t.currentHour,
        display: { value: money(b?.value ?? 0), ghost: money(b?.previousValue ?? 0) },
      };
    });
  });
  const quiet = $derived(!!t && t.hours.every((h) => h.value === 0 && h.previousValue === 0));
  const ghostName = $derived(
    t?.comparison.mode === 'same_weekday'
      ? m.dash_last_weekday({ day: weekdayOf(t.comparison.from) })
      : m.dash_before(),
  );

  // ── Approvals ────────────────────────────────────────────────────────
  const approvalsRoom = useRoom(
    () => (browser && o?.approvals ? ordersSocketManager(publicEnv().PUBLIC_API_BASE ?? '') : null),
    () => (businessId ? { kind: 'business', id: businessId } : null),
    () => ({ [REMOTE_APPROVAL_SOCKET_EVENT]: () => void approvals.refetch() }),
  );
  const approvals = createQuery(() =>
    persisted(
      {
        queryKey: ownerKeys.approvals(businessId),
        queryFn: () => fetchPendingApprovals(client, businessId),
        enabled: browser && !!o?.approvals,
        refetchInterval: approvalsRoom.state.live ? 30_000 : 10_000,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  let now = $state(Date.now());
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    return () => clearInterval(timer);
  });
  const waiting = $derived(
    (approvals.data ?? []).filter((r) => secondsUntil(r.expiresAt, now) > 0),
  );

  const approvalsState = $derived(
    toSectionState(approvals, { isEmpty: () => waiting.length === 0 }),
  );

  // The push deep link (`?approval=<id>`) opens that request once it's loaded.
  let openId = $state<string | null>(null);
  const linked = $derived(page.url.searchParams.get('approval'));
  $effect(() => {
    if (linked && approvals.isSuccess && !locked) {
      openId = linked;
      const url = new URL(page.url);
      url.searchParams.delete('approval');
      void goto(`${url.pathname}${url.search}`, {
        replaceState: true,
        keepFocus: true,
        noScroll: true,
      });
    }
  });
  const openRequest = $derived<PendingApproval | null>(
    openId ? ((approvals.data ?? []).find((r) => r.id === openId) ?? null) : null,
  );
  $effect(() => {
    // A deep link to a request that's already answered or expired.
    if (openId && approvals.isSuccess && !openRequest) {
      toast.info(m.dash_owner_request_gone());
      openId = null;
    }
  });

  // ── Alerts ───────────────────────────────────────────────────────────
  const alertsList = createQuery(() =>
    persisted(
      {
        queryKey: ownerKeys.alerts(businessId),
        queryFn: () => fetchOwnerAlerts(client, businessId),
        enabled: browser && !!o?.alerts && !locked,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  const alertsState = $derived(toSectionState(alertsList, { isEmpty: (d) => d.length === 0 }));
  const alertIcon = (event: string) =>
    event === 'approval_request' || event === 'manager_approval' || event === 'qr_waiting'
      ? ('approval' as const)
      : event === 'low_stock' || event === 'count_variance'
        ? ('warning' as const)
        : ('bell' as const);

  // ── This phone ───────────────────────────────────────────────────────
  let pushState = $state<NativePushStatus | null>(null);
  let asking = $state(false);
  onMount(() => {
    if (!o?.allowed) return;
    void alertsStatus({ userId: data.user.id, businessId: o.businessId }).then(
      (s) => (pushState = s),
    );
  });
  async function turnOn() {
    if (!o) return;
    asking = true;
    try {
      pushState = await askForAlerts({ userId: data.user.id, businessId: o.businessId });
    } finally {
      asking = false;
    }
  }
  const relockOptions = $derived(
    OWNER_RELOCK_MINUTES.map((n) => ({
      value: String(n),
      label: m.dash_owner_minutes({ count: n }),
    })),
  );
</script>

<svelte:head
  ><title>{o ? m.dash_owner_head_title({ business: o.businessName }) : m.common_home()}</title
  ></svelte:head
>

{#snippet approvalRow(r: PendingApproval, left: number)}
  <span
    class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning-soft-foreground"
  >
    <Icon name="percent" size={20} variant="duotone" />
  </span>
  <span class="flex min-w-0 flex-1 flex-col">
    <span class="text-[0.9375rem] font-medium text-foreground tabular-nums">
      {discountWords(r.discount, money)}{r.discount.type === 'percentage' &&
      r.discount.amount !== null
        ? ` · ${money(r.discount.amount)}`
        : ''}
    </span>
    <span class="truncate text-sm font-normal text-muted-foreground">
      {r.requestedBy.name ?? m.dash_a_cashier()} · {r.order
        ? m.dash_owner_order_n({ number: r.order.orderNumber.split('-').at(-1) ?? '' })
        : m.dash_owner_new_sale()}
    </span>
  </span>
  <span
    class="shrink-0 text-sm font-normal tabular-nums {left < 30
      ? 'text-destructive'
      : 'text-muted-foreground'}"
  >
    {clockLeft(left)}
  </span>
{/snippet}

{#if !o}
  <!-- The tenant layout renders the business state. -->
{:else if !o.allowed}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.common_home()} />
    <PageEmpty
      kind="locked"
      icon="home"
      title={m.dash_owner_not_allowed_title()}
      description={m.dash_owner_not_allowed_body({ business: o.businessName })}
      action={{ label: m.dash_owner_open_device(), href: '/dashboard/device' }}
    />
  </div>
{:else if locked}
  <!-- Nothing below renders while locked: no figure is on screen or in the DOM. -->
  <section
    class="flex min-h-[60dvh] flex-col items-center justify-center gap-5 px-4 text-center"
    aria-labelledby="lock-title"
    data-owner-locked
  >
    <span
      class="flex size-14 items-center justify-center rounded-2xl bg-muted text-muted-foreground"
    >
      <Icon name="lock" size={24} variant="duotone" />
    </span>
    <div class="flex max-w-xs flex-col gap-1.5">
      <h1 id="lock-title" class="text-xl font-semibold tracking-tight">
        {m.dash_owner_locked_title()}
      </h1>
      <p class="text-sm leading-6 text-pretty text-muted-foreground">
        {m.dash_owner_locked_body({ minutes: ownerLock.minutes })}
      </p>
    </div>
    <Button size="touch" loading={ownerLock.unlocking} onclick={() => void ownerLock.unlock()}>
      {m.dash_owner_unlock()}
    </Button>
    {#if ownerLock.problem}
      <p class="max-w-xs text-sm text-destructive" role="alert">{ownerLock.problem}</p>
    {/if}
  </section>
{:else}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8" data-owner-home>
    <PageHeader title={greeting}>
      {#snippet meta()}
        {todayKey ? `${weekdayOf(todayKey)}, ${shortDay(todayKey)}` : ''} · {o.businessName}
      {/snippet}
      {#snippet actions()}
        {#if o.today}
          <ConnectionIndicator
            state={offline ? 'offline' : live.indicator}
            pollSeconds={60}
            updated={asOf ? m.dash_updated_at({ time: asOf }) : null}
            saved={savedAt ? m.dash_offline_saved({ time: savedAt }) : null}
            class="shrink-0"
          />
        {/if}
      {/snippet}
    </PageHeader>

    <div class="grid gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
      <div class="flex min-w-0 flex-col gap-10">
        {#if o.today}
          <section aria-labelledby="today-title" class="flex flex-col gap-10" data-owner-today>
            <h2 id="today-title" class="sr-only">{m.common_today()}</h2>
            {#if today.isError && !t}
              <!-- Offline with nothing saved, the layout words this as "Not saved on this device yet". -->
              <ErrorState
                level={3}
                title={m.dash_owner_today_failed()}
                message={today.error?.message ?? ''}
                onRetry={offline ? undefined : () => void today.refetch()}
                class="items-start text-left"
              />
            {:else}
              <KpiGrid label={m.common_today()} stack loading={today.isPending}>
                {#snippet lead()}
                  <Kpi
                    emphasis="lead"
                    label={m.dash_net_sales()}
                    amount={t ? t.netSales.value : null}
                    currency={t?.currency ?? cur}
                    tone={t && t.netSales.value < 0 ? 'destructive' : 'default'}
                    delta={netKpiDelta}
                    sub={stamp}
                    loading={today.isPending}
                  />
                {/snippet}
                {#if t}
                  <Kpi
                    label={m.dash_orders_label({ count: t.orders })}
                    value={countText(t.orders)}
                    sub={t.openOrders > 0 ? m.dash_open_now({ count: t.openOrders }) : null}
                  />
                  {#if t.bills.value > 0 && t.averageBill.value !== null}
                    <Kpi
                      label={m.dash_avg_bill()}
                      amount={t.averageBill.value}
                      currency={t.currency}
                      sub={m.dash_bills_count({ count: t.bills.value })}
                    />
                  {/if}
                  {#if t.tables}
                    <Kpi
                      label={m.dash_tables_in_use()}
                      value={m.dash_of_total({ value: t.tables.occupied, total: t.tables.total })}
                      sub={t.pendingOrders > 0
                        ? m.dash_waiting_hint({ count: t.pendingOrders })
                        : null}
                      subTone={t.pendingOrders > 0 ? 'warning' : 'default'}
                    />
                  {:else if t.pendingOrders > 0}
                    <Kpi
                      label={m.dash_waiting_to_accept()}
                      value={countText(t.pendingOrders)}
                      tone="warning"
                      action={o.ordersWaiting
                        ? {
                            href: `${o.tenant}/orders/pending-approval`,
                            label: m.finance_u4_owner_review(),
                          }
                        : null}
                    />
                  {/if}
                {/if}
              </KpiGrid>
              {#if t && (notSent > 0 || t.excluded.count > 0)}
                <p class="-mt-6 text-xs text-muted-foreground" data-owner-not-sent>
                  {[
                    notSent > 0 ? m.dash_owner_not_sent({ count: notSent }) : null,
                    t.excluded.count > 0
                      ? m.dash_excluded_sales({
                          count: t.excluded.count,
                          currencies: t.excluded.currencies.join(', '),
                          currency: t.currency,
                        })
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                </p>
              {/if}

              <Section
                title={m.dash_owner_sales_by_hour()}
                description={cmpWords
                  ? m.dash_owner_by_time_ordered_cmp({ comparison: cmpWords })
                  : m.dash_owner_by_time_ordered()}
                id="owner-hours"
              >
                <div data-owner-hours>
                  {#if today.isPending}
                    <Skeleton class="h-44 w-full rounded-xl" />
                  {:else if quiet}
                    <p class="py-6 text-sm text-muted-foreground">
                      {m.dash_owner_no_sales_today()}
                    </p>
                  {:else if t}
                    <ComparisonBars
                      label={m.dash_owner_hours_chart({ comparison: cmpWords })}
                      categoryLabel={m.dash_hour()}
                      valueLabel={m.common_today()}
                      ghostLabel={ghostName}
                      data={hourData}
                      formatTick={(v) => formatMoneyCompact(v, t?.currency ?? cur)}
                    />
                  {/if}
                </div>
              </Section>
            {/if}
          </section>
        {/if}
      </div>

      <div class="flex min-w-0 flex-col gap-10">
        {#if o.approvals}
          <Section
            title={m.dash_owner_approvals()}
            count={waiting.length || null}
            description={m.dash_owner_from_till()}
            id="owner-approvals"
          >
            <div class="flex flex-col gap-2" data-owner-approvals>
              <SectionView
                state={approvalsState}
                noun={m.dash_noun_approvals()}
                onRetry={() => void approvals.refetch()}
                retrying={approvals.isRefetching}
              >
                {#snippet loading()}<ListSkeleton rows={2} />{/snippet}
                {#snippet empty()}
                  <p class="border-y py-4 text-sm leading-6 text-pretty text-muted-foreground">
                    {m.dash_owner_approvals_empty()}
                  </p>
                {/snippet}
                {#snippet data()}
                  {#if o.decide && offline}
                    <p class="text-xs text-muted-foreground">
                      {m.dash_owner_approve_offline()}
                    </p>
                  {/if}
                  <ul class="flex flex-col divide-y border-y">
                    {#each waiting as r (r.id)}
                      {@const left = secondsUntil(r.expiresAt, now)}
                      <li>
                        {#if o.decide && !offline}
                          <Button
                            variant="ghost"
                            class="h-auto min-h-16 w-full justify-start gap-3 rounded-none px-0 py-3 text-left whitespace-normal hover:bg-transparent"
                            onclick={() => (openId = r.id)}
                            data-approval-row
                          >
                            {@render approvalRow(r, left)}
                          </Button>
                        {:else}
                          <div class="flex min-h-16 items-center gap-3 py-3" data-approval-row>
                            {@render approvalRow(r, left)}
                          </div>
                        {/if}
                      </li>
                    {/each}
                  </ul>
                {/snippet}
              </SectionView>
              {#if o.ordersWaiting && t && t.pendingOrders > 0 && t.tables}
                <a
                  href="{o.tenant}/orders/pending-approval"
                  class="flex min-h-12 items-center justify-between gap-3 border-b py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span>
                    {m.dash_owner_pending_orders({ count: t.pendingOrders })}
                  </span>
                  <Icon name="chevron-right" size={20} class="text-muted-foreground" />
                </a>
              {/if}
            </div>
          </Section>
        {/if}

        {#if o.alerts}
          <Section
            title={m.dash_owner_alerts()}
            description={m.dash_owner_last_7_days()}
            id="owner-alerts"
          >
            <div class="flex flex-col gap-2" data-owner-alerts>
              <SectionView
                state={alertsState}
                noun={m.dash_noun_alerts()}
                onRetry={() => void alertsList.refetch()}
                retrying={alertsList.isRefetching}
              >
                {#snippet loading()}<ListSkeleton rows={2} />{/snippet}
                {#snippet empty()}
                  <p class="border-y py-4 text-sm leading-6 text-pretty text-muted-foreground">
                    {m.dash_owner_alerts_empty()}
                  </p>
                {/snippet}
                {#snippet data(list)}
                  <ul class="flex flex-col divide-y border-y">
                    {#each list as a (a.id)}
                      {@const href = safeAlertPath(a.path)}
                      <li>
                        <svelte:element
                          this={href ? 'a' : 'div'}
                          {href}
                          class="flex min-h-14 items-start gap-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <span
                            class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
                          >
                            <Icon name={alertIcon(a.event)} size={16} />
                          </span>
                          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span class="text-sm font-medium text-foreground">{a.title}</span>
                            <span class="text-sm text-pretty text-muted-foreground">{a.body}</span>
                          </span>
                          <time
                            datetime={a.createdAt}
                            class="shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums"
                            title={formatTime(a.createdAt, { timeZone: tz })}
                          >
                            {formatRelative(a.createdAt, now)}
                          </time>
                        </svelte:element>
                      </li>
                    {/each}
                  </ul>
                {/snippet}
              </SectionView>
            </div>
          </Section>
        {/if}
      </div>
    </div>

    {#if o.dashboard || o.reports}
      <nav aria-label={m.dash_owner_more_figures()} class="flex flex-wrap gap-2">
        {#if o.dashboard}
          <Button variant="outline" href="{o.tenant}/dashboard">
            <Icon name="dashboard" size={20} />{m.dash_owner_full_dashboard()}
          </Button>
        {/if}
        {#if o.reports}
          <Button variant="ghost" href="{o.tenant}/dashboard/reports">
            <Icon name="reports" size={20} />{m.dash_reports()}
          </Button>
        {/if}
      </nav>
    {/if}

    {#if ownerLock.applies || pushState === 'prompt' || pushState === 'denied' || pushState === 'registered'}
      <section aria-labelledby="phone-title" class="flex flex-col gap-4 border-t pt-6">
        <h2 id="phone-title" class="text-base font-semibold tracking-tight">
          {m.dash_owner_this_phone()}
        </h2>
        {#if pushState === 'prompt'}
          <div class="flex flex-col gap-3">
            <p class="text-sm leading-6 text-pretty text-muted-foreground">
              {m.dash_owner_push_prompt()}
            </p>
            <Button class="self-start" loading={asking} onclick={turnOn}>
              <Icon name="bell" size={20} />{m.dash_owner_turn_on_alerts()}
            </Button>
          </div>
        {:else if pushState === 'registered'}
          <p class="flex items-center gap-2 text-sm text-muted-foreground">
            <Icon name="check-circle" size={16} class="text-success" />
            {m.dash_owner_alerts_on()}
          </p>
        {:else if pushState === 'denied'}
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            {m.dash_owner_push_denied({ app: appName })}
          </p>
        {/if}
        {#if ownerLock.applies}
          <div class="flex flex-col gap-2">
            <p id="relock-label" class="text-sm font-medium text-foreground">
              {m.dash_owner_relock_label()}
            </p>
            <SegmentedControl
              aria-labelledby="relock-label"
              aria-describedby="relock-hint"
              value={String(ownerLock.minutes)}
              options={relockOptions}
              size="touch"
              block
              onValueChange={(v) => ownerLock.setMinutes(Number(v) as OwnerRelockMinutes)}
            />
            <p id="relock-hint" class="text-[0.8125rem] leading-5 text-muted-foreground">
              {m.dash_owner_relock_hint()}
            </p>
            {#if ownerLock.noLock}
              <Alert tone="warning" role="status">
                {m.dash_owner_no_screen_lock()}
              </Alert>
            {/if}
          </div>
        {/if}
      </section>
    {/if}
  </div>

  {#if o.decide}
    <ApprovalSheet
      request={openRequest}
      {businessId}
      currency={cur}
      timeZone={tz}
      onDone={(outcome) => {
        openId = null;
        if (outcome === 'approved') toast.success(m.dash_owner_approved_toast());
        else if (outcome === 'denied') toast.info(m.dash_owner_denied_toast());
        void approvals.refetch();
      }}
      onOpenChange={(open) => {
        if (!open) openId = null;
      }}
    />
  {/if}
{/if}

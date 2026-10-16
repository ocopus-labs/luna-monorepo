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
  import {
    OWNER_RELOCK_MINUTES,
    REMOTE_APPROVAL_SOCKET_EVENT,
    type OwnerRelockMinutes,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    OFFLINE_NOT_SAVED,
    Button,
    ConnectionIndicator,
    FigureStrip,
    Icon,
    SegmentedControl,
    Skeleton,
    toast,
    type Figure,
  } from '@ocopus/ui';
  import { ComparisonBars, DeltaText, type ComparisonDatum } from '@ocopus/ui/charts';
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
  import StateNotice from '$lib/section/StateNotice.svelte';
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
  const greeting = $derived(
    hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening',
  );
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
  const m = (v: number) => formatMoney(v, t?.currency ?? cur);
  const cmpWords = $derived(t ? comparisonLabel(t.comparison) : '');
  const asOf = $derived(t ? formatTime(t.asOf, { timeZone: tz }) : null);
  const netDelta = $derived(t ? deltaView(t.netSales.compare) : null);

  const lead = $derived<Figure>({
    id: 'net',
    label: 'Net sales',
    title: 'Bills settled today minus refunds made today, including GST and service charge.',
    value: t ? m(t.netSales.value) : null,
    tone: t && t.netSales.value < 0 ? 'destructive' : 'default',
  });
  const figures = $derived<Figure[]>([
    {
      id: 'orders',
      label: t?.orders === 1 ? 'Order' : 'Orders',
      value: t ? String(t.orders) : null,
      hint: t && t.openOrders > 0 ? `${t.openOrders} open now` : null,
    },
    {
      id: 'avg',
      label: 'Average bill',
      title: 'Bills settled ÷ the number of bills. Refunds don’t change it.',
      value: t ? (t.averageBill.value === null ? '—' : m(t.averageBill.value)) : null,
      hint: t ? `${t.bills.value} ${t.bills.value === 1 ? 'bill' : 'bills'}` : null,
    },
    t?.tables
      ? {
          id: 'tables',
          label: 'Tables in use',
          value: `${t.tables.occupied} of ${t.tables.total}`,
          hint: t.pendingOrders > 0 ? `${t.pendingOrders} waiting to accept` : null,
        }
      : {
          id: 'waiting',
          label: 'Waiting to accept',
          value: t ? String(t.pendingOrders) : null,
          pending: !!t && t.pendingOrders > 0,
        },
  ]);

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
        longLabel: `${hourLabel(hr)} to ${hourLabel((hr + 1) % 24)}`,
        value: future ? 0 : (b?.value ?? 0),
        ghost: b?.previousValue ?? 0,
        pending: hr === t.currentHour,
        display: { value: m(b?.value ?? 0), ghost: m(b?.previousValue ?? 0) },
      };
    });
  });
  const quiet = $derived(!!t && t.hours.every((h) => h.value === 0 && h.previousValue === 0));
  const ghostName = $derived(
    t?.comparison.mode === 'same_weekday' ? `Last ${weekdayOf(t.comparison.from)}` : 'Before',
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
      toast.info('That request was already answered or has expired.');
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
  const relockOptions = OWNER_RELOCK_MINUTES.map((n) => ({ value: String(n), label: `${n} min` }));
</script>

<svelte:head><title>Home{o ? ` · ${o.businessName}` : ''}</title></svelte:head>

{#snippet approvalRow(r: PendingApproval, left: number)}
  <span
    class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-warning-soft text-warning-soft-foreground"
  >
    <Icon name="percent" size={20} variant="duotone" />
  </span>
  <span class="flex min-w-0 flex-1 flex-col">
    <span class="text-[0.9375rem] font-medium text-foreground tabular-nums">
      {discountWords(r.discount, m)}{r.discount.type === 'percentage' && r.discount.amount !== null
        ? ` · ${m(r.discount.amount)}`
        : ''}
    </span>
    <span class="truncate text-sm font-normal text-muted-foreground">
      {r.requestedBy.name ?? 'A cashier'} · {r.order
        ? `order ${r.order.orderNumber.split('-').at(-1)}`
        : 'new sale'}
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
  <StateNotice
    icon="home"
    title="Owner home is for owners and managers"
    body="Your role in {o.businessName} doesn’t include it. Choose another mode for this phone in Account › This device."
    href="/dashboard/device"
    action="Open This device"
  />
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
      <h1 id="lock-title" class="text-xl font-semibold tracking-tight">Owner home is locked</h1>
      <p class="text-sm leading-6 text-pretty text-muted-foreground">
        You were away for more than {ownerLock.minutes} minutes. Unlock to see today’s figures.
      </p>
    </div>
    <Button size="touch" loading={ownerLock.unlocking} onclick={() => void ownerLock.unlock()}>
      Unlock
    </Button>
    {#if ownerLock.problem}
      <p class="max-w-xs text-sm text-destructive" role="alert">{ownerLock.problem}</p>
    {/if}
  </section>
{:else}
  <div class="flex max-w-2xl flex-col gap-10 pb-24 sm:pb-8" data-owner-home>
    <header class="flex items-end justify-between gap-4">
      <div class="flex min-w-0 flex-col gap-1">
        <h1
          class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-balance text-foreground"
        >
          {greeting}{firstName ? `, ${firstName}` : ''}
        </h1>
        <p class="text-sm leading-6 text-muted-foreground">
          {todayKey ? `${weekdayOf(todayKey)}, ${shortDay(todayKey)}` : ''} · {o.businessName}
        </p>
      </div>
      {#if o.today}
        <ConnectionIndicator
          state={offline ? 'offline' : live.indicator}
          pollSeconds={60}
          updated={asOf ? `Updated ${asOf}` : null}
          saved={savedAt ? `Offline · saved ${savedAt}` : null}
          compact
          class="shrink-0"
        />
      {/if}
    </header>

    {#if o.today}
      <section aria-labelledby="today-title" class="flex flex-col gap-6" data-owner-today>
        <h2 id="today-title" class="sr-only">Today</h2>
        {#if today.isError && !t && offline}
          <!-- OFF-04b: offline with nothing saved: calm, not an error. -->
          <StateNotice
            level={3}
            icon="wifi-off"
            title={OFFLINE_NOT_SAVED.title}
            body={OFFLINE_NOT_SAVED.message}
          />
        {:else if today.isError && !t}
          <p class="text-sm text-muted-foreground">
            Couldn’t load today’s figures.
            <Button
              variant="link"
              size="sm"
              class="h-auto px-0 after:-inset-x-1 after:-inset-y-3"
              onclick={() => void today.refetch()}>Retry</Button
            >
          </p>
        {:else}
          <div class="flex flex-col gap-3">
            <FigureStrip
              label="Today"
              caption={savedAt ? `saved ${savedAt}` : asOf ? `as of ${asOf}` : null}
              {lead}
              figures={t ? figures : figures.map((f) => ({ ...f, value: null }))}
              loading={today.isPending}
              onRetry={today.isError && !offline ? () => void today.refetch() : null}
            >
              {#snippet delta()}
                {#if netDelta}
                  <DeltaText
                    direction={netDelta.direction}
                    amount={netDelta.amount}
                    tone={netDelta.tone}
                    context={cmpWords}
                  />
                {/if}
              {/snippet}
            </FigureStrip>
            {#if t && notSent > 0}
              <p class="text-xs text-muted-foreground" data-owner-not-sent>
                Includes {notSent}
                {notSent === 1 ? 'order' : 'orders'} on this device not sent yet. The server’s figures
                replace them once they sync.
              </p>
            {/if}
            {#if t && t.excluded.count > 0}
              <p class="text-xs text-muted-foreground">
                {t.excluded.count}
                {t.excluded.count === 1 ? 'sale' : 'sales'} in {t.excluded.currencies.join(', ')}
                {t.excluded.count === 1 ? 'isn’t' : 'aren’t'} included: figures are in {t.currency}
                only.
              </p>
            {/if}
          </div>

          <div class="flex flex-col gap-3" data-owner-hours>
            <div class="flex flex-col gap-0.5">
              <h3 class="text-base font-semibold tracking-tight">Sales by hour</h3>
              <p class="text-[0.8125rem] leading-5 text-muted-foreground">
                By time ordered{cmpWords ? ` · ${cmpWords}` : ''}
              </p>
            </div>
            {#if today.isPending}
              <Skeleton class="h-44 w-full rounded-xl" />
            {:else if quiet}
              <p class="border-y py-8 text-center text-sm text-muted-foreground">
                No sales yet today.
              </p>
            {:else if t}
              <ComparisonBars
                label="Sales by hour, today {cmpWords}"
                categoryLabel="Hour"
                valueLabel="Today"
                ghostLabel={ghostName}
                data={hourData}
                formatTick={(v) => formatMoneyCompact(v, t?.currency ?? cur)}
              />
            {/if}
          </div>
        {/if}
      </section>
    {/if}

    {#if o.approvals}
      <section aria-labelledby="approvals-title" class="flex flex-col gap-2" data-owner-approvals>
        <div class="flex items-baseline justify-between gap-3">
          <h2 id="approvals-title" class="text-base font-semibold tracking-tight">
            Approvals{waiting.length ? ` · ${waiting.length}` : ''}
          </h2>
          <span class="text-xs text-muted-foreground">From the till</span>
        </div>
        <SectionView
          state={approvalsState}
          noun="approvals"
          onRetry={() => void approvals.refetch()}
          retrying={approvals.isRefetching}
        >
          {#snippet loading()}
            <ul class="flex flex-col divide-y border-y">
              {#each [0, 1] as i (i)}
                <li class="flex min-h-16 items-center gap-3 py-3">
                  <Skeleton class="size-10 rounded-xl" />
                  <div class="flex flex-1 flex-col gap-1.5">
                    <Skeleton class="h-4 w-28" /><Skeleton class="h-3.5 w-40" />
                  </div>
                </li>
              {/each}
            </ul>
          {/snippet}
          {#snippet empty()}
            <p class="border-y py-4 text-sm leading-6 text-pretty text-muted-foreground">
              Nothing is waiting. When a till asks for a discount, it shows up here and on your lock
              screen.
            </p>
          {/snippet}
          {#snippet data()}
            {#if o.decide && offline}
              <p class="text-xs text-muted-foreground">
                You can approve or decline once the internet is back.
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
        {#if o.ordersWaiting && t && t.pendingOrders > 0}
          <a
            href="{o.tenant}/orders/pending-approval"
            class="flex min-h-12 items-center justify-between gap-3 border-b py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>
              {t.pendingOrders}
              {t.pendingOrders === 1 ? 'QR or online order' : 'QR and online orders'} waiting to accept
            </span>
            <Icon name="chevron-right" size={20} class="text-muted-foreground" />
          </a>
        {/if}
      </section>
    {/if}

    {#if o.alerts}
      <section aria-labelledby="alerts-list-title" class="flex flex-col gap-2" data-owner-alerts>
        <div class="flex items-baseline justify-between gap-3">
          <h2 id="alerts-list-title" class="text-base font-semibold tracking-tight">Alerts</h2>
          <span class="text-xs text-muted-foreground">Last 7 days</span>
        </div>
        <SectionView
          state={alertsState}
          noun="alerts"
          onRetry={() => void alertsList.refetch()}
          retrying={alertsList.isRefetching}
        >
          {#snippet loading()}
            <ul class="flex flex-col divide-y border-y">
              {#each [0, 1, 2] as i (i)}
                <li class="flex min-h-14 items-center gap-3 py-2.5">
                  <Skeleton class="size-8 rounded-lg" />
                  <div class="flex flex-1 flex-col gap-1.5">
                    <Skeleton class="h-3.5 w-32" /><Skeleton class="h-3.5 w-48" />
                  </div>
                </li>
              {/each}
            </ul>
          {/snippet}
          {#snippet empty()}
            <p class="border-y py-4 text-sm leading-6 text-pretty text-muted-foreground">
              No alerts in the last 7 days. The ones sent to your phone are listed here.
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
      </section>
    {/if}

    {#if o.dashboard || o.reports}
      <nav aria-label="More figures" class="flex flex-wrap gap-2">
        {#if o.dashboard}
          <Button variant="outline" href="{o.tenant}/dashboard">
            <Icon name="dashboard" size={20} />Full dashboard
          </Button>
        {/if}
        {#if o.reports}
          <Button variant="ghost" href="{o.tenant}/dashboard/reports">
            <Icon name="reports" size={20} />Reports
          </Button>
        {/if}
      </nav>
    {/if}

    {#if ownerLock.applies || pushState === 'prompt' || pushState === 'denied' || pushState === 'registered'}
      <section aria-labelledby="phone-title" class="flex flex-col gap-4 border-t pt-6">
        <h2 id="phone-title" class="text-base font-semibold tracking-tight">This phone</h2>
        {#if pushState === 'prompt'}
          <div class="flex flex-col gap-3">
            <p class="text-sm leading-6 text-pretty text-muted-foreground">
              Get a notification when the till asks for an approval or an order is waiting.
              Notifications never show amounts on the lock screen.
            </p>
            <Button class="self-start" loading={asking} onclick={turnOn}>
              <Icon name="bell" size={20} />Turn on alerts
            </Button>
          </div>
        {:else if pushState === 'registered'}
          <p class="flex items-center gap-2 text-sm text-muted-foreground">
            <Icon name="check-circle" size={16} class="text-success" />
            Alerts are on. Choose which ones in Account › Notifications.
          </p>
        {:else if pushState === 'denied'}
          <p class="text-sm leading-6 text-pretty text-muted-foreground">
            Notifications are off for {appName} on this phone. Turn them on in the phone’s settings, under
            {appName} › Notifications.
          </p>
        {/if}
        {#if ownerLock.applies}
          <div class="flex flex-col gap-2">
            <p id="relock-label" class="text-sm font-medium text-foreground">
              Lock Owner home after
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
              Away from the app for this long, and it asks for your fingerprint, face or screen lock
              before showing figures again.
            </p>
            {#if ownerLock.noLock}
              <Alert tone="warning" role="status">
                This phone has no screen lock, so Owner home can’t lock. Set one up in the phone’s
                settings.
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
        if (outcome === 'approved') toast.success('Approved. The till can apply it now.');
        else if (outcome === 'denied') toast.info('Denied. The till has been told.');
        void approvals.refetch();
      }}
      onOpenChange={(open) => {
        if (!open) openId = null;
      }}
    />
  {/if}
{/if}

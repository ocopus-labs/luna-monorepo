<script lang="ts">
  import { stepLabel, stepProgressLabel } from '$lib/onboarding/labels';
  import AskPrompt from '$lib/assistant/AskPrompt.svelte';
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    PERIOD_PRESETS,
    analyticsKeys,
    chartHours,
    comparisonLabel,
    dateKey,
    deltaView,
    deriveSteps,
    fetchHome,
    fetchOnboarding,
    fetchOverview,
    formatMoney,
    overlayHome,
    overlayOverview,
    formatMoneyCompact,
    formatTime,
    hourLabel,
    periodFromParams,
    periodLabel,
    presetPeriod,
    shortDay,
    stepPeriod,
    stepProgress,
    visibleSteps,
    weekdayOf,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { persisted } from '$lib/local/persisted';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { useLocalFigures } from '$lib/offline/local-figures.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import { FEATURE_REGISTRY } from '@ocopus/domain/browser';
  import {
    Alert,
    OFFLINE_NOT_SAVED,
    Button,
    ConnectionIndicator,
    FigureStrip,
    Icon,
    LiveList,
    PeriodStepper,
    Progress,
    SegmentedControl,
    Skeleton,
    StatusBadge,
    type Figure,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import {
    BarList,
    ComparisonBars,
    DeltaText,
    Sparkline,
    type BarListItem,
    type ComparisonDatum,
  } from '@ocopus/ui/charts';
  import { useHomeLive } from '$lib/analytics/live.svelte';
  import OtherOutlets from '$lib/analytics/OtherOutlets.svelte';
  import {
    resourceCount,
    resourceCountWord,
    resourceNoun,
    resourceNounOne,
    resourceWord,
  } from '$lib/analytics/labels';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { nowRows } from '$lib/analytics/now';
  import { orderStatus, placeLabel, shortNumber, sourceLabel } from '$lib/orders/format';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The business home (analytics-brief §6.1, an01–an07; PRD 14 ANL-FR-15,
   * -38, -42). How today is going (the strip and the hour chart), what needs
   * someone right now (the "Now" column) and the shape of the day (top
   * items, recent orders). One page surface, two columns at ≥ 1024, no
   * boxes except the setup panel.
   *
   * Two queries, one per section: `home` (every member, no money) and
   * `overview` (revenue roles only; STAFF never request it). Live: the
   * orders room refetches on events; `home` also polls every 30 s while
   * today is open (approvals, stock and bookings aren't evented), and
   * `overview` falls back to a 60 s poll when the socket is down.
   */
  let { data }: PageProps = $props();
  const vertical = $derived(businessVertical());
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const access = $derived(data.home);
  const client = browserStaffClient();

  const businessId = $derived(business?.id ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const cur = $derived(business?.currency ?? 'INR');
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const role = $derived(ctx?.role ?? '');
  const money = $derived(!!access?.money);

  const params = $derived(page.url.searchParams);
  const today = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');
  const period = $derived(periodFromParams(params, today));
  const rangeLabel = $derived(periodLabel(period, today));
  const isToday = $derived(period.from === today && period.to === today);

  // ── Live ─────────────────────────────────────────────────────────────
  const live = useHomeLive({
    businessId: () => (business ? business.id : null),
    enabled: () => isToday,
    onLive: () => void home.refetch(),
    onMoney: () => {
      if (overview.isEnabled) void overview.refetch();
    },
  });

  // OFF-04b: an owner's or manager's device keeps these (encrypted,
  // `persistFor: 'manager'`; never for STAFF), so offline the dashboard
  // draws from the device, with this device's unsent orders added on top.
  const queryClient = useQueryClient();
  const home = createQuery(() =>
    persisted(
      {
        queryKey: analyticsKeys.home(businessId, period.from, period.to),
        queryFn: () => fetchHome(client, businessId, period.from, period.to),
        enabled: browser && !!business,
        refetchInterval: isToday ? live.poll(30_000) : false,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );
  const local = useLocalFigures(
    () => businessId,
    () => tz,
  );
  const offline = $derived(offlineState.active);
  const firstDay = $derived(
    !!home.data && home.data.firstOrderAt === null && local.current.orders.length === 0,
  );
  const hasOrders = $derived(!!home.data && home.data.firstOrderAt !== null);

  const overview = createQuery(() =>
    persisted(
      {
        queryKey: analyticsKeys.overview(businessId, period.from, period.to),
        queryFn: () => fetchOverview(client, businessId, period.from, period.to),
        // No money requests before the first order (an04) or for STAFF (an02).
        enabled: browser && !!business && money && hasOrders,
        refetchInterval: isToday && live.down ? live.poll(60_000) : false,
        refetchOnWindowFocus: true,
      },
      queryClient,
    ),
  );

  // ── Setup checklist (ANL-FR-42): stays until done, then disappears ────
  const onboarding = createQuery(() => ({
    queryKey: ['biz', businessId, 'onboarding'] as const,
    queryFn: () => fetchOnboarding(client, businessId),
    enabled: browser && !!business && !!access?.setup,
  }));
  const steps = $derived.by(() => {
    const status = onboarding.data;
    if (!status || status.isComplete || !business) return null;
    const visible = visibleSteps(status.state.selectedFeatures ?? business.enabledFeatures);
    return deriveSteps(status.state, visible);
  });
  const progress = $derived(steps ? stepProgress(steps) : null);
  const remaining = $derived(
    steps
      ? steps
          .filter((s) => s.state !== 'done' && s.id !== 'launch')
          .map((s) => stepLabel(s.id, vertical))
      : [],
  );

  // ── Range ─────────────────────────────────────────────────────────────
  function setParams(next: Record<string, string | null>) {
    const url = new URL(page.url);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') url.searchParams.delete(k);
      else url.searchParams.set(k, v);
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  const setPeriod = (from: string, to: string) =>
    setParams(from === today && to === today ? { from: null, to: null } : { from, to });

  const disabledFeature = $derived.by(() => {
    const slug = params.get('feature_disabled');
    if (!slug) return null;
    return FEATURE_REGISTRY.find((f) => f.slug === slug)?.labels.default ?? null;
  });

  // ── Figures (server values; offline, plus this device's unsent orders) ──
  // Money is added only to `overview`, which STAFF never request (an02).
  const o = $derived(
    overview.data && money ? overlayOverview(overview.data, local.current, today) : overview.data,
  );
  const h = $derived(home.data ? overlayHome(home.data, local.current, today) : undefined);
  const notSent = $derived(isToday ? local.current.orders.length : 0);
  const savedAt = $derived(
    offline && home.data ? formatTime(home.data.asOf, { timeZone: tz }) : null,
  );
  const cmp = $derived(o?.comparison ?? h?.hours.comparison);
  const cmpWords = $derived(cmp ? comparisonLabel(cmp) : '');
  const fm = (v: number) => formatMoney(v, cur);
  const asOf = $derived(
    o ? formatTime(o.asOf, { timeZone: tz }) : h ? formatTime(h.asOf, { timeZone: tz }) : null,
  );

  const leadMoney = $derived<Figure>({
    id: 'net',
    label: m.dash_net_sales(),
    title: isToday ? m.dash_owner_net_sales_title() : m.dash_net_sales_title_period(),
    value: o ? fm(o.figures.netSales.value) : null,
    tone: o && o.figures.netSales.value < 0 ? 'destructive' : 'default',
    hint:
      o && o.figures.refunds.value > 0
        ? m.dash_billed_refunded({
            billed: fm(o.figures.grossSales.value),
            refunded: fm(o.figures.refunds.value),
          })
        : null,
  });
  const moneyFigures = $derived<Figure[]>([
    {
      id: 'orders',
      label: m.dash_orders_label({ count: h ? h.orders.orders : 2 }),
      value: h ? String(h.orders.orders) : null,
      hint: h && h.orders.open > 0 ? m.dash_open_count({ count: h.orders.open }) : null,
    },
    {
      id: 'avg',
      label: m.dash_avg_bill(),
      title: m.dash_owner_avg_bill_title(),
      value: o
        ? o.figures.averageBill.value === null
          ? '—'
          : fm(o.figures.averageBill.value)
        : null,
      hint: o ? m.dash_bills_count({ count: o.figures.bills.value }) : null,
    },
    {
      id: 'taken',
      label: m.dash_money_taken(),
      title: m.dash_money_taken_title(),
      value: o ? fm(o.figures.moneyTaken.value) : null,
      hint:
        o && o.figures.moneyTaken.pending.selfReportCount > 0
          ? m.dash_awaiting_confirmation({
              amount: fm(o.figures.moneyTaken.pending.selfReportAmount),
            })
          : null,
      pending: !!o && o.figures.moneyTaken.pending.selfReportCount > 0,
    },
  ]);
  const netDelta = $derived(o ? deltaView(o.figures.netSales.compare) : null);

  const staffLead = $derived<Figure>({
    id: 'orders',
    label: m.dash_orders_label({ count: h?.orders.orders ?? 2 }),
    value: h ? String(h.orders.orders) : null,
    hint:
      h && h.orders.cancelled > 0 ? m.dash_cancelled_count({ count: h.orders.cancelled }) : null,
  });
  const staffFigures = $derived<Figure[]>([
    { id: 'open', label: m.dash_open_now_label(), value: h ? String(h.live.openOrders) : null },
    ...(h?.live.kitchen
      ? [
          {
            id: 'kitchen',
            label: m.dash_in_kitchen({ vertical }),
            value: String(h.live.kitchen.tickets),
          },
        ]
      : []),
    { id: 'done', label: m.dash_completed(), value: h ? String(h.orders.completed) : null },
  ]);

  // ── Hour chart (M19, by time ordered) ─────────────────────────────────
  let chartMode = $state<'orders' | 'sales'>('orders');
  const ghostName = $derived(
    cmp?.mode === 'same_weekday'
      ? m.dash_last_weekday({ day: weekdayOf(cmp.from) })
      : m.dash_previous_period(),
  );
  const showSales = $derived(chartMode === 'sales' && !!o);
  const hourData = $derived.by<ComparisonDatum[]>(() => {
    if (!h) return [];
    const hours = chartHours(h.hours.buckets, h.hours.tradingHours, h.hours.currentHour);
    const sales = showSales;
    return hours.map((hour) => {
      const b = h.hours.buckets[hour];
      const ob = o?.hours[hour];
      const future = h.hours.currentHour !== null && hour > h.hours.currentHour;
      // QA I18N-1: the business's own word (a shop counts bills).
      const orders = (n: number) => resourceCount(n, access?.labels.orders ?? 'Orders');
      return {
        id: `h-${hour}`,
        label: hourLabel(hour),
        longLabel: m.dash_hour_range({ from: hourLabel(hour), to: hourLabel((hour + 1) % 24) }),
        value: future ? 0 : sales ? (ob?.value ?? 0) : (b?.orders ?? 0),
        ghost: sales ? (ob?.previousValue ?? 0) : (b?.previousOrders ?? 0),
        pending: hour === h.hours.currentHour,
        display: sales
          ? { value: fm(ob?.value ?? 0), ghost: fm(ob?.previousValue ?? 0) }
          : { value: orders(b?.orders ?? 0), ghost: orders(b?.previousOrders ?? 0) },
      };
    });
  });
  const quietDay = $derived(
    !!h && h.hours.buckets.every((b) => b.orders === 0 && b.previousOrders === 0),
  );

  // ── Top items (M16) and categories (M17) ─────────────────────────────
  const itemRows = $derived.by<BarListItem[]>(() => {
    if (money && o) {
      return o.topItems.items.map((i) => ({
        id: i.key,
        label: i.name,
        value: i.quantity,
        display: m.dash_sold_count({ count: i.quantity }),
        hint: fm(i.value),
        image: cloudImage(i.image, 'thumb'),
        tone: 1,
      }));
    }
    return (h?.topItems ?? []).map((i) => ({
      id: i.key,
      label: i.name,
      value: i.quantity,
      display: m.dash_sold_count({ count: i.quantity }),
      image: cloudImage(i.image, 'thumb'),
      tone: 1,
    }));
  });
  const itemTotal = $derived(
    money && o ? o.topItems.totalQuantity : (h?.topItemsTotalQuantity ?? 0),
  );
  const categoryRows = $derived<BarListItem[]>(
    (o?.categories ?? []).map((c, i) => ({
      id: c.categoryId ?? `none-${i}`,
      label: c.name,
      value: c.value,
      display: fm(c.value),
      hint: m.dash_sold_count({ count: c.quantity }),
      tone: 2,
    })),
  );
  const categoryTotal = $derived(o?.topItems.totalValue ?? 0);

  // ── Recent orders ────────────────────────────────────────────────────
  const amounts = $derived(
    new Map((o?.recentOrders ?? []).map((r) => [r.id, formatMoney(r.total, r.currency)])),
  );

  // ── Now ──────────────────────────────────────────────────────────────
  const now = $derived(
    h && access && business
      ? nowRows(h, o, {
          base,
          timeZone: tz,
          currency: cur,
          role,
          labels: access.labels,
          vertical,
          links: access.links,
          reports: access.reports,
          onRetry: () => void home.refetch(),
        })
      : null,
  );
  let showAllNow = $state(false);
  const mobileNow = $derived(now ? (showAllNow ? now.urgent : now.urgent.slice(0, 4)) : []);
  const headerDate = $derived(today ? `${weekdayOf(today)}, ${shortDay(today)}` : '');
</script>

<svelte:head
  ><title>{m.dash_home_head_title({ business: business?.name ?? '' })}</title></svelte:head
>

{#snippet setupPanel()}
  {#if steps && progress && business}
    <section
      aria-labelledby="setup-title"
      class="grid gap-6 rounded-2xl bg-accent-panel p-6 text-accent-panel-foreground sm:p-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:items-end lg:gap-12"
      data-setup-panel
    >
      <div class="flex flex-col gap-3">
        <h2 id="setup-title" class="text-xs font-medium text-accent-panel-foreground/75">
          {m.dash_setup()}
        </h2>
        <p class="text-[2.5rem] leading-none font-semibold tracking-[-0.04em] tabular-nums">
          {progress.done}<span class="text-accent-panel-foreground/55"
            >&nbsp;{m.dash_setup_of({ total: progress.total })}</span
          >
        </p>
        <p class="max-w-sm text-sm leading-6 text-accent-panel-foreground/80">
          {remaining.length > 0
            ? m.dash_setup_still_to_do({ steps: remaining.join(', ') })
            : m.dash_setup_all_done()}
        </p>
      </div>
      <div class="flex flex-col gap-5">
        <Progress
          value={progress.done}
          max={progress.total}
          label={m.dash_setup_progress()}
          valueText={stepProgressLabel(progress)}
          inverse
          hatched
        />
        <div>
          <Button
            href="/business/setup?resume={encodeURIComponent(business.id)}"
            class="bg-accent-panel-foreground text-accent-panel hover:bg-accent-panel-foreground/90"
          >
            {m.dash_setup_continue()}
            <Icon name="arrow-right" />
          </Button>
        </div>
      </div>
    </section>
  {:else if onboarding.isError && !offline}
    <p class="text-sm text-muted-foreground">
      {m.dash_setup_failed()}
      <Button
        variant="link"
        size="sm"
        class="h-auto px-0 after:-inset-x-1 after:-inset-y-3"
        onclick={() => void onboarding.refetch()}>{m.common_retry()}</Button
      >
    </p>
  {/if}
{/snippet}

{#snippet nowSection(variant: 'side' | 'stacked')}
  <section aria-labelledby="now-title-{variant}" class="flex flex-col gap-2" data-now={variant}>
    <div class="flex items-center justify-between gap-3">
      <h2 id="now-title-{variant}" class="text-base font-semibold tracking-tight">
        {m.dash_now()}
      </h2>
      <ConnectionIndicator
        state={offline ? 'offline' : live.indicator}
        pollSeconds={30}
        updated={asOf ? m.dash_updated_at({ time: asOf }) : null}
        saved={savedAt ? m.dash_offline_saved({ time: savedAt }) : null}
        compact
      />
    </div>
    {#if home.isError && !h && offline}
      <p class="py-3 text-sm text-muted-foreground">
        {m.dash_offline_not_saved_line({
          title: OFFLINE_NOT_SAVED.title,
          message: OFFLINE_NOT_SAVED.message,
        })}
      </p>
    {:else if home.isError && !h}
      <p class="py-3 text-sm text-muted-foreground">
        {m.dash_now_failed()}
        <Button
          variant="link"
          size="sm"
          class="h-auto px-0 after:-inset-x-1 after:-inset-y-3"
          onclick={() => void home.refetch()}>{m.common_retry()}</Button
        >
      </p>
    {:else if variant === 'side'}
      <LiveList label={m.dash_now()} items={now?.all ?? []} loading={!now} placeholderRows={6} />
    {:else}
      <LiveList label={m.dash_now()} items={mobileNow} loading={!now} placeholderRows={4} />
      {#if now && now.urgent.length > 4}
        <Button
          variant="ghost"
          size="sm"
          class="self-start"
          aria-expanded={showAllNow}
          onclick={() => (showAllNow = !showAllNow)}
        >
          {showAllNow ? m.dash_show_less() : m.dash_show_all_count({ count: now.urgent.length })}
          <Icon name={showAllNow ? 'arrow-up' : 'arrow-down'} size={16} />
        </Button>
      {/if}
    {/if}
  </section>
{/snippet}

{#snippet otherOutlets()}
  <!-- an08: the caller's other outlets today, each on its own clock. Always
       below the store's own figures (archetypes §1 Overview). -->
  {#if isToday && business}
    <OtherOutlets
      {client}
      currentBusinessId={business.id}
      outletCount={data.businesses?.length ?? 0}
    />
  {/if}
{/snippet}

{#if business && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8" data-home>
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 items-center gap-4">
        <!-- Phones already show the mark in the top bar. -->
        <BusinessMark name={business.name} logo={business.logo} size="xl" class="max-sm:hidden" />
        <div class="flex min-w-0 flex-col gap-1">
          <h1
            class="truncate text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground"
          >
            {business.name}
          </h1>
          <p class="text-[0.875rem] leading-6 text-muted-foreground">
            {isToday ? headerDate : rangeLabel}
          </p>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        {#if !firstDay}
          <PeriodStepper
            label={rangeLabel}
            from={period.from}
            to={period.to}
            max={today}
            presets={PERIOD_PRESETS}
            activePreset={period.preset === 'custom' ? null : period.preset}
            nextDisabled={!stepPeriod(period, 1, today)}
            onPrev={() => {
              const prev = stepPeriod(period, -1, today);
              if (prev) setPeriod(prev.from, prev.to);
            }}
            onNext={() => {
              const next = stepPeriod(period, 1, today);
              if (next) setPeriod(next.from, next.to);
            }}
            onPreset={(id) => {
              const preset = PERIOD_PRESETS.find((p) => p.id === id);
              if (!preset) return;
              const p = presetPeriod(preset.id, today);
              setPeriod(p.from, p.to);
            }}
            onCustom={(from, to) => setPeriod(from, to)}
          />
        {/if}
        {#if access.newOrder}
          <Button href="{base}/pos" class="hidden sm:inline-flex">
            <Icon name="plus" />
            {m.dash_new_noun({ noun: resourceNounOne(access.labels.orders) })}
          </Button>
        {/if}
      </div>
    </header>

    {#if disabledFeature}
      <Alert
        tone="info"
        title={m.dash_feature_off_title({ feature: disabledFeature })}
        role="status"
      >
        {m.dash_feature_off_body({ feature: disabledFeature })}
      </Alert>
    {/if}

    {#if access.assistant && !firstDay}
      <!-- ANL-FR-43: the question goes to the assistant panel, never the URL. -->
      <AskPrompt placeholder={m.dash_ask_placeholder()} />
    {/if}

    {#if home.isPending}
      <div class="flex flex-col gap-6" aria-busy="true">
        <FigureStrip
          label={m.common_today()}
          lead={money ? { ...leadMoney, value: null } : { ...staffLead, value: null }}
          figures={(money ? moneyFigures : staffFigures).map((f) => ({ ...f, value: null }))}
          loading
        />
        <Skeleton class="h-56 w-full rounded-xl" />
      </div>
    {:else if home.isError && !h && offline}
      <!-- OFF-04b: offline with nothing saved for this view: calm, not an error. -->
      <StateNotice
        icon="wifi-off"
        title={OFFLINE_NOT_SAVED.title}
        body={OFFLINE_NOT_SAVED.message}
      />
    {:else if home.isError && !h}
      <Alert tone="destructive" title={m.dash_home_failed_title()} role="alert">
        {m.dash_home_failed_body()}
        {#snippet actions()}
          <Button variant="outline" size="sm" onclick={() => void home.refetch()}
            >{m.common_retry()}</Button
          >
        {/snippet}
      </Alert>
    {:else if firstDay}
      <!-- an04: the checklist and one honest empty frame; no money requests. -->
      {@render setupPanel()}
      <!-- QA-F3 DSH-6: an outlet with no sales of its own (a warehouse / DC)
           still sees the stock work waiting on it. -->
      {#if h && (h.live.transfers || (h.live.lowStock?.count ?? 0) > 0)}
        {@render nowSection('stacked')}
      {/if}
      <section
        aria-labelledby="first-title"
        class="flex flex-col gap-6 border-t pt-8"
        data-first-day
      >
        <div class="flex flex-col gap-2">
          <h2 id="first-title" class="text-lg font-semibold tracking-tight">
            {m.dash_first_title({ noun: resourceNounOne(access.labels.orders) })}
          </h2>
          <p class="max-w-prose text-sm leading-6 text-muted-foreground">
            {m.dash_first_body()}
          </p>
        </div>
        <div class="flex flex-wrap gap-2">
          {#if access.newOrder}
            <Button href="{base}/pos"><Icon name="pos" /> {m.dash_take_order()}</Button>
          {/if}
          {#if access.links.qr}
            <Button variant="outline" href="{base}/tables/qr"
              ><Icon name="qr" /> {m.dash_share_qr()}</Button
            >
          {/if}
          {#if access.links.menu}
            <Button variant="ghost" href="{base}/menu/items"
              >{m.dash_open_menu({ vertical })}</Button
            >
          {/if}
        </div>
        <div class="flex h-40 items-end gap-2 border-b pb-px" aria-hidden="true">
          {#each Array.from({ length: 14 }, (_, i) => i) as i (i)}
            <span class="h-1 flex-1 rounded-full bg-muted"></span>
          {/each}
        </div>
      </section>
      {@render otherOutlets()}
    {:else if h}
      {@render setupPanel()}
      <div
        class={isToday ? 'grid gap-10 xl:grid-cols-[minmax(0,1fr)_21rem] xl:gap-0' : 'grid gap-10'}
      >
        <div
          class={isToday ? 'flex min-w-0 flex-col gap-10 xl:pr-10' : 'flex min-w-0 flex-col gap-10'}
        >
          <!-- Figure strip: money for revenue roles, counts for everyone else. -->
          <div class="flex flex-col gap-3">
            {#if money}
              <FigureStrip
                label={m.dash_sales_range({ range: rangeLabel })}
                caption={savedAt
                  ? m.dash_saved_at({ time: savedAt })
                  : asOf && o
                    ? isToday
                      ? m.dash_as_of({ time: asOf })
                      : m.dash_range_as_of({ range: rangeLabel, time: asOf })
                    : null}
                lead={leadMoney}
                figures={moneyFigures}
                loading={overview.isPending && !offline}
                onRetry={overview.isError && !offline ? () => void overview.refetch() : null}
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
                {#snippet spark()}
                  {#if o && o.spark.length > 1}
                    <Sparkline values={o.spark.map((p) => p.netSales)} class="mb-1.5" />
                  {/if}
                {/snippet}
              </FigureStrip>
              {#if notSent > 0}
                <p class="text-xs text-muted-foreground" data-home-not-sent>
                  {m.dash_owner_not_sent({ count: notSent })}
                </p>
              {/if}
              {#if o && o.excluded.count > 0}
                <p class="text-xs text-muted-foreground">
                  {m.dash_excluded_sales({
                    count: o.excluded.count,
                    currencies: o.excluded.currencies.join(', '),
                    currency: cur,
                  })}
                </p>
              {/if}
            {:else}
              <FigureStrip
                label={m.dash_noun_range({
                  noun: resourceWord(access.labels.orders),
                  range: rangeLabel,
                })}
                lead={staffLead}
                figures={staffFigures}
              />
            {/if}
          </div>

          {#if isToday}
            <div class="xl:hidden">{@render nowSection('stacked')}</div>
          {/if}

          <!-- Hour chart (M19): by time ordered, today vs the same weekday. -->
          <section aria-labelledby="hours-title" class="flex flex-col gap-4">
            <div class="flex flex-wrap items-end justify-between gap-3">
              <div class="flex flex-col gap-0.5">
                <h2 id="hours-title" class="text-base font-semibold tracking-tight">
                  {m.dash_by_hour({
                    noun: showSales ? m.dash_sales() : resourceCountWord(access.labels.orders),
                  })}
                </h2>
                <p class="text-[0.8125rem] leading-5 text-muted-foreground">
                  {m.dash_by_time_ordered_cmp({ comparison: cmpWords })}
                </p>
              </div>
              {#if money && o}
                <SegmentedControl
                  aria-label={m.dash_chart_show()}
                  value={chartMode}
                  options={[
                    { value: 'orders', label: resourceCountWord(access.labels.orders) },
                    { value: 'sales', label: m.dash_sales() },
                  ]}
                  onValueChange={(v) => (chartMode = v === 'sales' ? 'sales' : 'orders')}
                />
              {/if}
            </div>
            {#if quietDay}
              <p class="border-y py-10 text-center text-sm text-muted-foreground">
                {m.dash_no_noun_yet({ noun: resourceNoun(access.labels.orders) })}
              </p>
            {:else}
              <ComparisonBars
                label={m.dash_hours_chart_label({
                  noun:
                    chartMode === 'sales'
                      ? m.dash_sales()
                      : resourceCountWord(access.labels.orders),
                  range: rangeLabel,
                  comparison: cmpWords,
                })}
                categoryLabel={m.dash_hour()}
                valueLabel={isToday ? m.common_today() : m.dash_this_period()}
                ghostLabel={ghostName}
                data={hourData}
                scale={showSales ? undefined : { kind: 'count' }}
                formatTick={showSales ? (v) => formatMoneyCompact(v, cur) : undefined}
              />
            {/if}
          </section>

          <!-- Top items and categories (M16, M17). -->
          <div class="grid gap-10 2xl:grid-cols-2">
            <section aria-labelledby="items-title" class="flex flex-col gap-3">
              <div class="flex items-baseline justify-between gap-3">
                <h2 id="items-title" class="text-base font-semibold tracking-tight">
                  {m.dash_top_items()}
                </h2>
                <span class="text-xs text-muted-foreground">
                  {money ? m.dash_before_discounts() : m.dash_by_quantity()}
                </span>
              </div>
              {#if money && overview.isPending}
                <div class="flex flex-col gap-3">
                  {#each [0, 1, 2, 3, 4] as i (i)}<Skeleton class="h-9 w-full" />{/each}
                </div>
              {:else if itemRows.length === 0}
                <p class="py-4 text-sm text-muted-foreground">{m.dash_nothing_sold()}</p>
              {:else}
                <BarList
                  label={m.dash_top_items_range({ range: rangeLabel })}
                  items={itemRows}
                  total={itemTotal}
                />
              {/if}
            </section>
            {#if money}
              <section aria-labelledby="cats-title" class="flex flex-col gap-3">
                <div class="flex items-baseline justify-between gap-3">
                  <h2 id="cats-title" class="text-base font-semibold tracking-tight">
                    {m.dash_categories()}
                  </h2>
                  <span class="text-xs text-muted-foreground">{m.dash_item_sales()}</span>
                </div>
                {#if overview.isPending}
                  <div class="flex flex-col gap-3">
                    {#each [0, 1, 2] as i (i)}<Skeleton class="h-9 w-full" />{/each}
                  </div>
                {:else if overview.isError && !o && offline}
                  <p class="py-4 text-sm text-muted-foreground">
                    {m.dash_offline_title_dot({ title: OFFLINE_NOT_SAVED.title })}
                  </p>
                {:else if overview.isError && !o}
                  <p class="py-4 text-sm text-muted-foreground">
                    {m.dash_categories_failed()}
                    <Button
                      variant="link"
                      size="sm"
                      class="h-auto px-0 after:-inset-x-1 after:-inset-y-3"
                      onclick={() => void overview.refetch()}>{m.common_retry()}</Button
                    >
                  </p>
                {:else if categoryRows.length === 0}
                  <p class="py-4 text-sm text-muted-foreground">{m.dash_nothing_sold()}</p>
                {:else}
                  <BarList
                    label={m.dash_categories_range({ range: rangeLabel })}
                    items={categoryRows}
                    total={categoryTotal}
                  />
                {/if}
              </section>
            {/if}
          </div>

          <!-- Recent orders, newest first. -->
          <section aria-labelledby="recent-title" class="flex flex-col gap-2">
            <div class="flex items-baseline justify-between gap-3">
              <h2 id="recent-title" class="text-base font-semibold tracking-tight">
                {m.dash_recent_noun({ noun: resourceNoun(access.labels.orders) })}
              </h2>
              {#if access.links.orders}
                <Button variant="link" size="sm" class="px-0" href="{base}/orders"
                  >{m.dash_view_all()}</Button
                >
              {/if}
            </div>
            {#if h.recentOrders.length === 0}
              <p class="py-4 text-sm text-muted-foreground">
                {m.dash_no_noun_period({ noun: resourceNoun(access.labels.orders) })}
              </p>
            {:else}
              <ul
                class="flex flex-col divide-y border-y"
                aria-label={m.dash_recent_noun({ noun: resourceNoun(access.labels.orders) })}
              >
                {#each h.recentOrders as r, i (r.id)}
                  {@const st = orderStatus(r.status)}
                  {@const src = sourceLabel(r)}
                  <li class={i >= 5 ? 'hidden sm:block' : undefined}>
                    {#if 'notSent' in r}
                      <!-- OFF-04b: taken on this device, not sent yet (no server page). -->
                      <div class="flex min-h-12 items-center gap-3 py-2.5" data-recent-not-sent>
                        <span class="w-14 shrink-0 truncate text-sm font-medium tabular-nums">
                          {r.orderNumber}
                        </span>
                        <span class="flex min-w-0 flex-1 flex-col">
                          <span class="truncate text-sm">{placeLabel(r)}</span>
                          <span class="truncate text-xs text-muted-foreground">
                            {m.dash_on_this_device({
                              time: formatTime(r.createdAt, { timeZone: tz }),
                            })}
                          </span>
                        </span>
                        <StatusBadge tone="warning" label={m.dash_waiting_to_send()} />
                      </div>
                    {:else}
                      <a
                        href="{base}/orders/{r.id}"
                        class="flex min-h-12 items-center gap-3 py-2.5 outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span class="w-14 shrink-0 truncate text-sm font-medium tabular-nums">
                          {shortNumber(r)}
                        </span>
                        <span class="flex min-w-0 flex-1 flex-col">
                          <span class="truncate text-sm">{placeLabel(r)}</span>
                          <span class="truncate text-xs text-muted-foreground">
                            {formatTime(r.createdAt, { timeZone: tz })}{src ? ` · ${src}` : ''}
                          </span>
                        </span>
                        <StatusBadge tone={st.tone} label={st.label} />
                        {#if money}
                          <span class="w-24 shrink-0 text-right text-sm tabular-nums">
                            {#if amounts.has(r.id)}{amounts.get(
                                r.id,
                              )}{:else if overview.isPending}<Skeleton
                                class="ml-auto h-4 w-16"
                              />{:else}—{/if}
                          </span>
                        {/if}
                      </a>
                    {/if}
                  </li>
                {/each}
              </ul>
            {/if}
          </section>

          {@render otherOutlets()}
        </div>

        {#if isToday}
          <aside class="hidden xl:block xl:border-l xl:pl-8" aria-label={m.dash_now()}>
            <div class="sticky top-20">{@render nowSection('side')}</div>
          </aside>
        {/if}
      </div>
    {/if}
  </div>
{/if}

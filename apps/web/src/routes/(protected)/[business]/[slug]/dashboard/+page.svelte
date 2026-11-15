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
    deriveSteps,
    fetchHome,
    fetchOnboarding,
    fetchOverview,
    formatMoney,
    overlayHome,
    overlayOverview,
    formatTime,
    periodFromParams,
    periodLabel,
    presetPeriod,
    shortDay,
    stepPeriod,
    stepProgress,
    visibleSteps,
    weekdayOf,
    minutesWords,
    type OverviewData,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { persisted } from '$lib/local/persisted';
  import { useLocalFigures } from '$lib/offline/local-figures.svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import { FEATURE_REGISTRY } from '@ocopus/domain/browser';
  import {
    ActionList,
    Alert,
    Button,
    ConnectionIndicator,
    ErrorState,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Progress,
    Section,
    Skeleton,
    countText,
    deltaText,
    moneyText,
    type ActionItem,
    type KpiDelta,
    type MiniSegment,
  } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { BarList, SparkBar, type BarListItem } from '@ocopus/ui/charts';
  import { useHomeLive } from '$lib/analytics/live.svelte';
  import OtherOutlets from '$lib/analytics/OtherOutlets.svelte';
  import HourBars, { type HourBar } from '$lib/analytics/HourBars.svelte';
  import { needsFrom } from '$lib/analytics/needs';
  import { resourceCount, resourceNoun, resourceNounOne, resourceWord } from '$lib/analytics/labels';
  import BusinessMark from '$lib/shell/BusinessMark.svelte';
  import { nowRows } from '$lib/analytics/now';
  import RecentSales from '$lib/analytics/RecentSales.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import type { PageProps } from './$types';
  import { businessVertical } from '$lib/i18n/vertical';

  /**
   * The store dashboard: the Overview archetype (archetypes.md §1, §9; the
   * approved *Reference/Overview* story; analytics-brief §6.1, an01–an08).
   *
   *  - The store's own net sales lead, with today's hours solid and the same
   *    weekday last week hatched behind them. Four context tiles (bills,
   *    average bill, pieces/items sold, paid by UPI or card), each with a
   *    14-day spark (today hatched), a like-for-like delta ("vs last Tue by
   *    11:00") and its action. At opening (nothing sold yet today) a tile
   *    never shows "−100%": it says "No sales yet today" and what last
   *    week had by now.
   *  - "Needs you" (ActionList) in a 19 rem right column at ≥ 1280, with
   *    recent sales under it; below xl it follows the summary.
   *  - Top items and categories, then the caller's other outlets (#430).
   *  - First run: a first-run empty state with the setup checklist.
   *
   * Two queries: `home` (every member, no money) and `overview` (revenue
   * roles only; STAFF never request it, ANL-FR-38). Both persist on an
   * owner's or manager's device (OFF-04b) and draw under "Saved 10:42"
   * offline, with this device's unsent orders added on top.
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
  // `persistFor: 'manager'`; never for STAFF).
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
    // ML-3: a warehouse's setup has no catalog or tables step.
    const kind = business.businessKind;
    const visible = visibleSteps(status.state.selectedFeatures ?? business.enabledFeatures, kind);
    // CQ-13: the catalog step is done from the server's count, not a stored flag.
    return deriveSteps(status.state, visible, status.catalog, kind);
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
  const o = $derived<OverviewData | undefined>(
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
  const ordersLabel = $derived(access?.labels.orders ?? 'Orders');

  // ── Like for like (D4): never a red −100% at opening ─────────────────
  /** Today with a same-weekday basis: "last Tue … by 11:00". */
  const basisDay = $derived(cmp?.mode === 'same_weekday' ? weekdayOf(cmp.from) : null);
  const opening = (value: number) => isToday && value === 0;
  function tileDelta(
    value: number | null | undefined,
    previous: number | null | undefined,
    higherIsBetter = true,
  ): KpiDelta | null {
    if (value === null || value === undefined || previous === null || previous === undefined)
      return null;
    // Nothing yet today: there is no basis to say "−100%" against.
    if (opening(value)) return null;
    return deltaText(value, previous, { vs: cmpWords, higherIsBetter });
  }
  /** The zero that *is* news at opening, in words, with last week's figure by now. */
  function openingSub(value: number, previous: number, shown: string): string | null {
    if (!opening(value)) return null;
    return previous > 0 && basisDay && cmp?.cutoff
      ? m.dash_tile_none_yet_basis({ day: basisDay, value: shown, time: cmp.cutoff })
      : m.dash_tile_none_yet();
  }

  const net = $derived(o?.figures.netSales);
  const leadDelta = $derived(net ? tileDelta(net.value, net.compare.previous) : null);
  const leadSub = $derived.by(() => {
    if (!net || !o) return null;
    if (opening(net.value)) {
      return net.compare.previous > 0 && basisDay && cmp?.cutoff
        ? m.dash_lead_none_yet_basis({
            day: basisDay,
            amount: fm(net.compare.previous),
            time: cmp.cutoff,
          })
        : m.dash_lead_none_yet();
    }
    return o.figures.refunds.value > 0
      ? m.dash_billed_refunded({
          billed: fm(o.figures.grossSales.value),
          refunded: fm(o.figures.refunds.value),
        })
      : null;
  });

  // ── The lead's hours (today solid, the comparison day hatched) ────────
  const ghostName = $derived(
    cmp?.mode === 'same_weekday'
      ? m.dash_last_weekday({ day: weekdayOf(cmp.from) })
      : m.dash_previous_period(),
  );
  const hourBars = $derived.by<HourBar[]>(() => {
    if (!h) return [];
    const hours = chartHours(h.hours.buckets, h.hours.tradingHours, h.hours.currentHour);
    const sales = money && !!o;
    const orders = (n: number) => resourceCount(n, ordersLabel);
    return hours.map((hour) => {
      const b = h.hours.buckets[hour];
      const ob = o?.hours[hour];
      const value = sales ? (ob?.value ?? 0) : (b?.orders ?? 0);
      const ghost = sales ? (ob?.previousValue ?? 0) : (b?.previousOrders ?? 0);
      return {
        hour,
        value,
        ghost,
        future: h.hours.currentHour !== null && hour > h.hours.currentHour,
        display: sales ? fm(value) : orders(value),
        ghostDisplay: sales ? fm(ghost) : orders(ghost),
      };
    });
  });

  // ── Context tiles ────────────────────────────────────────────────────
  const spark = $derived(o?.spark ?? []);
  const sparkLabel = (label: string) =>
    isToday
      ? m.dash_tile_spark({ label })
      : m.dash_tile_spark_past({ label, day: shortDay(period.to) });
  const pending = $derived(isToday ? 1 : 0);
  const itemsLabel = $derived(vertical === 'retail' ? m.dash_tile_pieces() : m.dash_tile_items());
  const paidBy = $derived(o?.figures.paidBy ?? null);
  const paidByLabel = $derived(
    paidBy?.method === 'card' ? m.dash_tile_paid_by_card() : m.dash_tile_paid_by_upi(),
  );
  const pct = (v: number) => `${v.toLocaleString('en-IN', { maximumFractionDigits: 0 })}%`;
  const paidByDelta = $derived.by<KpiDelta | null>(() => {
    if (!paidBy || paidBy.cutShare === null || paidBy.previousShare === null) return null;
    const pts = Math.round(paidBy.cutShare - paidBy.previousShare);
    if (pts === 0) return { text: `0 ${cmpWords}`, tone: 'neutral', direction: 'flat' };
    return {
      // A mix, not a result: neither colour is "good".
      text: m.dash_tile_pts({ sign: pts > 0 ? '+' : '−', pts: Math.abs(pts), vs: cmpWords }),
      tone: 'neutral',
      direction: pts > 0 ? 'up' : 'down',
    };
  });
  const METHOD_WORDS: Record<string, () => string> = {
    upi: m.dash_method_upi,
    card: m.dash_method_card,
    cash: m.dash_method_cash,
  };
  const methodSegments = $derived.by<MiniSegment[]>(() => {
    const list = o?.figures.methods ?? [];
    const top = list.slice(0, 3);
    const rest = list.slice(3).reduce((s, x) => s + x.amount, 0);
    const segs: MiniSegment[] = top.map((x, i) => ({
      id: x.method,
      label: (METHOD_WORDS[x.method] ?? m.dash_method_other)(),
      value: x.amount,
      display: moneyText(x.amount, cur)?.short ?? '',
      tone: x.method === paidBy?.method ? 1 : i === 0 ? 3 : 2,
    }));
    if (rest > 0)
      segs.push({
        id: 'other',
        label: m.dash_method_other(),
        value: rest,
        display: moneyText(rest, cur)?.short ?? '',
        tone: 8,
      });
    return segs;
  });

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

  // ── Recent sales ─────────────────────────────────────────────────────
  const recentRows = $derived(h?.recentOrders.slice(0, 8) ?? []);

  // ── Needs you ────────────────────────────────────────────────────────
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
  const needs = $derived<ActionItem[]>(now ? needsFrom(now.all) : []);
  const someFailed = $derived(!!now && now.all.some((r) => r.value === null));
  const headerDate = $derived(today ? `${weekdayOf(today)}, ${shortDay(today)}` : '');
  /** A past day or range with nothing billed or placed. */
  const quietPeriod = $derived(
    !isToday &&
      !!h &&
      h.orders.orders === 0 &&
      h.recentOrders.length === 0 &&
      (!money || (!!o && o.figures.bills.value === 0)),
  );
</script>

<svelte:head
  ><title>{m.dash_home_head_title({ business: business?.name ?? '' })}</title></svelte:head
>

{#snippet setupSection()}
  {#if steps && progress && business}
    <Section
      title={m.dash_setup_title()}
      description={remaining.length > 0
        ? m.dash_setup_still_to_do({ steps: remaining.join(', ') })
        : m.dash_setup_all_done()}
      id="setup"
    >
      {#snippet actions()}
        <Button variant="outline" href="/business/setup?resume={encodeURIComponent(business.id)}">
          {m.dash_setup_continue()}
          <Icon name="arrow-right" size={16} />
        </Button>
      {/snippet}
      <div data-setup-panel>
        <Progress
          value={progress.done}
          max={progress.total}
          label={m.dash_setup_progress()}
          valueText={stepProgressLabel(progress)}
          hatched
        />
      </div>
    </Section>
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

{#snippet needsSection(variant: 'side' | 'stacked')}
  <Section title={m.dash_now_needs_you()} id="now-{variant}">
    {#snippet actions()}
      <ConnectionIndicator
        state={offline ? 'offline' : live.indicator}
        pollSeconds={30}
        updated={asOf ? m.dash_updated_at({ time: asOf }) : null}
        saved={savedAt ? m.dash_offline_saved({ time: savedAt }) : null}
        compact
      />
    {/snippet}
    <div class="flex flex-col gap-2" data-now={variant}>
      {#if home.isError && !h}
        <ErrorState
          title={m.dash_now_failed()}
          message={m.dash_home_failed_body()}
          onRetry={() => void home.refetch()}
          level={3}
        />
      {:else}
        <ActionList
          label={m.dash_now_needs_you()}
          items={needs}
          loading={!now}
          skeleton={4}
          empty={m.dash_need_nothing()}
        />
        {#if someFailed}
          <p class="text-[0.8125rem] leading-5 text-muted-foreground">
            {m.dash_need_some_failed()}
            <Button
              variant="link"
              size="sm"
              class="h-auto px-0 after:-inset-x-1 after:-inset-y-3"
              onclick={() => void home.refetch()}>{m.common_retry()}</Button
            >
          </p>
        {/if}
      {/if}
    </div>
  </Section>
{/snippet}

{#snippet recentSection(variant: 'side' | 'stacked')}
  <Section title={m.dash_recent_sales({ noun: resourceNoun(ordersLabel) })} id="recent-{variant}">
    {#snippet actions()}
      {#if access?.links.orders}
        <Button variant="ghost" href="{base}/orders"
          >{m.dash_view_all()}<Icon name="chevron-right" size={16} /></Button
        >
      {/if}
    {/snippet}
    {#if recentRows.length === 0}
      <p class="text-sm text-muted-foreground">
        {m.dash_no_noun_period({ noun: resourceNoun(ordersLabel) })}
      </p>
    {:else}
      {#key `${money}`}
        <RecentSales
          rows={recentRows}
          amounts={o?.recentOrders}
          {money}
          currency={cur}
          timeZone={tz}
          {base}
          label={m.dash_recent_sales({ noun: resourceNoun(ordersLabel) })}
        />
      {/key}
    {/if}
  </Section>
{/snippet}

{#snippet otherOutlets()}
  <!-- an08 / #430: the caller's other outlets today, below the store's own. -->
  {#if isToday && business}
    <OtherOutlets {client} currentBusinessId={business.id} outletCount={data.businesses?.length ?? 0} />
  {/if}
{/snippet}

{#snippet moneySummary()}
  {@const f = o?.figures}
  <KpiGrid
    label={isToday ? m.dash_today_sales() : m.dash_sales_range({ range: rangeLabel })}
    stack
    error={overview.isError && !o && !offline
      ? { message: m.dash_home_failed_body(), onRetry: () => void overview.refetch() }
      : null}
  >
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.dash_net_sales()}
        amount={net?.value ?? null}
        currency={cur}
        delta={leadDelta}
        sub={leadSub}
        tone={net && net.value < 0 ? 'destructive' : 'default'}
        loading={!o}
      >
        {#if hourBars.length > 0}
          <HourBars
            bars={hourBars}
            valueLabel={isToday ? m.common_today() : m.dash_this_period()}
            ghostLabel={ghostName}
            label={m.dash_hours_label({ noun: m.dash_net_sales(), comparison: cmpWords })}
            class="mt-2"
          />
        {/if}
      </Kpi>
    {/snippet}
    <Kpi
      label={m.dash_tile_bills()}
      value={f ? countText(f.bills.value) : null}
      delta={f ? tileDelta(f.bills.value, f.bills.compare.previous) : null}
      sub={f
        ? openingSub(f.bills.value, f.bills.compare.previous, countText(f.bills.compare.previous))
        : null}
      action={access?.links.orders
        ? {
            href: `${base}/orders`,
            label: m.dash_tile_all_orders({ noun: resourceNoun(ordersLabel) }),
          }
        : null}
      loading={!o}
    >
      <SparkBar
        values={spark.map((d) => d.bills)}
        {pending}
        label={sparkLabel(m.dash_tile_bills())}
        class="h-7 w-full"
      />
    </Kpi>
    <Kpi
      label={m.dash_avg_bill()}
      amount={f?.averageBill.value ?? undefined}
      currency={cur}
      value={f && f.averageBill.value === null ? '—' : null}
      exact={f?.averageBill.value != null
        ? moneyText(f.averageBill.value, cur, { compactFrom: Infinity, minor: true })?.exact
        : null}
      delta={f && f.averageBill.compare
        ? tileDelta(f.averageBill.value, f.averageBill.compare.previous)
        : null}
      sub={f ? m.dash_bills_count({ count: f.bills.value }) : null}
      loading={!o}
    >
      <SparkBar
        values={spark.map((d) => d.averageBill ?? null)}
        {pending}
        label={sparkLabel(m.dash_avg_bill())}
        class="h-7 w-full"
      />
    </Kpi>
    <Kpi
      label={itemsLabel}
      value={f?.itemsSold ? countText(f.itemsSold.value) : f ? '—' : null}
      delta={f?.itemsSold ? tileDelta(f.itemsSold.value, f.itemsSold.compare.previous) : null}
      sub={f?.itemsSold
        ? openingSub(
            f.itemsSold.value,
            f.itemsSold.compare.previous,
            countText(f.itemsSold.compare.previous),
          )
        : null}
      action={access?.analytics
        ? { href: `${base}/dashboard/analytics`, label: m.dash_tile_top_items() }
        : null}
      loading={!o}
    >
      <SparkBar
        values={spark.map((d) => d.itemsSold ?? null)}
        {pending}
        label={sparkLabel(itemsLabel)}
        class="h-7 w-full"
      />
    </Kpi>
    <Kpi
      label={paidByLabel}
      value={paidBy && paidBy.share !== null ? pct(paidBy.share) : null}
      quietLine={o && (!paidBy || paidBy.share === null) ? m.dash_tile_no_payments() : null}
      sub={paidBy && paidBy.share !== null
        ? m.dash_tile_share_of({
            amount: moneyText(paidBy.amount, cur)?.short ?? '',
            total: moneyText(paidBy.total, cur)?.short ?? '',
          })
        : null}
      delta={paidByDelta}
      action={access?.links.drawer
        ? { href: `${base}/cash-drawer`, label: m.dash_now_cash_drawer() }
        : null}
      loading={!o}
    >
      <MiniBar label={m.dash_tile_by_method()} segments={methodSegments} />
    </Kpi>
  </KpiGrid>
  {#if notSent > 0}
    <p class="-mt-7 text-xs text-muted-foreground" data-home-not-sent>
      {m.dash_owner_not_sent({ count: notSent })}
    </p>
  {/if}
  {#if o && o.excluded.count > 0}
    <p class="-mt-7 text-xs text-muted-foreground">
      {m.dash_excluded_sales({
        count: o.excluded.count,
        currencies: o.excluded.currencies.join(', '),
        currency: cur,
      })}
    </p>
  {/if}
{/snippet}

{#snippet countSummary()}
  <!-- STAFF: counts only, never money (ANL-FR-38). -->
  <KpiGrid label={m.dash_noun_range({ noun: resourceWord(ordersLabel), range: rangeLabel })} stack>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.dash_orders_label({ count: h?.orders.orders ?? 2 })}
        value={h ? countText(h.orders.orders) : null}
        sub={h && h.orders.cancelled > 0
          ? m.dash_cancelled_count({ count: h.orders.cancelled })
          : null}
        loading={!h}
      >
        {#if hourBars.length > 0}
          <HourBars
            bars={hourBars}
            valueLabel={isToday ? m.common_today() : m.dash_this_period()}
            ghostLabel={ghostName}
            label={m.dash_hours_label({ noun: resourceWord(ordersLabel), comparison: cmpWords })}
            class="mt-2"
          />
        {/if}
      </Kpi>
    {/snippet}
    <Kpi
      label={m.dash_open_now_label()}
      value={h ? countText(h.live.openOrders) : null}
      quietLine={h && h.live.openOrders === 0 ? m.dash_now_nothing_waiting() : null}
      action={access?.links.orders
        ? { href: `${base}/orders`, label: m.dash_need_open() }
        : null}
    />
    {#if h?.live.kitchen}
      <Kpi
        label={m.dash_in_kitchen({ vertical })}
        value={countText(h.live.kitchen.tickets)}
        quietLine={h.live.kitchen.tickets === 0 ? m.dash_now_nothing_waiting() : null}
        sub={h.live.kitchen.oldestMinutes !== null && h.live.kitchen.tickets > 0
          ? m.dash_now_oldest({ age: minutesWords(h.live.kitchen.oldestMinutes) })
          : null}
        subTone={h.live.kitchen.oldestMinutes !== null &&
        h.live.kitchen.oldestMinutes >= h.live.kitchen.slaMinutes
          ? 'warning'
          : 'default'}
        action={access?.links.kitchen
          ? { href: `${base}/kitchen-display/orders`, label: m.dash_need_open() }
          : null}
      />
    {/if}
    <Kpi label={m.dash_completed()} value={h ? countText(h.orders.completed) : null} />
  </KpiGrid>
{/snippet}

{#snippet topItems()}
  <div class="grid gap-10 2xl:grid-cols-2">
    <Section
      title={m.dash_top_items()}
      description={money ? m.dash_before_discounts() : m.dash_by_quantity()}
      id="top"
      loading={money && overview.isPending}
    >
      {#if money && overview.isPending}
        <div class="flex flex-col gap-3">
          {#each [0, 1, 2, 3, 4] as i (i)}<Skeleton class="h-9 w-full" />{/each}
        </div>
      {:else if itemRows.length === 0}
        <p class="text-sm text-muted-foreground">{m.dash_nothing_sold()}</p>
      {:else}
        <BarList
          label={m.dash_top_items_range({ range: rangeLabel })}
          items={itemRows}
          total={itemTotal}
        />
      {/if}
    </Section>
    {#if money && !(o && categoryRows.length === 0 && itemRows.length === 0)}
      <Section
        title={m.dash_categories()}
        description={m.dash_item_sales()}
        id="categories"
        loading={overview.isPending}
        error={overview.isError && !o && !offline
          ? { message: m.dash_categories_failed(), onRetry: () => void overview.refetch() }
          : null}
      >
        {#if overview.isPending}
          <div class="flex flex-col gap-3">
            {#each [0, 1, 2] as i (i)}<Skeleton class="h-9 w-full" />{/each}
          </div>
        {:else if categoryRows.length === 0}
          <p class="text-sm text-muted-foreground">{m.dash_nothing_sold()}</p>
        {:else}
          <BarList
            label={m.dash_categories_range({ range: rangeLabel })}
            items={categoryRows}
            total={categoryTotal}
          />
        {/if}
      </Section>
    {/if}
  </div>
{/snippet}

{#if business && access}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8" data-home>
    <PageHeader title={business.name}>
      {#snippet leading()}
        <!-- Phones already show the mark in the top bar. -->
        <BusinessMark name={business.name} logo={business.logo} size="xl" class="max-sm:hidden" />
      {/snippet}
      {#snippet meta()}
        <span>{isToday ? headerDate : rangeLabel}</span>
        {#if savedAt}
          <span aria-hidden="true">·</span><span>{m.dash_saved_meta({ time: savedAt })}</span>
        {:else if asOf && isToday}
          <span aria-hidden="true">·</span><span>{m.dash_updated_meta({ time: asOf })}</span>
        {/if}
      {/snippet}
      {#snippet actions()}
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
        {#if access.newOrder && !firstDay}
          <Button href="{base}/pos" class="hidden sm:inline-flex">
            <Icon name="plus" size={16} />
            {m.dash_new_noun({ noun: resourceNounOne(ordersLabel) })}
          </Button>
        {/if}
      {/snippet}
    </PageHeader>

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
      <div class="grid gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]" aria-busy="true">
        <KpiGrid label={m.common_today()} stack loading>
          {#snippet lead()}
            <Kpi emphasis="lead" label={m.dash_net_sales()} value="" loading>
              <Skeleton class="h-16 w-full" />
            </Kpi>
          {/snippet}
          <Kpi label={m.dash_tile_bills()} value="" loading />
          <Kpi label={m.dash_avg_bill()} value="" loading />
          <Kpi label={itemsLabel} value="" loading />
          <Kpi label={m.dash_tile_paid_by_upi()} value="" loading />
        </KpiGrid>
        <ActionList label={m.dash_now_needs_you()} items={[]} loading skeleton={4} />
      </div>
    {:else if home.isError && !h}
      <!-- Offline with nothing saved, the tenant layout makes this calm. -->
      <ErrorState
        title={m.dash_home_failed_title()}
        message={m.dash_home_failed_body()}
        onRetry={() => void home.refetch()}
        level={2}
      />
    {:else if firstDay}
      <!-- an04: one first-run state with the setup checklist; no money requests. -->
      <div data-first-day>
      <PageEmpty
        kind="first-run"
        icon="pos"
        title={m.dash_first_run_title()}
        description={m.dash_first_run_body()}
        level={2}
      >
        {#snippet actions()}
          {#if access.newOrder}
            <Button href="{base}/pos"><Icon name="pos" size={16} /> {m.dash_take_order({ vertical })}</Button>
          {/if}
          {#if access.links.qr}
            <Button variant="outline" href="{base}/tables/qr"
              ><Icon name="qr" size={16} /> {m.dash_share_qr()}</Button
            >
          {:else if access.links.menu}
            <Button variant="ghost" href="{base}/menu/items">{m.dash_open_menu({ vertical })}</Button>
          {/if}
          {#if steps && business}
            <!-- CQ-19 (A-24): with the other first-run actions, above the
                 checklist, so a phone shows it on the first screen instead of
                 under the bottom nav. -->
            <Button variant="outline" href="/business/setup?resume={encodeURIComponent(business.id)}">
              {m.dash_setup_continue()}<Icon name="arrow-right" size={16} />
            </Button>
          {/if}
        {/snippet}
        {#snippet preview()}
          {#if steps && business}
            <ol class="flex flex-col divide-y rounded-2xl border text-foreground" data-setup-panel>
              {#each steps.filter((s) => s.id !== 'launch') as step, i (step.id)}
                <li class="flex items-center gap-3 px-4 py-3">
                  <span
                    class={[
                      'flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold',
                      step.state === 'done'
                        ? 'bg-success-soft text-success-soft-foreground'
                        : 'border text-muted-foreground',
                    ]}
                  >
                    {#if step.state === 'done'}<Icon name="check" size={16} />{:else}{i + 1}{/if}
                  </span>
                  <span
                    class={[
                      'text-sm font-medium',
                      step.state === 'done' && 'text-muted-foreground',
                    ]}>{stepLabel(step.id, vertical)}</span
                  >
                </li>
              {/each}
            </ol>
          {/if}
        {/snippet}
      </PageEmpty>
      </div>
      <!-- QA-F3 DSH-6: an outlet with no sales of its own (a DC) still sees the stock work. -->
      {#if h && (h.live.transfers || (h.live.lowStock?.count ?? 0) > 0)}
        {@render needsSection('stacked')}
      {/if}
      {@render otherOutlets()}
    {:else if quietPeriod}
      <PageEmpty
        kind="filtered"
        icon="date"
        title={m.dash_day_empty_title({ noun: resourceNoun(ordersLabel), day: rangeLabel })}
        description={m.dash_day_empty_body()}
        level={2}
      >
        {#snippet actions()}
          <Button variant="outline" onclick={() => setPeriod(today, today)}
            >{m.dash_back_to_today()}</Button
          >
        {/snippet}
      </PageEmpty>
    {:else if h}
      {@render setupSection()}
      <div class={isToday ? 'grid gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]' : 'grid gap-10'}>
        <div class="flex min-w-0 flex-col gap-10">
          {#if money}{@render moneySummary()}{:else}{@render countSummary()}{/if}
          {#if isToday}
            <div class="flex flex-col gap-10 xl:hidden">
              {@render needsSection('stacked')}
            </div>
          {/if}
          {@render topItems()}
          {#if !isToday}{@render recentSection('stacked')}{/if}
          {#if isToday}<div class="xl:hidden">{@render recentSection('stacked')}</div>{/if}
          {@render otherOutlets()}
        </div>
        {#if isToday}
          <aside class="hidden min-w-0 flex-col gap-10 xl:flex" aria-label={m.dash_now_needs_you()}>
            {@render needsSection('side')}
            {@render recentSection('side')}
          </aside>
        {/if}
      </div>
    {/if}
  </div>
{/if}

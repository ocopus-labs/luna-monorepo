<script lang="ts">
  import {
    PERIOD_PRESETS,
    addDays,
    classifyPeriod,
    dateKey,
    fetchLoyaltyOverview,
    formatCount,
    formatMoney,
    formatPoints,
    isValidPeriod,
    loyaltyKeys,
    mondayOf,
    periodLabel,
    presetPeriod,
    shortDay,
    stepPeriod,
    toSectionState,
    type LoyaltyOverview,
    type Period,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    PageTabs,
    PeriodStepper,
    Section,
    Skeleton,
    countColumn,
    createDataTable,
    textColumn,
    cn,
    type MiniSegment,
  } from '@ocopus/ui';
  import { ComboChart, SparkBar } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { loyaltyBlock, loyaltyPage, loyaltyTabs } from '$lib/loyalty/access';
  import LoyaltyGate from '$lib/loyalty/LoyaltyGate.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Loyalty overview (customers-brief §5.4, cu11): what the programme owes
   * (points outstanding and their value today), what moved in the period
   * (earned, redeemed, the redemption rate), what expires soon, earned vs
   * redeemed by week, members by tier and, for managers, the top members by
   * lifetime points (name, tier and points; no contact details). The period
   * is a calendar month by default, in the business timezone. Every figure
   * is the server's.
   *
   * UI-4e (Overview archetype): `PageHeader` with the area's tabs, one
   * `KpiGrid` (points outstanding leads, worth in the outlet's currency;
   * earned with its weeks, redeemed with the rate, expiring, members by
   * tier), a `ComboChart` of earned and redeemed points per week with the
   * net added to balances as the line, and top members on `DataTable`.
   * Closed pages are one `LoyaltyGate` (plan, off, role).
   */
  let { data }: PageProps = $props();
  const p = $derived(loyaltyPage(data));
  const access = $derived(data.loyalty);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const period = $derived.by<Period>(() => {
    const f = params.get('from');
    const t = params.get('to');
    if (f && t && today && isValidPeriod(f, t, today))
      return { from: f, to: t, preset: classifyPeriod(f, t, today) };
    return presetPeriod('this_month', today || '2000-01-01');
  });
  const label = $derived(today ? periodLabel(period, today) : '');

  function setPeriod(next: { from: string; to: string } | null) {
    const url = new URL(page.url);
    if (next) {
      url.searchParams.set('from', next.from);
      url.searchParams.set('to', next.to);
    } else {
      url.searchParams.delete('from');
      url.searchParams.delete('to');
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  const overview = createQuery(() => ({
    queryKey: loyaltyKeys.overview(p?.businessId ?? '', period.from, period.to),
    queryFn: () => fetchLoyaltyOverview(client, p!.businessId, period),
    enabled: !!p && !!access?.overview && !!today,
    placeholderData: (prev: LoyaltyOverview | undefined) => prev,
  }));
  const section = $derived(toSectionState(overview, { isEmpty: () => false }));

  const cur = $derived(p?.currency ?? 'INR');
  const block = $derived(access ? loyaltyBlock(access, 'overview') : null);
  const tabsList = $derived(p && access ? loyaltyTabs(p, access, 'overview') : []);

  // One bar pair per week of the period; a week with no movement is a zero
  // the server didn't send a row for, not a computed figure. The line is
  // what the week added to members' balances (earned less redeemed).
  const weeks = $derived.by(() => {
    const byWeek = new Map((overview.data?.weekly ?? []).map((w) => [w.weekStart, w]));
    const out = [];
    for (let w = mondayOf(period.from); w <= period.to; w = addDays(w, 7)) {
      const row = byWeek.get(w);
      const earned = row?.earned ?? 0;
      const redeemed = row?.redeemed ?? 0;
      out.push({
        id: w,
        label: shortDay(w),
        longLabel: m.loyalty_week_of({ day: shortDay(w) }),
        values: { earned, redeemed, net: earned - redeemed },
        display: {
          earned: formatPoints(earned),
          redeemed: formatPoints(redeemed),
          net: formatPoints(earned - redeemed, { signed: true }),
        },
      });
    }
    return out;
  });
  const anyMovement = $derived(
    !!overview.data && overview.data.weekly.some((w) => w.earned > 0 || w.redeemed > 0),
  );
  const tierSegments = $derived<MiniSegment[]>(
    (overview.data?.byTier ?? [])
      .filter((t) => t.members > 0)
      .map((t, i) => ({
        id: t.tierId,
        label: t.name,
        value: t.members,
        display: formatCount(t.members),
        tone: ((i % 8) + 1) as MiniSegment['tone'],
      })),
  );
  const presets = PERIOD_PRESETS.filter((x) => x.id !== 'today' && x.id !== 'yesterday');

  type TopMember = NonNullable<LoyaltyOverview['topMembers']>[number];
  const topModel = createDataTable<TopMember>({
    get data() {
      return overview.data?.topMembers ?? [];
    },
    getRowId: (r) => r.customerId,
    columns: [
      textColumn<TopMember>({
        id: 'name',
        header: m.common_name(),
        value: (r) => r.customerName,
        sub: (r) => r.tier,
        primary: true,
        def: { enableSorting: false, size: 300 },
      }),
      countColumn<TopMember>({
        id: 'lifetime',
        header: m.loyalty_lifetime_points(),
        count: (r) => r.lifetimePoints,
        def: { enableSorting: false },
      }),
    ],
  });
</script>

<svelte:head
  ><title
    >{p
      ? m.loyalty_head({ page: m.loyalty_title(), business: p.businessName })
      : m.loyalty_title()}</title
  ></svelte:head
>

{#snippet header(description: string)}
  <PageHeader title={m.loyalty_title()} {description}>
    {#snippet actions()}
      {#if access?.settings && access.featureOn && !access.planLocked}
        <Button variant="outline" href={`${p!.tenant}/settings/loyalty`}
          ><Icon name="settings" size={16} />{m.loyalty_programme_rules()}</Button
        >
      {/if}
    {/snippet}
    {#snippet tabs()}
      {#if tabsList.length}<PageTabs label={m.loyalty_title()} tabs={tabsList} />{/if}
    {/snippet}
  </PageHeader>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if block}
  <div class="flex flex-col gap-8">
    {@render header(m.loyalty_lead_short())}
    <LoyaltyGate page={p} {access} {block} section="overview" />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-8">
    {@render header(m.loyalty_overview_lead())}

    {#if overview.data && !overview.data.programme.enabled}
      <PageEmpty
        kind="first-run"
        level={2}
        icon="loyalty"
        title={m.loyalty_programme_off_title()}
        description={access.settings
          ? m.mkt_u4_loyalty_programme_off_body()
          : m.mkt_u4_loyalty_programme_off_ask()}
        action={access.settings
          ? { label: m.loyalty_open_settings(), href: `${p.tenant}/settings/loyalty` }
          : null}
      />
    {:else}
      <PeriodStepper
        {label}
        from={period.from}
        to={period.to}
        max={today}
        {presets}
        activePreset={period.preset === 'custom' ? null : period.preset}
        nextDisabled={!stepPeriod(period, 1, today)}
        onPrev={() => {
          const prev = stepPeriod(period, -1, today);
          if (prev) setPeriod(prev);
        }}
        onNext={() => {
          const next = stepPeriod(period, 1, today);
          if (next) setPeriod(next);
        }}
        onPreset={(id) => {
          if (id === 'this_month') return setPeriod(null);
          setPeriod(presetPeriod(id as (typeof PERIOD_PRESETS)[number]['id'], today));
        }}
        onCustom={(from, to) => setPeriod({ from, to })}
      />

      <SectionView
        state={section}
        noun={m.loyalty_noun_overview()}
        featureLabel={m.loyalty_title()}
        featureHref={access.canEnableFeature ? `${p.tenant}/settings/features` : null}
        onRetry={() => overview.refetch()}
        retrying={overview.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-10">
            <KpiGrid label={m.loyalty_title()} loading>
              {#snippet lead()}<Kpi
                  emphasis="lead"
                  label={m.loyalty_points_outstanding()}
                  loading
                />{/snippet}
              <Kpi label={m.loyalty_row_earned()} loading />
              <Kpi label={m.loyalty_row_redeemed()} loading />
              <Kpi label={m.loyalty_expiring_30()} loading />
              <Kpi label={m.loyalty_members()} loading />
            </KpiGrid>
            <Section title={m.loyalty_by_week()} loading><Skeleton class="h-64 w-full" /></Section>
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(o)}
          {@const f = o.figures}
          <div class={cn('flex flex-col gap-10', overview.isFetching && 'opacity-70')}>
            <KpiGrid label={m.loyalty_strip_label({ period: label })}>
              {#snippet lead()}
                <Kpi
                  emphasis="lead"
                  label={m.loyalty_points_outstanding()}
                  value={formatCount(f.pointsOutstanding)}
                  sub={m.mkt_u4_loyalty_worth({ amount: formatMoney(f.liability, cur) })}
                />
              {/snippet}
              <Kpi
                label={m.loyalty_row_earned()}
                value={formatPoints(f.earned)}
                sub={m.mkt_u4_loyalty_in_period({ period: label })}
              >
                {#if anyMovement}
                  <SparkBar
                    values={weeks.map((w) => w.values.earned)}
                    label={m.loyalty_by_week_label({ period: label })}
                  />
                {/if}
              </Kpi>
              <Kpi
                label={m.loyalty_row_redeemed()}
                value={formatPoints(f.redeemed)}
                sub={f.redemptionRatePct == null
                  ? m.mkt_u4_loyalty_rate_none()
                  : m.mkt_u4_loyalty_rate_of({ pct: String(f.redemptionRatePct) })}
              />
              {#if f.expiringIn30Days > 0}
                <Kpi
                  label={m.loyalty_expiring_30()}
                  value={formatPoints(f.expiringIn30Days)}
                  tone="warning"
                  sub={m.mkt_u4_loyalty_expiring_sub()}
                />
              {:else}
                <Kpi
                  label={m.loyalty_expiring_30()}
                  quietLine={m.mkt_u4_loyalty_nothing_expiring()}
                />
              {/if}
              <Kpi
                label={m.loyalty_members()}
                value={formatCount(f.members)}
                sub={tierSegments.length ? null : m.loyalty_no_tiers_short()}
                action={!tierSegments.length && access.editTiers
                  ? { href: `${p.tenant}/loyalty/tiers`, label: m.loyalty_set_up_tiers() }
                  : null}
              >
                {#if tierSegments.length}
                  <MiniBar label={m.loyalty_members_by_tier()} segments={tierSegments} />
                {/if}
              </Kpi>
            </KpiGrid>

            <Section title={m.loyalty_by_week()} description={m.mkt_u4_loyalty_by_week_desc()}>
              {#if anyMovement}
                <ComboChart
                  label={m.loyalty_by_week_label({ period: label })}
                  data={weeks}
                  bars={[
                    { key: 'earned', label: m.loyalty_row_earned(), tone: 1 },
                    { key: 'redeemed', label: m.loyalty_row_redeemed(), tone: 2 },
                  ]}
                  lines={[{ key: 'net', label: m.mkt_u4_loyalty_net(), tone: 3 }]}
                  scale={{ kind: 'count' }}
                />
              {:else}
                <p class="text-sm text-muted-foreground">{m.loyalty_no_movement()}</p>
              {/if}
            </Section>

            {#if access.topMembers && o.topMembers}
              <Section
                title={m.loyalty_top_members()}
                description={m.mkt_u4_loyalty_top_desc()}
              >
                {#if o.topMembers.length}
                  <DataTable
                    model={topModel}
                    label={m.loyalty_top_caption()}
                    rowHref={(r) => `${p.tenant}/customers?customer=${r.customerId}`}
                  />
                {:else}
                  <p class="text-sm text-muted-foreground">
                    {m.loyalty_no_members({ noun: p.noun })}
                  </p>
                {/if}
              </Section>
            {/if}
          </div>
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}

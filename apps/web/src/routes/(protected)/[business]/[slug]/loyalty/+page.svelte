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
    EmptyState,
    FigureStrip,
    PeriodStepper,
    Skeleton,
    cn,
    type Figure,
  } from '@ocopus/ui';
  import { BarChart, BarList, type BarListItem } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { loyaltyPage } from '$lib/loyalty/access';
  import LoyaltyHeader from '$lib/loyalty/LoyaltyHeader.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Loyalty overview (customers-brief §5.4, cu11): what the programme owes
   * (points outstanding and their value today), what moved in the period
   * (earned, redeemed, the redemption rate), what expires soon, earned vs
   * redeemed by week, members by tier and, for managers, the top members by
   * lifetime points (name, tier and points; no contact details). The period
   * is a calendar month by default, in the business timezone. Every figure
   * is the server's.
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
  const f = $derived(overview.data?.figures);
  const lead = $derived<Figure>({
    id: 'outstanding',
    label: 'Points outstanding',
    title: 'Unspent points across all members, and what they are worth at today’s point value.',
    value: f ? formatCount(f.pointsOutstanding) : null,
    hint: f ? `${formatMoney(f.liability, cur)} liability` : null,
  });
  const figures = $derived<Figure[]>([
    { id: 'earned', label: 'Earned', value: f ? formatPoints(f.earned) : null },
    {
      id: 'redeemed',
      label: 'Redeemed',
      title: 'Points spent on bills in the period, less points given back.',
      value: f ? formatPoints(f.redeemed) : null,
    },
    {
      id: 'rate',
      label: 'Redemption rate',
      title: 'Redeemed ÷ earned in the period.',
      value: f ? (f.redemptionRatePct == null ? '—' : `${f.redemptionRatePct} %`) : null,
      hint: 'A healthy rate is 20–30 %',
    },
    {
      id: 'expiring',
      label: 'Expiring in 30 days',
      value: f ? formatPoints(f.expiringIn30Days) : null,
      tone: f && f.expiringIn30Days > 0 ? 'warning' : 'default',
    },
  ]);

  // One bar pair per week of the period; a week with no movement is a zero
  // the server didn't send a row for, not a computed figure.
  const weeks = $derived.by(() => {
    const byWeek = new Map((overview.data?.weekly ?? []).map((w) => [w.weekStart, w]));
    const out = [];
    for (let w = mondayOf(period.from); w <= period.to; w = addDays(w, 7)) {
      const row = byWeek.get(w);
      out.push({
        id: w,
        label: shortDay(w),
        longLabel: `Week of ${shortDay(w)}`,
        values: { earned: row?.earned ?? 0, redeemed: row?.redeemed ?? 0 },
        display: {
          earned: formatPoints(row?.earned ?? 0),
          redeemed: formatPoints(row?.redeemed ?? 0),
        },
      });
    }
    return out;
  });
  const tiers = $derived<BarListItem[]>(
    (overview.data?.byTier ?? []).map((t, i) => ({
      id: t.tierId,
      label: t.name,
      value: t.members,
      display: formatCount(t.members),
      tone: ((i % 8) + 1) as BarListItem['tone'],
    })),
  );
  const compact = (n: number) =>
    new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  const anyMovement = $derived(
    !!overview.data && overview.data.weekly.some((w) => w.earned > 0 || w.redeemed > 0),
  );
  const presets = PERIOD_PRESETS.filter((x) => x.id !== 'today' && x.id !== 'yesterday');
</script>

<svelte:head><title>Loyalty{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if access.planLocked}
  <div class="flex flex-col gap-8">
    <LoyaltyHeader page={p} {access} current="overview" lead="Points, tiers and promotions." />
    <PlanLockedNotice
      feature="loyalty"
      tenant={p.tenant}
      owner={access.canEnableFeature}
      body="Reward repeat customers with points, tiers and promotions."
    />
  </div>
{:else if !access.featureOn}
  <div class="flex flex-col gap-8">
    <LoyaltyHeader page={p} {access} current="overview" lead="Points, tiers and promotions." />
    <StateNotice
      icon="lock"
      title="Loyalty is turned off"
      body={access.canEnableFeature
        ? 'Turn on Loyalty in Settings → Features to reward repeat customers with points.'
        : 'An owner can turn on Loyalty in Settings → Features.'}
      href={access.canEnableFeature ? `${p.tenant}/settings/features` : null}
      action="Open Features"
    />
  </div>
{:else if !access.overview}
  <div class="flex flex-col gap-8">
    <LoyaltyHeader page={p} {access} current="overview" lead="Points, tiers and promotions." />
    <StateNotice
      icon="forbidden"
      title="The overview is for managers and the accountant"
      body={access.tiers
        ? 'You can still see the tiers and the promotions that are running.'
        : 'Ask an owner if you need access.'}
      href={access.tiers ? `${p.tenant}/loyalty/tiers` : null}
      action="See tiers"
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <LoyaltyHeader
      page={p}
      {access}
      current="overview"
      lead="What the programme owes, what moved this period and who comes back most."
    />

    {#if overview.data && !overview.data.programme.enabled}
      <EmptyState
        icon="loyalty"
        align="start"
        level={2}
        title="The loyalty programme is off"
        description="No points are earned or redeemed while it’s off. Balances and history are kept. Turn it on in Settings → Loyalty."
      >
        {#snippet actions()}
          {#if access.settings}<Button href={`${p.tenant}/settings/loyalty`}
              >Open Settings → Loyalty</Button
            >{/if}
        {/snippet}
      </EmptyState>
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
        noun="the loyalty overview"
        featureLabel="Loyalty"
        featureHref={access.canEnableFeature ? `${p.tenant}/settings/features` : null}
        onRetry={() => overview.refetch()}
        retrying={overview.isFetching}
      >
        {#snippet loading()}
          <div class="flex flex-col gap-10">
            <FigureStrip label="Loyalty" loading {lead} {figures} />
            <div class="grid grid-cols-1 gap-10 lg:grid-cols-2">
              <Skeleton class="h-56 w-full" />
              <div class="divide-y border-y">
                {#each [0, 1, 2] as i (i)}
                  <div class="flex flex-col gap-2 py-3">
                    <Skeleton class="h-4 w-32" /><Skeleton class="h-1.5 w-full" />
                  </div>
                {/each}
              </div>
            </div>
          </div>
        {/snippet}
        {#snippet empty()}{/snippet}
        {#snippet data(o)}
          <div class={cn('flex flex-col gap-10', overview.isFetching && 'opacity-70')}>
            <FigureStrip label="Loyalty, {label}" {lead} {figures} />

            <div class="grid grid-cols-1 gap-10 lg:grid-cols-2">
              <section aria-labelledby="weeks-h" class="flex min-w-0 flex-col gap-3">
                <h2 id="weeks-h" class="text-base font-semibold text-foreground">
                  Earned and redeemed, by week
                </h2>
                {#if anyMovement}
                  <BarChart
                    label="Points earned and redeemed by week, {label}"
                    data={weeks}
                    series={[
                      { key: 'earned', label: 'Earned', tone: 1 },
                      { key: 'redeemed', label: 'Redeemed', tone: 2 },
                    ]}
                    formatTick={compact}
                  />
                {:else}
                  <p class="text-sm text-muted-foreground">
                    No points earned or redeemed in this period.
                  </p>
                {/if}
              </section>
              <section aria-labelledby="tiers-h" class="flex min-w-0 flex-col gap-3">
                <div class="flex items-baseline justify-between gap-3">
                  <h2 id="tiers-h" class="text-base font-semibold text-foreground">
                    Members by tier
                  </h2>
                  <span class="text-sm text-muted-foreground tabular-nums"
                    >{formatCount(o.figures.members)} members</span
                  >
                </div>
                {#if tiers.length}
                  <BarList label="Members by tier" items={tiers} total={o.figures.members} />
                {:else}
                  <p class="text-sm text-muted-foreground">
                    No tiers yet.{#if access.editTiers}
                      <Button variant="link" href={`${p.tenant}/loyalty/tiers`} class="h-auto px-1"
                        >Set up tiers</Button
                      >{/if}
                  </p>
                {/if}
              </section>
            </div>

            {#if access.topMembers && o.topMembers}
              <section aria-labelledby="top-h" class="flex flex-col gap-3">
                <h2 id="top-h" class="text-base font-semibold text-foreground">Top members</h2>
                {#if o.topMembers.length}
                  <table class="w-full border-collapse text-[0.875rem]">
                    <caption class="sr-only">Top members by lifetime points</caption>
                    <thead>
                      <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                        <th scope="col" class="w-10 py-2 pr-3 font-medium">#</th>
                        <th scope="col" class="py-2 pr-3 font-medium">Name</th>
                        <th scope="col" class="py-2 pr-3 font-medium">Tier</th>
                        <th scope="col" class="py-2 text-right font-medium">Lifetime points</th>
                      </tr>
                    </thead>
                    <tbody class="divide-y">
                      {#each o.topMembers as m, i (m.customerId)}
                        <tr>
                          <td class="py-1 pr-3 text-muted-foreground tabular-nums">{i + 1}</td>
                          <td class="py-1 pr-3">
                            <Button
                              variant="ghost"
                              href={`${p.tenant}/customers?customer=${m.customerId}`}
                              class="-ml-2 h-auto min-h-11 justify-start px-2 font-medium text-foreground"
                              >{m.customerName}</Button
                            >
                          </td>
                          <td class="py-1 pr-3 text-muted-foreground">{m.tier ?? '—'}</td>
                          <td class="py-1 text-right text-foreground tabular-nums"
                            >{formatPoints(m.lifetimePoints)}</td
                          >
                        </tr>
                      {/each}
                    </tbody>
                  </table>
                {:else}
                  <p class="text-sm text-muted-foreground">
                    No members yet. {p.noun} join when they earn their first points.
                  </p>
                {/if}
              </section>
            {/if}
          </div>
        {/snippet}
      </SectionView>
    {/if}
  </div>
{/if}

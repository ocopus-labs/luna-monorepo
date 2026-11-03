<script lang="ts">
  import {
    adminConsoleKeys,
    adminRevenueKeys,
    fetchAdminOverview,
    fetchPlatformMix,
    formatDateTime,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    ActionList,
    Button,
    DataTable,
    IconButton,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Section,
    createDataTable,
    textColumn,
    type ActionItem,
  } from '@ocopus/ui';
  import { ChoroplethMap, DonutChart, FunnelChart } from '@ocopus/ui/charts';
  import {
    listFreshness,
    livePoll,
    pageVisibility,
    updatedWords,
  } from '$lib/admin/list/freshness.svelte';
  import { businessTypeLabel, dateOrDash } from '$lib/admin/format';
  import { planMixParts, stateMix, funnelSteps } from '$lib/admin/platform-mix';
  import { count } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa01 Overview (platform-admin §15.1; UI-4g Overview): how the platform
   * is doing and what needs an admin. The lead is MRR once a business pays,
   * else the business base; then what needs attention, who is on the
   * platform (by plan, the 90-day funnel, by state) and the newest
   * businesses and sign-ups. Live-ish: refetched on focus, on return and
   * every 30 s while the tab is visible.
   */
  const env = publicEnv();
  const client = browserStaffClient();
  const visibility = pageVisibility();

  const overview = createQuery(() => ({
    queryKey: adminConsoleKeys.overview(),
    queryFn: () => fetchAdminOverview(client),
    ...listFreshness,
    ...livePoll(visibility.visible),
  }));
  const mix = createQuery(() => ({
    queryKey: adminRevenueKeys.platformMix(),
    queryFn: () => fetchPlatformMix(client),
    ...listFreshness,
  }));
  const section = sectionState(
    () => overview,
    () => ({ isEmpty: () => false }),
  );
  const updated = updatedWords(() => overview.dataUpdatedAt);
  const loading = $derived(section.current.status === 'loading');
  const failed = $derived(overview.isError && !overview.data);

  const f = $derived(overview.data?.figures);
  const totalBusinesses = $derived(
    mix.data ? mix.data.byPlan.reduce((n, p) => n + p.businesses, 0) : null,
  );
  const paying = $derived(f ? f.payingBusinesses : 0);
  const atRisk = $derived(f ? f.pastDue + f.onHold : 0);

  const ATTENTION_ICON = {
    on_hold: 'pending',
    past_due_ending: 'warning',
    webhook: 'link',
  } as const;
  const attentionHref = (kind: string, targetId: string, businessId: string | null) =>
    kind === 'webhook'
      ? `/admin/webhooks?open=${targetId}`
      : businessId
        ? `/admin/businesses/${businessId}?tab=billing`
        : `/admin/subscriptions?open=${targetId}`;
  const attention = $derived<ActionItem[]>(
    (overview.data?.attention ?? []).map((a) => ({
      id: a.id,
      icon: ATTENTION_ICON[a.kind as keyof typeof ATTENTION_ICON] ?? 'info',
      title: a.label,
      detail: [a.businessName ?? 'No business', a.at ? formatDateTime(a.at) : null]
        .filter(Boolean)
        .join(' · '),
      tone: 'attention',
      href: attentionHref(a.kind, a.targetId, a.businessId),
    })),
  );

  const plans = $derived(mix.data ? planMixParts(mix.data.byPlan) : []);
  const states = $derived(mix.data ? stateMix(mix.data.byState) : null);
  const funnel = $derived(mix.data ? funnelSteps(mix.data.funnel) : []);
  const mixError = $derived(
    mix.isError && !mix.data
      ? { message: "Couldn't load the business base.", onRetry: () => void mix.refetch() }
      : null,
  );

  type Biz = NonNullable<typeof overview.data>['recentBusinesses'][number];
  type Usr = NonNullable<typeof overview.data>['recentUsers'][number];
  const bizModel = createDataTable<Biz>({
    get data() {
      return overview.data?.recentBusinesses ?? [];
    },
    getRowId: (b) => b.id,
    columns: [
      textColumn<Biz>({
        id: 'name',
        header: 'Business',
        value: (b) => b.name,
        sub: (b) => businessTypeLabel(b.type),
        primary: true,
        def: { enableSorting: false },
      }),
      textColumn<Biz>({
        id: 'created',
        header: 'Created',
        value: (b) => dateOrDash(b.createdAt),
        def: { enableSorting: false, size: 120 },
      }),
    ],
  });
  const userModel = createDataTable<Usr>({
    get data() {
      return overview.data?.recentUsers ?? [];
    },
    getRowId: (u) => u.id,
    columns: [
      textColumn<Usr>({
        id: 'name',
        header: 'Person',
        value: (u) => u.name || u.email,
        primary: true,
        def: { enableSorting: false },
      }),
      textColumn<Usr>({
        id: 'joined',
        header: 'Joined',
        value: (u) => dateOrDash(u.createdAt),
        def: { enableSorting: false, size: 120 },
      }),
    ],
  });
  const recentStatus = $derived(loading ? 'loading' : failed ? 'error' : 'data');
</script>

<svelte:head><title>Overview · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader title="Overview" description="How the platform is doing, and what needs you.">
    {#snippet meta()}{updated.words}{/snippet}
    {#snippet actions()}
      <IconButton
        icon="refresh"
        label={overview.isFetching ? 'Refreshing' : 'Refresh'}
        variant="outline"
        disabled={overview.isFetching}
        onclick={() => {
          void overview.refetch();
          void mix.refetch();
        }}
      />
    {/snippet}
  </PageHeader>

  <div class="grid gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
    <KpiGrid
      label="Platform figures"
      {loading}
      error={failed
        ? {
            message: "Couldn't load the platform figures.",
            onRetry: () => void overview.refetch(),
            retrying: overview.isFetching,
          }
        : null}
    >
      {#snippet lead()}
        {#if f && f.mrrPaise > 0}
          <Kpi
            emphasis="lead"
            label="Monthly recurring revenue"
            amount={f.mrrPaise / 100}
            currency="INR"
            sub="Before GST · {count(paying)} paying {paying === 1 ? 'business' : 'businesses'}"
            action={{ href: '/admin/revenue', label: 'Revenue' }}
          />
        {:else}
          <Kpi
            emphasis="lead"
            label="Businesses"
            value={totalBusinesses === null
              ? mix.isError
                ? null
                : undefined
              : count(totalBusinesses)}
            loading={loading || mix.isPending}
            onRetry={mix.isError ? () => void mix.refetch() : null}
            sub={f ? 'No business pays yet, so there is no recurring revenue.' : null}
            action={{ href: '/admin/businesses', label: 'All businesses' }}
          />
        {/if}
      {/snippet}
      {#if f}
        <Kpi
          label="Trials"
          value={count(f.activeTrials)}
          sub="Running now"
          action={f.activeTrials > 0
            ? { href: '/admin/subscriptions?status=trialing', label: 'Trials' }
            : null}
        />
        {#if f.mrrPaise > 0}
          <Kpi
            label="Paying businesses"
            value={count(paying)}
            sub={atRisk > 0 ? `${count(atRisk)} at risk` : 'None at risk'}
            action={{ href: '/admin/subscriptions?source=dodo', label: 'Subscriptions' }}
          />
        {/if}
        <Kpi
          label="At risk"
          value={count(atRisk)}
          quietLine={atRisk === 0 ? 'No plan is past due or on hold' : null}
          tone={atRisk > 0 ? 'warning' : 'default'}
          sub={atRisk > 0 ? `${count(f.pastDue)} past due · ${count(f.onHold)} on hold` : null}
          action={atRisk > 0
            ? { href: '/admin/subscriptions?status=past_due', label: 'Review' }
            : null}
        />
        <Kpi
          label="Webhook issues"
          value={count(f.webhooksNeedingAttention)}
          quietLine={f.webhooksNeedingAttention === 0 ? 'Every webhook went through' : null}
          tone={f.webhooksNeedingAttention > 0 ? 'destructive' : 'default'}
          action={f.webhooksNeedingAttention > 0
            ? { href: '/admin/webhooks?status=needs_attention', label: 'Review' }
            : null}
        />
      {/if}
    </KpiGrid>

    <Section
      title="Needs you"
      error={failed
        ? {
            message: "Couldn't load what needs you.",
            onRetry: () => void overview.refetch(),
            retrying: overview.isFetching,
          }
        : null}
    >
      <ActionList
        label="Needs you"
        items={attention}
        {loading}
        empty="Nothing needs you: no plan on hold, no payment grace ending in 48 hours, no failed webhook."
      />
    </Section>
  </div>

  <Section
    title="Who is on the platform"
    description="Businesses that aren't deleted, by plan, and how the last 90 days' new businesses got on."
    error={mixError}
  >
    <div class="grid gap-10 lg:grid-cols-2">
      <DonutChart
        label="Businesses by plan"
        data={plans}
        scale={{ kind: 'count' }}
        centerLabel="Businesses"
        itemLabel="Plan"
        valueLabel="Businesses"
        loading={mix.isPending}
      />
      <FunnelChart
        label="New businesses, last 90 days"
        steps={funnel}
        valueLabel="Businesses"
        loading={mix.isPending}
        emptyText="No business was created in the last 90 days."
      />
    </div>
    {#snippet footnote()}
      Paying means billed through the payment provider now; trials and complimentary plans don’t
      count.
    {/snippet}
  </Section>

  <Section
    title="Where they are"
    description="Businesses by the state on their address."
    error={mixError}
  >
    <ChoroplethMap
      label="Businesses by state"
      data={states?.data ?? []}
      valueLabel="Businesses"
      scale={{ kind: 'count' }}
      placeLabel="State"
      loading={mix.isPending}
    />
    {#snippet footnote()}
      {#if states && states.unknown > 0}
        {count(states.unknown)}
        {states.unknown === 1 ? 'business has' : 'businesses have'} no state on their address, or one
        we can’t place.
      {/if}
    {/snippet}
  </Section>

  <div class="grid gap-10 xl:grid-cols-2">
    <Section title="Newest businesses">
      {#snippet actions()}
        <Button variant="link" class="px-0" href="/admin/businesses">All businesses</Button>
      {/snippet}
      <DataTable
        model={bizModel}
        label="Newest businesses"
        status={recentStatus}
        onRetry={() => void overview.refetch()}
        rowHref={(b) => `/admin/businesses/${b.id}`}
        skeletonRows={5}
      >
        {#snippet empty()}<PageEmpty
            kind="first-run"
            level={3}
            title="No businesses yet."
          />{/snippet}
      </DataTable>
    </Section>
    <Section title="Newest sign-ups">
      {#snippet actions()}
        <Button variant="link" class="px-0" href="/admin/users">All users</Button>
      {/snippet}
      <DataTable
        model={userModel}
        label="Newest sign-ups"
        status={recentStatus}
        onRetry={() => void overview.refetch()}
        rowHref={(u) => `/admin/users/${u.id}`}
        skeletonRows={5}
      >
        {#snippet empty()}<PageEmpty
            kind="first-run"
            level={3}
            title="No sign-ups yet."
          />{/snippet}
      </DataTable>
    </Section>
  </div>
</div>

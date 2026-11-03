<script lang="ts">
  import {
    adminRevenueKeys,
    fetchChurn,
    fetchCollected,
    fetchMetricsOverview,
    fetchMrrSeries,
    formatDate,
    formatMoneyCompact,
    percentText,
    type MetricsChurn,
    type MrrMonth,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    DataTable,
    FactList,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    createDataTable,
    moneyColumn,
    textColumn,
    type Fact,
  } from '@ocopus/ui';
  import { TrendChart, WaterfallChart, type TrendDatum } from '@ocopus/ui/charts';
  import BillingDrifts from '$lib/admin/BillingDrifts.svelte';
  import { istDay, istMonth, monthLabel, monthShortLabel, shiftMonth } from '$lib/admin/months';
  import { movementSteps, preRevenue } from '$lib/admin/revenue-view';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { setUrlParams } from '$lib/admin/url';
  import { page } from '$app/state';
  import { count, paise } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa10 Revenue (platform-admin §7, §15.1; UI-4g Report): MRR now with the
   * twelve-month trend, one month's movement as a waterfall (from the 1st
   * through new, expansion, reactivation, contraction and churn to the
   * month's end), that month's churn and retention, cash collected, and the
   * billing reconcile's findings. Everything is the platform's INR bucket,
   * in paise from the ledger, before GST; no figure is computed here.
   * Before any business pays, the page says so instead of a wall of ₹0.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const thisMonth = istMonth();
  const from = shiftMonth(thisMonth, -11);
  // The month is in the URL (`?month=2026-10`), so a view can be shared.
  const monthKeys = Array.from({ length: 12 }, (_, i) => shiftMonth(thisMonth, -i));
  const month = $derived.by(() => {
    const m = page.url.searchParams.get('month');
    return m && monthKeys.includes(m) ? m : thisMonth;
  });
  const chooseMonth = (m: string) =>
    setUrlParams(page.url, { month: m === thisMonth ? null : m }, true);

  const overview = createQuery(() => ({
    queryKey: adminRevenueKeys.metricsOverview(),
    queryFn: () => fetchMetricsOverview(client),
    staleTime: 0,
  }));
  const series = createQuery(() => ({
    queryKey: adminRevenueKeys.mrr(from, thisMonth),
    queryFn: () => fetchMrrSeries(client, from, thisMonth),
    staleTime: 0,
  }));
  const churn = createQuery(() => ({
    queryKey: adminRevenueKeys.churn(month),
    queryFn: () => fetchChurn(client, month),
    staleTime: 0,
  }));
  const collectedFrom = $derived(`${month}-01`);
  const collectedTo = $derived.by(() => {
    if (month === thisMonth) return istDay();
    const [y = 1970, m = 1] = month.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  });
  const collected = createQuery(() => ({
    queryKey: adminRevenueKeys.collected(collectedFrom, collectedTo),
    queryFn: () => fetchCollected(client, collectedFrom, collectedTo),
    staleTime: 0,
  }));

  const seriesSection = sectionState(
    () => series,
    () => ({ isEmpty: () => false }),
  );
  const churnSection = sectionState(
    () => churn,
    () => ({ isEmpty: (d) => d.churned.length === 0 }),
  );

  const monthOptions = Array.from({ length: 12 }, (_, i) => {
    const key = shiftMonth(thisMonth, -i);
    return { value: key, label: i === 0 ? `${monthLabel(key)} (so far)` : monthLabel(key) };
  });
  const word = $derived(month === thisMonth ? 'so far this month' : `in ${monthLabel(month)}`);

  const o = $derived(overview.data);
  const months = $derived<MrrMonth[]>(series.data?.months ?? []);
  const empty = $derived(!!o && !!series.data && preRevenue(months, o.payingBusinesses));
  const inr = $derived(collected.data?.buckets.find((b) => b.currency === 'INR'));

  const trend = $derived<TrendDatum[]>(
    months.map((m) => ({
      id: m.month,
      label: monthShortLabel(m.month),
      longLabel: monthLabel(m.month),
      value: m.mrrEndPaise / 100,
      display: { value: paise(m.mrrEndPaise) },
    })),
  );
  const selected = $derived(months.find((m) => m.month === month) ?? null);
  const steps = $derived(selected ? movementSteps(selected, monthLabel(month)) : []);
  const tick = (n: number) => formatMoneyCompact(n, 'INR');
  const movementFrom = $derived(o?.ledgerStartsAt ?? series.data?.ledgerStartsAt ?? null);

  const retention = $derived.by((): Fact[] => {
    const c = churn.data;
    if (!c) return [];
    return [
      {
        id: 'nrr',
        label: 'Net MRR retention',
        value: percentText(c.netMrrRetention),
        sub: `${count(c.payingAtStart)} paying on the 1st`,
      },
      {
        id: 'logo',
        label: 'Businesses lost',
        value: percentText(c.logoChurnRate),
        sub: `${count(c.churned.length)} of ${count(c.payingAtStart)}`,
        tone: c.churned.length > 0 ? 'warning' : 'default',
      },
      {
        id: 'gross',
        label: 'MRR lost',
        value: percentText(c.grossMrrChurnRate),
        sub: `${paise(c.startCohortLossPaise)} from churn and downgrades`,
      },
      {
        id: 'arpb',
        label: 'Average per business',
        value: c.arpbPaise === null ? '—' : paise(c.arpbPaise),
        sub: month === thisMonth ? 'Now' : 'At the month’s end',
      },
    ];
  });

  type Churned = MetricsChurn['churned'][number];
  const churnModel = createDataTable<Churned>({
    get data() {
      return churn.data?.churned ?? [];
    },
    getRowId: (r) => r.businessId ?? `${r.businessName}-${r.churnedAt}`,
    columns: [
      textColumn<Churned>({
        id: 'business',
        header: 'Business',
        value: (r) => (r.businessId ? (r.businessName ?? 'Unnamed business') : 'Deleted business'),
        sub: (r) => r.planName,
        primary: true,
        def: { enableSorting: false },
      }),
      moneyColumn<Churned>({
        id: 'mrr',
        header: 'MRR on the 1st',
        amount: (r) => r.mrrStartPaise / 100,
        currency: () => 'INR',
        def: { enableSorting: false, size: 150 },
      }),
      textColumn<Churned>({
        id: 'stopped',
        header: 'Stopped',
        value: (r) => (r.churnedAt ? formatDate(r.churnedAt) : null),
        def: { enableSorting: false, size: 130 },
      }),
    ],
  });
</script>

<svelte:head><title>Revenue · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Revenue"
    description="Platform subscriptions in INR, before GST, from the billing ledger."
  >
    {#snippet meta()}
      {#if movementFrom}Movement counted from {formatDate(movementFrom)}{/if}
    {/snippet}
    {#snippet actions()}
      {#if !empty}
        <Select
          class="w-64"
          aria-label="Month"
          options={monthOptions}
          value={month}
          onValueChange={chooseMonth}
        />
      {/if}
    {/snippet}
  </PageHeader>

  {#if empty}
    <PageEmpty
      kind="first-run"
      icon="reports"
      title="No business pays yet"
      description="MRR, its movement and churn appear here once the first business pays through the payment provider. Trials and complimentary plans don’t count."
      action={o && o.activeTrials > 0
        ? {
            label: `See ${count(o.activeTrials)} trials`,
            href: '/admin/subscriptions?status=trialing',
          }
        : null}
    />
  {:else}
    <KpiGrid
      label="Revenue figures"
      loading={overview.isPending}
      error={overview.isError && !o
        ? {
            message: "Couldn't load the revenue figures.",
            onRetry: () => void overview.refetch(),
            retrying: overview.isFetching,
          }
        : null}
    >
      {#snippet lead()}
        <Kpi
          emphasis="lead"
          label="Monthly recurring revenue"
          amount={o ? o.mrrPaise / 100 : null}
          currency="INR"
          sub={o
            ? o.pastDue > 0 && o.pastDueMrrPaise > 0
              ? `${paise(o.pastDueMrrPaise)} of it on ${count(o.pastDue)} past-due ${o.pastDue === 1 ? 'plan' : 'plans'}`
              : 'Now, before GST'
            : null}
          subTone={o && o.pastDue > 0 ? 'warning' : 'default'}
        />
      {/snippet}
      {#if o}
        <Kpi
          label="Paying businesses"
          value={count(o.payingBusinesses)}
          sub={o.activeTrials > 0 ? `${count(o.activeTrials)} more on trial` : null}
          action={{ href: '/admin/subscriptions?source=dodo', label: 'Subscriptions' }}
        />
        <Kpi
          label="Average per business"
          value={o.arpbPaise === null ? '—' : paise(o.arpbPaise)}
          sub="MRR ÷ paying businesses"
        />
        <Kpi
          label="Collected {word}"
          value={collected.isError
            ? null
            : collected.data
              ? paise(inr?.netExGstPaise ?? 0)
              : undefined}
          loading={collected.isPending}
          onRetry={collected.isError ? () => void collected.refetch() : null}
          quietLine={collected.data && !(inr?.netPaise ?? 0) ? `Nothing collected ${word}` : null}
          sub={collected.data ? `${paise(inr?.netPaise ?? 0)} with GST, after refunds` : null}
        />
      {/if}
    </KpiGrid>

    <Section
      title="MRR, last 12 months"
      description="At each month’s end; this month as of now."
      loading={seriesSection.current.status === 'loading'}
      error={seriesSection.current.status === 'error'
        ? {
            message: "Couldn't load MRR.",
            onRetry: () => void series.refetch(),
            retrying: series.isFetching,
          }
        : null}
    >
      <TrendChart
        label="MRR at the end of each month, last 12 months"
        categoryLabel="Month"
        valueLabel="MRR"
        data={trend}
        pendingTail
        formatTick={tick}
        class="h-64"
      />
    </Section>

    <Section
      title="How MRR moved {word}"
      description="From the 1st to {month === thisMonth
        ? 'now'
        : 'the month’s end'}: what new and returning businesses added, and what downgrades and cancellations took away."
      loading={seriesSection.current.status === 'loading'}
      error={seriesSection.current.status === 'error'
        ? {
            message: "Couldn't load the movement.",
            onRetry: () => void series.refetch(),
            retrying: series.isFetching,
          }
        : null}
    >
      {#if selected && steps.length > 2}
        <WaterfallChart
          label="MRR movement, {monthLabel(month)}"
          scale={{ kind: 'money', currency: 'INR' }}
          {steps}
          class="h-64"
        />
      {/if}
      {#snippet footnote()}
        {#if selected && steps.length === 2}
          Nothing changed {word}: MRR stayed at {paise(selected.mrrEndPaise)}, with no new,
          returning, upgraded, downgraded or cancelled business.
        {:else if selected?.partial}
          The month is still running: its steps are hatched.
        {/if}
      {/snippet}
    </Section>

    <Section
      title="Churn and retention {word}"
      loading={churn.isPending}
      error={churnSection.current.status === 'error'
        ? {
            message: "Couldn't load churn.",
            onRetry: () => void churn.refetch(),
            retrying: churn.isFetching,
          }
        : null}
    >
      <div class="flex flex-col gap-8">
        <FactList label="Churn and retention, {monthLabel(month)}" facts={retention} />
        <DataTable
          model={churnModel}
          label="Businesses that stopped paying, {monthLabel(month)}"
          status={tableStatus(churnSection.current.status)}
          rowHref={(r) =>
            r.businessId
              ? `/admin/businesses/${r.businessId}?tab=billing`
              : '/admin/businesses?status=deleted'}
          skeletonRows={3}
        >
          {#snippet empty()}
            <p class="border-y py-4 text-sm text-muted-foreground">
              {churn.data && churn.data.payingAtStart === 0
                ? 'Nobody was paying on the 1st, so there’s no churn to measure.'
                : 'Every business paying on the 1st is still paying.'}
            </p>
          {/snippet}
        </DataTable>
      </div>
      {#snippet footnote()}
        Net MRR retention: what the businesses paying on the 1st pay at the end, against what they
        paid on the 1st; above 100% means upgrades outweighed cancellations.
      {/snippet}
    </Section>
  {/if}

  <BillingDrifts />
</div>

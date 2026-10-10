<script lang="ts">
  import {
    adminRevenueKeys,
    fetchChurn,
    fetchCollected,
    fetchMetricsOverview,
    fetchMrrSeries,
    formatDate,
    formatMoneyCompact,
    movementSides,
    percentText,
    type MrrMonth,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import { ErrorState, Field, FigureStrip, Select, Skeleton, Table, type Figure } from '@ocopus/ui';
  import {
    ComparisonBars,
    TrendChart,
    type ComparisonDatum,
    type TrendDatum,
  } from '@ocopus/ui/charts';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import BillingDrifts from '$lib/admin/BillingDrifts.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { istDay, istMonth, monthLabel, monthShortLabel, shiftMonth } from '$lib/admin/months';
  import { count, paise } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * pa10 Revenue (platform-admin §7, §15.1, phase C): MRR over twelve IST
   * months with its movement (new, expansion and reactivation up;
   * contraction and churn down), the month's churn and retention, cash
   * collected, and the Dodo reconcile's findings. Everything is the
   * platform's INR bucket, in paise from the ledger, before GST; no figure
   * is computed here.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const thisMonth = istMonth();
  const from = shiftMonth(thisMonth, -11);
  let month = $state(thisMonth);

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

  const v = <T,>(q: { isError: boolean; data?: T }, f: (d: T) => string) =>
    q.isError ? null : q.data !== undefined ? f(q.data) : null;

  const word = $derived(month === thisMonth ? 'so far this month' : monthLabel(month));

  const figures = $derived.by((): { lead: Figure; rest: Figure[] } => {
    const o = overview.data;
    const inr = collected.data?.buckets.find((b) => b.currency === 'INR');
    return {
      lead: {
        id: 'mrr',
        label: 'MRR',
        value: v(overview, (d) => paise(d.mrrPaise)),
        hint: o
          ? o.pastDue > 0 && o.pastDueMrrPaise > 0
            ? `Includes ${paise(o.pastDueMrrPaise)} at risk on ${count(o.pastDue)} past-due ${o.pastDue === 1 ? 'plan' : 'plans'}`
            : 'INR, before GST'
          : null,
        title:
          'Monthly recurring amount of every paying business (Dodo, active or past due), yearly plans divided by 12. Trials, comps, on hold and Free count as zero.',
      },
      rest: [
        {
          id: 'paying',
          label: 'Paying businesses',
          value: v(overview, (d) => count(d.payingBusinesses)),
          link: { href: '/admin/subscriptions?source=dodo', label: 'View' },
        },
        {
          id: 'arpb',
          label: 'Average per business',
          value: v(overview, (d) => (d.arpbPaise === null ? '—' : paise(d.arpbPaise))),
          hint: 'MRR ÷ paying',
        },
        {
          id: 'collected',
          label: 'Collected',
          value: collected.isError ? null : collected.data ? paise(inr?.netExGstPaise ?? 0) : null,
          hint: collected.data ? `${paise(inr?.netPaise ?? 0)} incl. GST, ${word}` : null,
          title:
            'Cash: succeeded payments in the month minus refunds made in it, before GST. It is not MRR.',
        },
      ],
    };
  });

  const retention = $derived.by((): { lead: Figure; rest: Figure[] } => {
    const c = churn.data;
    return {
      lead: {
        id: 'nrr',
        label: 'Net MRR retention',
        value: v(churn, (d) => percentText(d.netMrrRetention)),
        hint: c ? `${count(c.payingAtStart)} paying on the 1st` : null,
        title:
          'What the businesses paying on the 1st pay at the month’s end, ÷ what they paid on the 1st. Above 100% means expansion outweighed churn.',
      },
      rest: [
        {
          id: 'logo',
          label: 'Logo churn',
          value: v(churn, (d) => percentText(d.logoChurnRate)),
          hint: c ? `${count(c.churned.length)} of ${count(c.payingAtStart)} businesses` : null,
          title:
            'Businesses paying on the 1st and not at the month’s end, ÷ businesses paying on the 1st. Leaving and coming back inside the month isn’t churn.',
        },
        {
          id: 'gross',
          label: 'Gross MRR churn',
          value: v(churn, (d) => percentText(d.grossMrrChurnRate)),
          hint: c ? `${paise(c.startCohortLossPaise)} lost` : null,
          title: 'Churn + contraction of the businesses paying on the 1st, ÷ their MRR on the 1st.',
        },
        {
          id: 'arpb-end',
          label: 'Average per business',
          value: v(churn, (d) => (d.arpbPaise === null ? '—' : paise(d.arpbPaise))),
          hint: month === thisMonth ? 'Now' : 'At the month’s end',
        },
      ],
    };
  });

  const months = $derived<MrrMonth[]>(series.data?.months ?? []);
  const trend = $derived<TrendDatum[]>(
    months.map((m) => ({
      id: m.month,
      label: monthShortLabel(m.month),
      longLabel: monthLabel(m.month),
      value: m.mrrEndPaise / 100,
      display: { value: paise(m.mrrEndPaise) },
    })),
  );
  const movementBars = $derived<ComparisonDatum[]>(
    months.map((m) => {
      const s = movementSides(m.movement);
      return {
        id: m.month,
        label: monthShortLabel(m.month),
        longLabel: monthLabel(m.month),
        value: s.gained / 100,
        ghost: s.lost / 100,
        pending: m.partial,
        display: { value: paise(s.gained), ghost: paise(s.lost) },
      };
    }),
  );
  const selected = $derived(months.find((m) => m.month === month) ?? null);
  const tick = (n: number) => formatMoneyCompact(n, 'INR');
  const movementFrom = $derived(
    overview.data?.ledgerStartsAt ?? series.data?.ledgerStartsAt ?? null,
  );
</script>

<svelte:head><title>Revenue · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-10">
  <PageHeader
    title="Revenue"
    lead={movementFrom
      ? `Platform subscriptions in INR, before GST, from the billing ledger. Movement from ${formatDate(movementFrom)}.`
      : 'Platform subscriptions in INR, before GST, from the billing ledger.'}
    class="pb-0 sm:pb-0"
  >
    {#snippet actions()}
      <Field.Root class="w-56">
        <Field.Label>Month</Field.Label>
        <Select options={monthOptions} bind:value={month} />
      </Field.Root>
    {/snippet}
  </PageHeader>

  <FigureStrip
    label="Revenue figures"
    caption="Now"
    lead={figures.lead}
    figures={figures.rest}
    loading={overview.isPending}
    onRetry={overview.isError ? () => overview.refetch() : null}
  />

  <section aria-labelledby="mrr-trend" class="flex flex-col gap-4">
    <div class="flex items-baseline justify-between gap-3">
      <h2 id="mrr-trend" class="text-base font-semibold text-foreground">MRR, last 12 months</h2>
      <span class="text-xs text-muted-foreground">At each month’s end; this month as of now</span>
    </div>
    {#if seriesSection.current.status === 'loading'}
      <Skeleton class="h-64 w-full rounded-lg" />
    {:else if seriesSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load MRR"
        message={seriesSection.current.error.message}
        onRetry={() => series.refetch()}
        retrying={series.isFetching}
        class="items-start text-left"
      />
    {:else}
      <TrendChart
        label="MRR at the end of each month, last 12 months"
        categoryLabel="Month"
        valueLabel="MRR"
        data={trend}
        pendingTail
        formatTick={tick}
        class="h-64"
      />
    {/if}
  </section>

  <section aria-labelledby="movement" class="flex flex-col gap-4">
    <div class="flex flex-wrap items-baseline justify-between gap-3">
      <h2 id="movement" class="text-base font-semibold text-foreground">Movement</h2>
      <span class="text-xs text-muted-foreground"
        >Added: new, expansion, reactivation · Lost (hatched): contraction, churn</span
      >
    </div>
    {#if seriesSection.current.status === 'loading'}
      <Skeleton class="h-56 w-full rounded-lg" />
    {:else if seriesSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load movement"
        message={seriesSection.current.error.message}
        onRetry={() => series.refetch()}
        retrying={series.isFetching}
        class="items-start text-left"
      />
    {:else if series.data}
      <ComparisonBars
        label="MRR added and lost each month, last 12 months"
        categoryLabel="Month"
        valueLabel="Added"
        ghostLabel="Lost"
        tone={2}
        data={movementBars}
        formatTick={tick}
        class="h-56"
      />
      {#if selected}
        {@const m = selected.movement}
        <dl
          class="grid grid-cols-2 gap-x-8 gap-y-3 border-y py-4 text-sm sm:grid-cols-3 xl:grid-cols-6"
          aria-label="Movement in {monthLabel(month)}"
        >
          {#each [{ k: 'New', v: m.newPaise, sign: '+' }, { k: 'Expansion', v: m.expansionPaise, sign: '+' }, { k: 'Reactivation', v: m.reactivationPaise, sign: '+' }, { k: 'Contraction', v: m.contractionPaise, sign: '−' }, { k: 'Churn', v: m.churnPaise, sign: '−' }] as row (row.k)}
            <div class="flex flex-col gap-0.5">
              <dt class="text-xs text-muted-foreground">{row.k}</dt>
              <dd class="font-medium whitespace-nowrap text-foreground tabular-nums">
                {row.v === 0 ? paise(0) : `${row.sign}${paise(row.v)}`}
              </dd>
            </div>
          {/each}
          <div class="flex flex-col gap-0.5">
            <dt class="text-xs text-muted-foreground">Net new, {monthShortLabel(month)}</dt>
            <dd
              class="font-semibold whitespace-nowrap tabular-nums {m.netNewPaise < 0
                ? 'text-destructive'
                : 'text-foreground'}"
            >
              {m.netNewPaise > 0 ? '+' : m.netNewPaise < 0 ? '−' : ''}{paise(
                Math.abs(m.netNewPaise),
              )}
            </dd>
          </div>
        </dl>
        {#if m.transfersPaise !== 0}
          <p class="text-xs text-muted-foreground">
            Includes {paise(Math.abs(m.transfersPaise))} moved between an owner’s businesses.
          </p>
        {/if}
      {/if}
    {/if}
  </section>

  <section aria-labelledby="retention" class="flex flex-col gap-5">
    <h2 id="retention" class="text-base font-semibold text-foreground">
      Churn and retention, {word}
    </h2>
    <FigureStrip
      label="Churn and retention, {monthLabel(month)}"
      lead={retention.lead}
      figures={retention.rest}
      loading={churn.isPending}
      onRetry={churn.isError ? () => churn.refetch() : null}
    />
  </section>

  <section aria-labelledby="churned" class="flex flex-col gap-3">
    <div class="flex flex-col gap-1">
      <h2 id="churned" class="text-base font-semibold text-foreground">
        Churned in {monthLabel(month)}
      </h2>
      <p class="text-sm text-muted-foreground">
        Paying on the 1st, not paying {month === thisMonth ? 'now' : 'at the month’s end'}.
      </p>
    </div>
    {#if churnSection.current.status === 'loading'}
      <TableSkeleton
        label="Loading churned businesses"
        headers={['Business', 'Plan', 'MRR on the 1st', 'Stopped']}
        rows={3}
      />
    {:else if churnSection.current.status === 'error'}
      <ErrorState
        level={3}
        title="Couldn’t load churn"
        message={churnSection.current.error.message}
        onRetry={() => churn.refetch()}
        retrying={churn.isFetching}
        class="items-start text-left"
      />
    {:else if churnSection.current.status === 'empty'}
      <p class="border-y py-4 text-sm text-muted-foreground">
        {churn.data && churn.data.payingAtStart === 0
          ? 'Nobody was paying on the 1st, so there’s no churn to measure.'
          : 'Every business paying on the 1st is still paying.'}
      </p>
    {:else if churn.data}
      <Table.Root label="Businesses that stopped paying in {monthLabel(month)}" rowNavigation>
        <Table.Header>
          <tr class="border-b">
            <Table.Head>Business</Table.Head>
            <Table.Head>Plan</Table.Head>
            <Table.Head numeric>MRR on the 1st</Table.Head>
            <Table.Head>Stopped</Table.Head>
          </tr>
        </Table.Header>
        <Table.Body>
          {#each churn.data.churned as row, i (row.businessId ?? i)}
            <Table.Row>
              <Table.Cell class="h-12">
                {#if row.businessId}
                  <a
                    href="/admin/businesses/{row.businessId}?tab=billing"
                    data-row-primary
                    class="text-sm font-medium text-foreground hover:underline"
                    >{row.businessName ?? 'Unnamed business'}</a
                  >
                {:else}
                  <span class="text-sm text-muted-foreground">Deleted business</span>
                {/if}
              </Table.Cell>
              <Table.Cell class="text-sm">{row.planName ?? '—'}</Table.Cell>
              <Table.Cell numeric class="text-sm tabular-nums"
                >{paise(row.mrrStartPaise)}</Table.Cell
              >
              <Table.Cell class="text-sm text-muted-foreground tabular-nums"
                >{row.churnedAt ? formatDate(row.churnedAt) : '—'}</Table.Cell
              >
            </Table.Row>
          {/each}
        </Table.Body>
      </Table.Root>
    {/if}
  </section>

  <BillingDrifts />
</div>

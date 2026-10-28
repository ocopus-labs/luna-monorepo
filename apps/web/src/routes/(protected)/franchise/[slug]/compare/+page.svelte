<script lang="ts">
  import {
    HQ_PERIODS,
    fetchHqCompare,
    hqKeys,
    hqPeriodFrom,
    isBrandOwner,
    toSectionState,
    type HqPeriod,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    TableSkeleton,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import HqCompareView from '$lib/hq/HqCompareView.svelte';
  import { periodLabel } from '$lib/hq/format';
  import { PLANS_HREF, hqMeta, notIncludedText } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Compare (franchise-plan §2.3 "Compare", RX-38; UI-4a Report): per
   * currency, every outlet's net sales, bills, average bill and refunds,
   * with the change against the previous period (today: the same weekday
   * last week). Each outlet's range is read on its own clock. The period is
   * in the URL and sits on the header's line.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const env = publicEnv();

  const period = $derived(hqPeriodFrom(page.url.searchParams.get('period')));
  const options = $derived(HQ_PERIODS.map((p) => ({ value: p, label: periodLabel(p) })));

  const compare = createQuery(() => ({
    queryKey: hqKeys.compare(brand?.id ?? '', period),
    queryFn: () => fetchHqCompare(client, brand!.id, period),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(compare, {
      isEmpty: (d) => d.currencies.length === 0 && d.notCovered.length === 0,
    }),
  );
  const metaParts = $derived(hqMeta(coverage, compare.data?.asOf));
  const today = $derived(period === 'today');

  function choose(value: string) {
    const next = new URL(page.url);
    next.searchParams.set('period', value as HqPeriod);
    void goto(next, { replaceState: true, keepFocus: true, noScroll: true });
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_compare(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_compare()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_compare_title()} description={m.hq_compare_lead2()}>
      {#snippet meta()}
        <span class="flex flex-wrap items-center gap-x-1.5" data-testid="hq-meta">
          {#each metaParts as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
          {/each}
        </span>
      {/snippet}
      {#snippet actions()}
        <SegmentedControl
          value={period}
          {options}
          onValueChange={choose}
          aria-label={m.hq_period_label()}
        />
      {/snippet}
    </PageHeader>

    <SectionView
      state={section}
      noun={m.hq_noun_figures()}
      onRetry={() => compare.refetch()}
      retrying={compare.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.hq_cmp_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.hq_kpi_net_sales()} value="" loading />
            {/snippet}
            <Kpi label={m.hq_kpi_bills()} value="" loading />
            <Kpi label={m.hq_kpi_average_bill()} value="" loading />
            <Kpi label={m.hq_col_refunds()} value="" loading />
          </KpiGrid>
          <Section title={m.hq_by_outlet()} loading>
            <TableSkeleton
              columns={[
                { label: m.hq_col_outlet() },
                { label: m.hq_col_net_sales(), numeric: true },
                { label: m.hq_col_vs_previous(), numeric: true },
                { label: m.hq_col_bills(), numeric: true },
                { label: m.hq_col_refunds(), numeric: true },
              ]}
              rows={5}
              subLine
            />
          </Section>
        </div>
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          level={2}
          icon="store"
          title={m.hq_no_outlets_yet()}
          description={owner ? m.hq_no_outlets_owner() : m.hq_no_outlets_member()}
        />
      {/snippet}
      {#snippet data(d)}
        {#if d.currencies.length > 0}
          <HqCompareView
            data={d}
            vs={today ? m.hq_cmp_vs_this_time() : m.hq_cmp_vs_previous()}
            changeHeader={today ? m.hq_col_vs_last_week() : m.hq_col_vs_previous()}
            brandName={brand.name}
            plansHref={owner ? PLANS_HREF : null}
          />
        {:else}
          <PageEmpty
            kind="locked"
            level={2}
            title={m.hq_none_covered_title()}
            description={notIncludedText(d.notCovered) ?? undefined}
            action={owner ? { label: m.hq_compare_plans(), href: PLANS_HREF } : null}
          />
        {/if}
      {/snippet}
    </SectionView>
  </div>
{/if}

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
  import { EmptyState, SegmentedControl } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqCompareSkeleton from '$lib/hq/HqCompareSkeleton.svelte';
  import HqCompareView from '$lib/hq/HqCompareView.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import { periodLabel } from '$lib/hq/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Compare (franchise-plan §2.3 "Compare", RX-38): per currency, every
   * outlet's net sales, bills, average bill, refunds and share, with the
   * change against the previous period (today: the same weekday last week).
   * Each outlet's range is read on its own clock. The period is in the URL.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();

  const period = $derived(hqPeriodFrom(page.url.searchParams.get('period')));
  const options = HQ_PERIODS.map((p) => ({ value: p, label: periodLabel(p) }));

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
  const changeLabel = $derived(
    period === 'today' ? m.hq_col_vs_last_week() : m.hq_col_vs_previous(),
  );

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
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_compare_title()} lead={m.hq_compare_lead()} />
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <SegmentedControl
    value={period}
    {options}
    onValueChange={choose}
    aria-label={m.hq_period_label()}
  />

  <SectionView
    state={section}
    noun={m.hq_noun_figures()}
    onRetry={() => compare.refetch()}
    retrying={compare.isFetching}
  >
    {#snippet loading()}<HqCompareSkeleton />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="store" title={m.hq_no_outlets_title()} />
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-10">
        {#if d.partial}
          <p class="text-sm text-muted-foreground">{m.hq_partial_note()}</p>
        {/if}
        {#if d.currencies.length > 0}
          <HqCompareView data={d} {changeLabel} />
        {/if}
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}

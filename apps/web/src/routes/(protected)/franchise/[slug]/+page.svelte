<script lang="ts">
  import {
    fetchHqToday,
    formatTime,
    hqKeys,
    isBrandOwner,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, EmptyState, Icon } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqCompareSkeleton from '$lib/hq/HqCompareSkeleton.svelte';
  import HqCompareView from '$lib/hq/HqCompareView.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Today (franchise-plan §2.3 "Today (live)", RX-38): every outlet on
   * its own clock, against the same weekday last week up to now's time of
   * day; refreshed every minute. Outlets not on Enterprise are listed by
   * name below, with no figures.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();

  const today = createQuery(() => ({
    queryKey: hqKeys.today(brand?.id ?? ''),
    queryFn: () => fetchHqToday(client, brand!.id),
    enabled: !!brand,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(today, {
      isEmpty: (d) => d.currencies.length === 0 && d.notCovered.length === 0,
    }),
  );
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_today(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_today()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_today_title()} lead={m.hq_today_lead()}>
    {#snippet actions()}
      {#if today.data}
        <p class="text-xs text-muted-foreground">
          {m.hq_updated_at({ time: formatTime(today.data.asOf) })}
        </p>
      {/if}
    {/snippet}
  </PageHeader>

  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <SectionView
    state={section}
    noun={m.hq_noun_figures()}
    onRetry={() => today.refetch()}
    retrying={today.isFetching}
  >
    {#snippet loading()}<HqCompareSkeleton />{/snippet}
    {#snippet empty()}
      <EmptyState
        align="start"
        icon="store"
        title={m.hq_no_outlets_title()}
        description={isBrandOwner(brand.role) ? m.hq_no_outlets_owner() : m.hq_no_outlets_member()}
      >
        {#snippet actions()}
          {#if isBrandOwner(brand.role)}
            <Button href={`/business/setup?franchise=${encodeURIComponent(brand.id)}`}
              ><Icon name="plus" /> {m.hq_add_outlet()}</Button
            >
          {/if}
        {/snippet}
      </EmptyState>
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-10">
        {#if d.currencies.length > 0}
          <HqCompareView data={d} changeLabel={m.hq_col_vs_last_week()} testid="hq-today" />
          {#if d.partial}
            <p class="text-sm text-muted-foreground" data-testid="hq-today-partial-note">
              {m.hq_today_partial_note()}
            </p>
          {/if}
        {/if}
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}

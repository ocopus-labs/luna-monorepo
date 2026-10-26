<script lang="ts">
  import {
    OFFER_PERIODS,
    fetchHqOffers,
    isBrandOwner,
    offerPeriodFrom,
    schemeKeys,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Button, EmptyState, Icon, SegmentedControl } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqCompareSkeleton from '$lib/hq/HqCompareSkeleton.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import { periodLabel } from '$lib/hq/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import OfferReportView from '$lib/settings/promotions/OfferReportView.svelte';
  import type { PageProps } from './$types';

  /**
   * HQ › Promotions › Offers report (RX-22): per currency, each scheme used
   * at the outlets HQ reports on (brand schemes and outlets' own), with its
   * bills, units, discount and sales, split per outlet. Each outlet is read
   * on its own days and in its own currency; outlets not on Enterprise are
   * named, never read. Money shows only to roles that see revenue.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();
  const period = $derived(offerPeriodFrom(page.url.searchParams.get('period')));
  const options = OFFER_PERIODS.map((p) => ({ value: p, label: periodLabel(p) }));

  const offers = createQuery(() => ({
    queryKey: schemeKeys.hqOffers(brand?.id ?? '', period),
    queryFn: () => fetchHqOffers(client, brand!.id, period),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(offers, {
      isEmpty: (d) => d.currencies.length === 0 && d.notCovered.length === 0,
    }),
  );

  function choose(value: string) {
    const next = new URL(page.url);
    next.searchParams.set('period', value);
    void goto(next, { replaceState: true, keepFocus: true, noScroll: true });
  }
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.settings_offers_title(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.settings_offers_title()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.settings_offers_title()} lead={m.hq_offers_lead()}>
    {#snippet actions()}
      <Button variant="ghost" href="/franchise/{encodeURIComponent(brand.slug)}/promotions"
        ><Icon name="arrow-left" /> {m.hq_nav_promotions()}</Button
      >
    {/snippet}
  </PageHeader>
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <SegmentedControl
    value={period}
    {options}
    onValueChange={choose}
    aria-label={m.hq_period_label()}
  />

  <SectionView
    state={section}
    noun={m.settings_offers_noun()}
    onRetry={() => offers.refetch()}
    retrying={offers.isFetching}
  >
    {#snippet loading()}<HqCompareSkeleton columns={4} />{/snippet}
    {#snippet empty()}
      <EmptyState
        align="start"
        icon="tag"
        title={m.settings_offers_empty_title()}
        description={m.settings_offers_empty_desc()}
      />
    {/snippet}
    {#snippet data(d)}
      <div class="flex flex-col gap-10">
        {#if d.currencies.length > 0}
          <OfferReportView money={d.money} currencies={d.currencies} mark="outlet" />
        {:else}
          <p class="text-sm text-muted-foreground">{m.settings_offers_empty_title()}</p>
        {/if}
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}

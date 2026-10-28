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
  import { periodLabel } from '$lib/hq/format';
  import { PLANS_HREF, hqMeta, notIncludedText } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import OfferReportView from '$lib/settings/promotions/OfferReportView.svelte';
  import type { PageProps } from './$types';

  /**
   * HQ › Promotions › Offers report (RX-22; Report archetype, UI-4a): per
   * currency, each scheme used at the outlets HQ reports on (brand schemes
   * and outlets' own), with its bills, units, discount and sales, split per
   * outlet. Each outlet is read on its own days and in its own currency;
   * outlets HQ can't report on are named in the footnote, never read. Money
   * shows only to roles that see revenue. The per-currency blocks are the
   * shared `OfferReportView` (the outlet's own report uses it too).
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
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
  const notIncluded = $derived(notIncludedText(offers.data?.notCovered ?? []));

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
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.settings_offers_title()}
      description={m.hq_offers_lead()}
      back={{
        href: `/franchise/${encodeURIComponent(brand.slug)}/promotions`,
        label: m.hq_nav_promotions(),
      }}
    >
      {#snippet meta()}
        {#each hqMeta(coverage, offers.data?.asOf) as part, i (i)}
          {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
        {/each}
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
      noun={m.settings_offers_noun()}
      onRetry={() => offers.refetch()}
      retrying={offers.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10" aria-hidden="true">
          <KpiGrid label={m.settings_offers_title()} loading>
            <Kpi label={m.settings_offers_col_bills()} value="" loading />
            <Kpi label={m.settings_offers_col_discount()} value="" loading />
            <Kpi label={m.settings_offers_col_sales()} value="" loading />
          </KpiGrid>
          <TableSkeleton
            columns={[
              { label: m.settings_offers_col_scheme() },
              { label: m.settings_offers_col_bills(), numeric: true },
              { label: m.settings_offers_col_units(), numeric: true },
              { label: m.settings_offers_col_discount(), numeric: true },
            ]}
            rows={4}
          />
        </div>
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="tag"
          title={m.settings_offers_empty_title()}
          description={m.settings_offers_empty_desc()}
        />
      {/snippet}
      {#snippet data(d)}
        <Section>
          {#snippet footnote()}
            {#if notIncluded}
              <p>
                {notIncluded}
                {#if owner}<a
                    href={PLANS_HREF}
                    class="font-medium text-primary underline-offset-4 hover:underline"
                    >{m.hq_compare_plans()}</a
                  >{/if}
              </p>
            {/if}
          {/snippet}
          {#if d.currencies.length > 0}
            <OfferReportView money={d.money} currencies={d.currencies} mark="outlet" />
          {:else}
            <PageEmpty
              kind="filtered"
              title={m.settings_offers_empty_title()}
              description={m.settings_offers_empty_desc()}
            />
          {/if}
        </Section>
      {/snippet}
    </SectionView>
  </div>
{/if}

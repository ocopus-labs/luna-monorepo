<script lang="ts">
  import {
    OFFER_PERIODS,
    fetchSchemeReport,
    offerPeriodFrom,
    schemeKeys,
    toSectionState,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Kpi, KpiGrid, PageEmpty, PageHeader, SegmentedControl, TableSkeleton } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { periodLabel } from '$lib/hq/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import { settingsWorkspace } from '$lib/settings/context.svelte';
  import OfferReportView from '$lib/settings/promotions/OfferReportView.svelte';

  /**
   * Settings › Promotions › Offers report (RX-22): how each scheme did over
   * a period of the business's own days (invoices by their tax point):
   * bills, units, discount given and what its lines sold for after schemes.
   * Outlet and brand schemes alike. The period is in the URL.
   *
   * UI-4f: the back link replaces the header button, and the page says that
   * coupon codes are counted on their own (a chain whose bills carry a
   * coupon saw "No offers used" and thought the report was broken).
   */
  const ws = settingsWorkspace();
  const env = publicEnv();
  const period = $derived(offerPeriodFrom(page.url.searchParams.get('period')));
  const options = OFFER_PERIODS.map((p) => ({ value: p, label: periodLabel(p) }));

  const report = createQuery(() => ({
    queryKey: schemeKeys.report(ws.businessId, period),
    queryFn: () => fetchSchemeReport(ws.client, ws.businessId, period),
    gcTime: 60_000,
  }));
  const section = $derived(toSectionState(report, { isEmpty: (d) => d.currencies.length === 0 }));

  function choose(value: string) {
    const next = new URL(page.url);
    next.searchParams.set('period', value);
    void goto(next, { replaceState: true, keepFocus: true, noScroll: true });
  }
</script>

<svelte:head
  ><title>{m.settings_head({ section: m.settings_offers_title(), app: env.PUBLIC_APP_NAME })}</title
  ></svelte:head
>

<div class="flex flex-col gap-10">
  <PageHeader
    title={m.settings_offers_title()}
    description={m.settings_offers_lead()}
    back={{ href: `${ws.base}/promotions`, label: m.settings_rail_promotions() }}
  />

  <div class="flex flex-col gap-6">
    <SegmentedControl
      value={period}
      {options}
      onValueChange={choose}
      aria-label={m.hq_period_label()}
    />

    <SectionView
      state={section}
      noun={m.settings_offers_noun()}
      onRetry={() => report.refetch()}
      retrying={report.isFetching}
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
          description={m.settings_u4m_offers_empty_desc()}
        />
      {/snippet}
      {#snippet data(d)}
        <OfferReportView money={d.money} currencies={d.currencies} mark="brand" />
      {/snippet}
    </SectionView>
    <p
      class="text-xs leading-[1.125rem] text-pretty text-muted-foreground"
      data-offers-coupons-note
    >
      {m.settings_u4m_offers_coupons_note()}
    </p>
  </div>
</div>

<script lang="ts">
  import { browser } from '$app/environment';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import {
    dateKey,
    fetchDayClose,
    formatDayKey,
    formatMoney,
    formatTime,
    isDateKey,
    reportKeys,
    toSectionState,
    type DayCloseData,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Button,
    DateStepper,
    FactList,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Section,
    Skeleton,
  } from '@ocopus/ui';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { tenantBase } from '$lib/tenant/paths';
  import { drawerFacts, salesFacts, taxFacts, tenderFacts } from '$lib/reports/day-close';
  import type { PageProps } from './$types';

  /**
   * CQ-21 (R-19): the day close ("Z report"), one business day on one page,
   * ready to print: sales, money taken by tender, cash drawers and tax by
   * rate. MANAGER and above only. Every figure is the server's
   * (`analytics/day-close`, which only gathers existing aggregates); nothing
   * is summed here. The day is a business-zone key in the URL (`?date`),
   * today when absent or in the future.
   */
  let { data }: PageProps = $props();
  const ctx = $derived(data.outcome === 'ok' ? data.context : null);
  const business = $derived(ctx?.business ?? null);
  const access = $derived(data.dayClose);
  const client = browserStaffClient();

  const businessId = $derived(business?.id ?? '');
  const tz = $derived(business?.timezone ?? 'Asia/Kolkata');
  const cur = $derived(business?.currency ?? 'INR');
  const base = $derived(business ? tenantBase(business.type, business.slug) : '');
  const today = $derived(business ? dateKey(Date.now(), { timeZone: tz }) : '');
  const day = $derived.by(() => {
    const want = page.url.searchParams.get('date');
    return want && isDateKey(want) && want <= today ? want : today;
  });
  const on = $derived(browser && !!business && !!access?.allowed && !!day);

  function setDay(key: string) {
    const url = new URL(page.url);
    if (key === today) url.searchParams.delete('date');
    else url.searchParams.set('date', key);
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  const report = createQuery(() => ({
    queryKey: reportKeys.dayClose(businessId, day),
    queryFn: () => fetchDayClose(client, businessId, day),
    enabled: on,
  }));
  const state = $derived(toSectionState<DayCloseData>(report));
  const fmt = $derived({ currency: cur, timeZone: tz });
</script>

<svelte:head><title>{m.dash_dc_title()}{business ? ` · ${business.name}` : ''}</title></svelte:head>

{#if business && access && !access.allowed}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.dash_dc_title()}
      back={{ href: `${base}/dashboard/reports`, label: m.dash_rep_title() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.dash_dc_forbidden_title()}
      description={m.dash_dc_forbidden_body()}
    />
  </div>
{:else if business && access}
  <div class="flex flex-col gap-10 pb-24 sm:pb-8" data-day-close>
    <PageHeader
      title={m.dash_dc_title()}
      description={m.dash_dc_lead({ day: formatDayKey(day), business: business.name })}
      back={{ href: `${base}/dashboard/reports?from=${day}&to=${day}`, label: m.dash_rep_title() }}
    >
      {#snippet actions()}
        <div class="flex flex-wrap items-center gap-2 print:hidden">
          <DateStepper
            value={day}
            {today}
            max={today}
            format={(k) => formatDayKey(k)}
            onchange={setDay}
          />
          <Button variant="outline" onclick={() => window.print()} disabled={!report.data}>
            <Icon name="printer" size={16} />{m.dash_dc_print()}
          </Button>
        </div>
      {/snippet}
    </PageHeader>

    <SectionView
      {state}
      noun={m.dash_dc_noun()}
      onRetry={() => void report.refetch()}
      retrying={report.isFetching}
    >
      {#snippet loading()}
        <KpiGrid label={m.dash_dc_title()} loading>
          {#snippet lead()}
            <Kpi emphasis="lead" label={m.dash_net_sales()} value="" loading />
          {/snippet}
          <Kpi label={m.dash_an_bills()} value="" loading />
          <Kpi label={m.dash_an_refunds()} value="" loading />
        </KpiGrid>
        <Skeleton class="h-24 w-full" />
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.dash_dc_title()}>
            {#snippet lead()}
              <Kpi
                emphasis="lead"
                label={m.dash_net_sales()}
                amount={d.summary.netSales}
                currency={cur}
                tone={d.summary.netSales < 0 ? 'destructive' : 'default'}
                sub={m.dash_rep_net_lead_sub({ amount: formatMoney(d.summary.taxableValue, cur) })}
              />
            {/snippet}
            <Kpi label={m.dash_an_bills()} value={d.summary.bills.toLocaleString('en-IN')} />
            <Kpi
              label={m.dash_an_refunds()}
              amount={d.summary.refunds}
              currency={cur}
              sub={m.dash_count_credit_notes({
                count: d.summary.creditNotes,
                shown: d.summary.creditNotes.toLocaleString('en-IN'),
              })}
            />
          </KpiGrid>

          {#if d.excluded.count > 0}
            <Alert tone="info">
              {m.dash_dc_other_currency({
                count: d.excluded.count,
                currencies: d.excluded.currencies.join(', '),
              })}
            </Alert>
          {/if}

          <Section title={m.dash_dc_sales()}>
            <FactList label={m.dash_dc_sales()} facts={salesFacts(d, fmt)} />
          </Section>

          <Section title={m.dash_dc_tenders()} description={m.dash_dc_tenders_sub()}>
            <FactList label={m.dash_dc_tenders()} facts={tenderFacts(d, fmt)} />
          </Section>

          {#if d.drawers}
            <Section title={m.dash_dc_drawers()} description={m.dash_dc_drawers_sub()}>
              {#if d.drawers.stillOpen > 0}
                <Alert tone="warning" class="mb-4">
                  {m.dash_dc_drawers_open({ count: d.drawers.stillOpen })}
                </Alert>
              {/if}
              {#if d.drawers.sessions.length > 0}
                <FactList label={m.dash_dc_drawers()} facts={drawerFacts(d.drawers, fmt)} />
              {:else}
                <p class="text-sm text-muted-foreground">{m.dash_dc_drawers_none()}</p>
              {/if}
            </Section>
          {/if}

          {#if d.taxByRate}
            <Section title={m.dash_dc_tax()} description={m.dash_dc_tax_head()}>
              {#if d.taxByRate.length > 0}
                <FactList label={m.dash_dc_tax()} facts={taxFacts(d.taxByRate, fmt)} />
              {:else}
                <p class="text-sm text-muted-foreground">{m.dash_dc_tax_none()}</p>
              {/if}
            </Section>
          {/if}

          <p class="text-xs text-muted-foreground">
            {m.dash_dc_footer({
              time: formatTime(d.asOf, { timeZone: tz }),
              zone: d.range.timeZone,
            })}
          </p>
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}

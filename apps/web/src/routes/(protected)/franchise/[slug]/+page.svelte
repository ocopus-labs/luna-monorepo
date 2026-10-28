<script lang="ts">
  import { fetchHqToday, hqKeys, isBrandOwner, toSectionState } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Kpi, KpiGrid, PageEmpty, PageHeader, Section, TableSkeleton } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import HqCompareView from '$lib/hq/HqCompareView.svelte';
  import { PLANS_HREF, hqMeta, notIncludedText } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ Today (franchise-plan §2.3 "Today (live)", RX-38; UI-4a Overview):
   * every outlet on its own clock, against the same weekday last week up to
   * now's time of day; refreshed every minute. The summary leads with net
   * sales; outlets with no sale yet fold into the table's footnote, and
   * outlets the plan leaves out are named there, never read.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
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
  const metaParts = $derived([
    ...hqMeta(coverage, today.data?.asOf),
    ...(today.data ? [m.hq_cmp_refreshes()] : []),
  ]);
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_today(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_today()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_today_title()} description={m.hq_today_lead2()}>
      {#snippet meta()}
        <span class="flex flex-wrap items-center gap-x-1.5" data-testid="hq-meta">
          {#each metaParts as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
          {/each}
        </span>
      {/snippet}
    </PageHeader>

    <SectionView
      state={section}
      noun={m.hq_noun_figures()}
      onRetry={() => today.refetch()}
      retrying={today.isFetching}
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
                { label: m.hq_col_vs_last_week(), numeric: true },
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
          action={owner
            ? {
                label: m.hq_add_outlet(),
                href: `/business/setup?franchise=${encodeURIComponent(brand.id)}`,
                icon: 'plus',
              }
            : null}
        />
      {/snippet}
      {#snippet data(d)}
        <div class="flex flex-col gap-10">
          {#if d.currencies.length > 0}
            <HqCompareView
              data={d}
              vs={m.hq_cmp_vs_this_time()}
              changeHeader={m.hq_col_vs_last_week()}
              brandName={brand.name}
              testid="hq-today"
              plansHref={owner ? PLANS_HREF : null}
            />
          {:else if d.notCovered.length}
            <PageEmpty
              kind="locked"
              level={2}
              title={m.hq_none_covered_title()}
              description={notIncludedText(d.notCovered) ?? undefined}
              action={owner ? { label: m.hq_compare_plans(), href: PLANS_HREF } : null}
            />
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}

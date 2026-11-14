<script lang="ts">
  import {
    PNL_COMPARE_MODES,
    exportHqProfitAndLossCsv,
    fetchHqProfitAndLoss,
    hqKeys,
    isBrandOwner,
    isDateKey,
    periodLabel,
    pnlCompareFrom,
    toPresentedError,
    toSectionState,
    type HqPnl,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    SegmentedControl,
    TableSkeleton,
    cn,
    namesText,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import { saveFile } from '$lib/files/save';
  import { booksPeriod } from '$lib/finance/books/period';
  import { pnlCompareLabel } from '$lib/finance/books/pnl';
  import { setQuery } from '$lib/finance/expenses/url';
  import HqPnlBlock from '$lib/hq/HqPnlBlock.svelte';
  import { PLANS_HREF, countingFromTexts, hqMeta, notIncludedText } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Profit and loss (RX-44 `hq/profit-and-loss`; UI-4a Report): each
   * outlet's P&L from its own books (exactly its Books › Profit and loss for
   * the days HQ may read: from the first whole day after it joined), and the
   * brand total per currency, never added across currencies, with stock
   * moved between the outlets of the report taken out. Optionally beside the
   * previous period or the same dates last year. Per currency: a summary,
   * the brand statement and the outlets' own totals (each opening its
   * books). Outlets the plan leaves out and franchisees sharing only the
   * console are named under the report, never read. Money only for roles
   * that see it.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const env = publicEnv();
  /** Brand books have no financial year of their own: April, as Indian outlets. */
  const FY_START_MONTH = 4;

  const params = $derived(page.url.searchParams);
  const q = $derived.by(() => {
    const from = params.get('from');
    const to = params.get('to');
    const range = from && to && isDateKey(from) && isDateKey(to) && from <= to;
    return {
      from: range ? from : null,
      to: range ? to : null,
      compare: pnlCompareFrom(params.get('compare')),
    };
  });
  const query = createQuery(() => ({
    queryKey: hqKeys.profitAndLoss(brand?.id ?? '', q),
    queryFn: () => fetchHqProfitAndLoss(client, brand!.id, q),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) =>
        d.outlets.length === 0 && d.notCovered.length === 0 && d.consoleOnly.length === 0,
    }),
  );
  const metaParts = $derived(hqMeta(coverage));
  const compareOptions = $derived([
    { value: 'none', label: pnlCompareLabel(null) },
    ...PNL_COMPARE_MODES.map((c) => ({ value: c, label: pnlCompareLabel(c) })),
  ]);
  const periodText = (d: HqPnl, x: { from: string; to: string }) => periodLabel(x, d.today);
  const vsText = (d: HqPnl) =>
    d.comparisonFrom && d.comparisonTo
      ? m.hq_pl_vs({ period: periodText(d, { from: d.comparisonFrom, to: d.comparisonTo }) })
      : null;
  /** Outlets with no figures for the period (joined after it, books off). */
  const noFigures = (d: HqPnl) => d.outlets.filter((o) => !o.totals);

  let exporting = $state(false);
  async function download(d: HqPnl) {
    if (!brand || exporting) return;
    exporting = true;
    const name = `hq-profit-and-loss-${d.from}-to-${d.to}.csv`;
    try {
      const blob = await exportHqProfitAndLossCsv(client, brand.id, {
        from: d.from,
        to: d.to,
        compare: d.compare,
      });
      await saveFile(blob, name);
      toast.success(m.finance_books_export_ready(), { description: name });
    } catch (e) {
      toast.error(m.finance_books_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }
</script>

{#snippet plNotes(d: HqPnl)}
  {#if noFigures(d).length || d.consoleOnly.length || d.notCovered.length || d.countingFrom.length}
    <div class="flex flex-col gap-1" data-testid="hq-pl-notes">
      {#each countingFromTexts(d.countingFrom, 'books') as note (note.id)}
        <p data-testid="hq-counting-from">{note.text}</p>
      {/each}
      {#if noFigures(d).length}
        <p>
          {m.hq_pl_no_figures({
            count: noFigures(d).length,
            names: namesText(noFigures(d).map((o) => o.name)),
          })}
        </p>
      {/if}
      {#if d.consoleOnly.length}
        <p data-testid="hq-console-only">
          {m.hq_pl_console_note({
            count: d.consoleOnly.length,
            names: namesText(d.consoleOnly.map((o) => o.name)),
          })}
        </p>
      {/if}
      {#if d.notCovered.length}
        <p data-testid="hq-not-covered">
          {notIncludedText(d.notCovered)}
          {#if owner}
            <a href={PLANS_HREF} class="font-medium text-primary underline-offset-4 hover:underline"
              >{m.hq_compare_plans()}</a
            >
          {/if}
        </p>
      {/if}
    </div>
  {/if}
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_pnl(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_pnl()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_pl_title()} description={m.hq_pl_lead2()}>
      {#snippet meta()}
        <span class="flex flex-wrap items-center gap-x-1.5" data-testid="hq-meta">
          {#each metaParts as part, i (i)}
            {#if i > 0}<span aria-hidden="true">·</span>{/if}<span>{part}</span>
          {/each}
        </span>
      {/snippet}
      {#snippet actions()}
        {#if query.data?.money && query.data.currencies.length > 0}
          <Button
            variant="outline"
            disabled={exporting}
            onclick={() => query.data && download(query.data)}
            ><Icon name="download" />{exporting
              ? m.finance_books_exporting()
              : m.finance_export_csv()}</Button
          >
        {/if}
      {/snippet}
      {#snippet tabs()}
        <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
          {#if query.data}
            <PeriodStepper
              {...booksPeriod(
                () => page.url,
                { from: query.data.from, to: query.data.to },
                query.data.today,
                FY_START_MONTH,
              )}
            />
          {/if}
          <div class="flex max-w-full flex-wrap items-center gap-2">
            <span id="hq-pl-compare" class="text-sm text-muted-foreground"
              >{m.finance_books_pl_compare_label()}</span
            >
            <SegmentedControl
              value={q.compare ?? 'none'}
              options={compareOptions}
              onValueChange={(v) => setQuery(page.url, { compare: v === 'none' ? null : v })}
              aria-labelledby="hq-pl-compare"
            />
          </div>
        </div>
      {/snippet}
    </PageHeader>

    <SectionView
      state={section}
      noun={m.hq_pl_noun()}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.hq_pl_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_books_pl_net_profit()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_books_pl_revenue()} value="" loading />
            <Kpi label={m.finance_books_pl_gross_profit()} value="" loading />
            <Kpi label={m.finance_books_pl_expenses()} value="" loading />
          </KpiGrid>
          <Section title={m.hq_pl_statement()} loading>
            <TableSkeleton
              columns={[
                { label: m.finance_books_col_account() },
                { label: m.hq_pl_col_brand(), numeric: true },
              ]}
              rows={8}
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
        <div
          class={cn('flex flex-col gap-10', query.isFetching && 'opacity-70')}
          data-testid="hq-pnl"
        >
          {#if d.outlets.length === 0}
            <PageEmpty
              kind="locked"
              level={2}
              title={m.hq_none_covered_title()}
              description={notIncludedText(d.notCovered) ?? undefined}
              action={owner ? { label: m.hq_compare_plans(), href: PLANS_HREF } : null}
            />
          {:else if !d.money}
            <PageEmpty
              kind="restricted"
              level={2}
              title={m.hq_pl_restricted_title()}
              description={m.hq_pl_no_money_body()}
            />
          {:else if d.currencies.length === 0}
            {@render plNotes(d)}
            <PageEmpty
              kind="first-run"
              level={2}
              icon="books"
              title={m.hq_pl_first_title()}
              description={m.hq_pl_first_body()}
            />
          {:else}
            {#each d.currencies as c, i (c.currency)}
              <HqPnlBlock data={d} currency={c} vs={vsText(d)} period={periodText(d, d)}>
                {#snippet notes()}
                  {#if i === d.currencies.length - 1}{@render plNotes(d)}{/if}
                {/snippet}
              </HqPnlBlock>
            {/each}
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}

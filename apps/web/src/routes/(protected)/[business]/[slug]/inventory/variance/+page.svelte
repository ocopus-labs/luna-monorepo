<script lang="ts">
  import {
    PERIOD_PRESETS,
    chartNumber,
    countKeys,
    dateKey,
    fetchVariance,
    formatMoney,
    formatQuantity,
    isValidPeriod,
    periodLabel,
    presetPeriod,
    shortDay,
    signedMoneyLabel,
    signedQuantity,
    stepPeriod,
    toSectionState,
    type Period,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    EmptyState,
    FigureStrip,
    PeriodStepper,
    Skeleton,
    ToleranceVerdict,
    cn,
    type Figure,
  } from '@ocopus/ui';
  import { BarChart, BarList, type BarListItem } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { inventoryPage } from '$lib/inventory/access';
  import { categoryLabel } from '$lib/inventory/format';
  import InventoryHeader from '$lib/inventory/InventoryHeader.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Variance (inventory-brief §5.5, §9.1, D21, D22): theoretical vs actual
   * usage. Defaults to "since the last count" (between the two latest
   * posted counts), the only window where the figures are exact; any range
   * through the period stepper. Variance by category is a diverging bar list,
   * weekly theoretical vs actual cost are bars, then the item table and the
   * sales that had no recipe (coverage). All server figures.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const custom = $derived.by(() => {
    const f = params.get('from');
    const t = params.get('to');
    return f && t && isValidPeriod(f, t, today) ? { from: f, to: t } : null;
  });

  const report = createQuery(() => ({
    queryKey: countKeys.variance(p?.businessId ?? '', custom ?? {}),
    queryFn: () => fetchVariance(client, p!.businessId, custom ?? {}),
    enabled: !!p && !!access?.variance,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchVariance>> | undefined) => prev,
  }));
  const section = $derived(toSectionState(report, { isEmpty: () => false }));
  const r = $derived(report.data);
  const period = $derived<Period>(
    r
      ? { from: r.range.from, to: r.range.to, preset: 'custom' }
      : { from: today, to: today, preset: 'custom' },
  );
  const label = $derived(
    r?.range.preset === 'since_last_count'
      ? `Since last count, ${shortDay(r.range.from)}${r.range.from === r.range.to ? '' : ` – ${shortDay(r.range.to)}`}`
      : periodLabel(period, today),
  );
  const presets = [{ id: 'since_last_count', label: 'Since last count' }, ...PERIOD_PRESETS];

  function setPeriod(from: string | null, to: string | null) {
    const url = new URL(page.url);
    if (from && to) {
      url.searchParams.set('from', from);
      url.searchParams.set('to', to);
    } else {
      url.searchParams.delete('from');
      url.searchParams.delete('to');
    }
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }

  const cur = $derived(p?.currency ?? 'INR');
  const money = (v: string | null | undefined) => (v == null ? null : formatMoney(v, cur));
  const signed = (v: string | null | undefined) => (v == null ? '—' : signedMoneyLabel(v, cur));
  const f = $derived(r?.figures);
  const lead = $derived<Figure>({
    id: 'variance',
    label: 'Variance',
    title: 'Counted − expected, at average cost, for counts posted in the period.',
    value: f ? signed(f.varianceValue) : null,
    hint: f
      ? f.variancePctOfSales != null
        ? `${f.variancePctOfSales.replace('-', '−')}% of sales · ${f.withinTarget ? 'within' : 'above'} the ${f.varianceTargetPct}% target`
        : 'no sales in the period'
      : null,
    tone: f && f.withinTarget === false ? 'destructive' : 'default',
  });
  const figures = $derived<Figure[]>([
    {
      id: 'theoretical',
      label: 'Theoretical cost',
      title: 'What the recipes of the dishes sold should have used.',
      value: money(f?.theoreticalCost),
    },
    {
      id: 'actual',
      label: 'Actual cost',
      title: 'Theoretical cost less the counted variance.',
      value: money(f?.actualCost),
    },
    { id: 'waste', label: 'Waste logged', value: money(f?.wasteValue) },
    {
      id: 'norecipe',
      label: 'Sales without a recipe',
      value: money(f?.salesWithoutRecipe),
      hint: f?.recipeCoveragePct != null ? `${f.recipeCoveragePct}% of sales covered` : null,
      tone: f && Number(f.recipeCoveragePct ?? 100) < 80 ? 'warning' : 'default',
    },
  ]);

  const categories = $derived<BarListItem[]>(
    (r?.byCategory ?? [])
      .filter((c) => chartNumber(c.varianceValue) !== 0)
      .map((c) => ({
        id: c.category,
        label: categoryLabel(c.category),
        value: chartNumber(c.varianceValue),
        display: signed(c.varianceValue),
        tone: chartNumber(c.varianceValue) < 0 ? 'destructive' : 1,
        aside: c.pctOfUsage ? `${c.pctOfUsage.replace('-', '−')}%` : null,
        hint: `of ${formatMoney(c.theoreticalCost, cur)} used`,
      })),
  );
  const compact = (n: number) =>
    new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: cur,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(n);
  const weeks = $derived(
    (r?.weekly ?? []).map((w) => ({
      id: w.weekStart,
      label: shortDay(w.weekStart),
      longLabel: `Week of ${shortDay(w.weekStart)}`,
      values: { theoretical: chartNumber(w.theoreticalCost), actual: chartNumber(w.actualCost) },
      display: {
        theoretical: formatMoney(w.theoreticalCost, cur),
        actual: formatMoney(w.actualCost, cur),
      },
    })),
  );
  const qty = (b: string, u: string, d: string) => formatQuantity(b, u, d);
  const anyData = $derived(!!r && (r.items.length > 0 || chartNumber(r.figures.lineSales) > 0));
</script>

<svelte:head><title>Variance · Inventory{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.variance}
  <InventoryHeader
    page={p}
    {access}
    current="variance"
    title="Variance"
    lead="Theoretical vs actual."
  />
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled'
        ? 'Inventory is turned off'
        : 'Variance is for managers'}
      body={access.reason === 'feature_disabled'
        ? 'Turn on Inventory in Settings → Features.'
        : 'The variance report shows costs. Owners, managers and the accountant can open it.'}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <InventoryHeader
      page={p}
      {access}
      current="variance"
      lead="What the recipes say you used, against what the counts found."
    />

    <div class="flex flex-wrap items-center justify-between gap-3">
      <PeriodStepper
        {label}
        from={period.from}
        to={period.to}
        max={today}
        {presets}
        activePreset={custom ? null : 'since_last_count'}
        prevDisabled={!r}
        nextDisabled={!r || !stepPeriod(period, 1, today)}
        onPrev={() => {
          const prev = stepPeriod(period, -1, today);
          if (prev) setPeriod(prev.from, prev.to);
        }}
        onNext={() => {
          const next = stepPeriod(period, 1, today);
          if (next) setPeriod(next.from, next.to);
        }}
        onPreset={(id) => {
          if (id === 'since_last_count') return setPeriod(null, null);
          const pr = presetPeriod(id as (typeof PERIOD_PRESETS)[number]['id'], today);
          setPeriod(pr.from, pr.to);
        }}
        onCustom={(from, to) => setPeriod(from, to)}
      />
      {#if r}
        <p class="text-sm text-muted-foreground">
          {#if r.range.exact}
            {r.counts.length > 1 && r.counts[0]!.date !== r.range.to
              ? `Exact between the counts on ${shortDay(r.counts[0]!.date)} and ${shortDay(r.range.to)}.`
              : `Exact: the counts posted on ${shortDay(r.range.to)}.`}
          {:else if r.counts.length}
            {r.counts.length} count{r.counts.length === 1 ? '' : 's'} posted in this range. Items counted
            on other days use their own dates.
          {:else}
            No count posted in this range: variance shows once one is.
          {/if}
        </p>
      {/if}
    </div>

    <SectionView
      state={section}
      noun="the variance report"
      featureLabel="Inventory"
      onRetry={() => report.refetch()}
      retrying={report.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <FigureStrip label="Variance" loading {lead} {figures} />
          <div class="divide-y border-y">
            {#each [0, 1, 2, 3] as i (i)}
              <div class="flex flex-col gap-2 py-3">
                <Skeleton class="h-4 w-48" /><Skeleton class="h-1.5 w-full" />
              </div>
            {/each}
          </div>
        </div>
      {/snippet}
      {#snippet empty()}{/snippet}
      {#snippet data(d)}
        <div class={cn('flex flex-col gap-10', report.isFetching && 'opacity-70')}>
          <FigureStrip label="Variance, {label}" loading={false} {lead} {figures} />

          {#if !anyData}
            <EmptyState
              icon="inventory"
              align="start"
              title="Nothing to compare yet"
              description="Variance needs sales with recipes and a posted count. Start a count, post it, and this fills in."
            >
              {#snippet actions()}
                {#if access.startCount}<Button href={`${p.tenant}/inventory/counts`}
                    >Go to counts</Button
                  >{/if}
              {/snippet}
            </EmptyState>
          {:else}
            <div class="grid grid-cols-1 gap-10 lg:grid-cols-2">
              <section aria-labelledby="cat-h" class="flex min-w-0 flex-col gap-3">
                <h2 id="cat-h" class="text-base font-semibold text-foreground">By category</h2>
                {#if categories.length}
                  <BarList label="Variance by category, {label}" items={categories} diverging />
                {:else}
                  <p class="text-sm text-muted-foreground">No category is off in this period.</p>
                {/if}
              </section>
              <section aria-labelledby="week-h" class="flex min-w-0 flex-col gap-3">
                <h2 id="week-h" class="text-base font-semibold text-foreground">
                  Theoretical vs actual, by week
                </h2>
                <BarChart
                  label="Theoretical and actual cost by week, {label}"
                  data={weeks}
                  series={[
                    { key: 'theoretical', label: 'Theoretical', tone: 2 },
                    { key: 'actual', label: 'Actual', tone: 1 },
                  ]}
                  formatTick={compact}
                />
              </section>
            </div>

            <section aria-labelledby="items-h" class="flex flex-col gap-3">
              <h2 id="items-h" class="text-base font-semibold text-foreground">Items</h2>
              <div class="overflow-x-auto max-md:hidden">
                <table class="w-full border-collapse text-[0.875rem]">
                  <caption class="sr-only">Variance by item, largest first</caption>
                  <thead>
                    <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                      <th scope="col" class="py-2 pr-3 font-medium">Item</th>
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-xl:hidden"
                        >Opening</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-xl:hidden"
                        >+ Received</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium">− Sales</th>
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                        >− Waste</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                        >Expected</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium">Counted</th>
                      <th scope="col" class="py-2 pr-3 text-right font-medium">Variance</th>
                      <th scope="col" class="py-2 pr-3 text-right font-medium">Value</th>
                      <th scope="col" class="py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody class="divide-y">
                    {#each d.items as it (it.inventoryItemId)}
                      <tr class="transition-colors hover:bg-muted/50">
                        <td class="py-1.5 pr-3">
                          <Button
                            variant="ghost"
                            href={`${p.tenant}/inventory?item=${it.inventoryItemId}`}
                            class="h-auto min-h-11 flex-col items-start justify-center gap-0 px-2 py-1.5 text-left font-medium text-foreground"
                          >
                            <span>{it.name}</span>
                            <span class="text-xs font-normal text-muted-foreground"
                              >{categoryLabel(it.category)}{it.archived
                                ? ' · archived, still in recipes'
                                : ''}</span
                            >
                          </Button>
                        </td>
                        <td
                          class="py-3 pr-3 text-right text-muted-foreground tabular-nums max-xl:hidden"
                          >{qty(it.openingBase, it.baseUnit, it.displayUnit)}</td
                        >
                        <td
                          class="py-3 pr-3 text-right text-muted-foreground tabular-nums max-xl:hidden"
                          >{qty(it.receivedBase, it.baseUnit, it.displayUnit)}</td
                        >
                        <td class="py-3 pr-3 text-right text-muted-foreground tabular-nums"
                          >{qty(it.salesBase, it.baseUnit, it.displayUnit)}</td
                        >
                        <td
                          class="py-3 pr-3 text-right text-muted-foreground tabular-nums max-lg:hidden"
                          >{qty(it.wasteBase, it.baseUnit, it.displayUnit)}</td
                        >
                        <td
                          class="py-3 pr-3 text-right text-muted-foreground tabular-nums max-lg:hidden"
                          >{qty(it.expectedBase, it.baseUnit, it.displayUnit)}</td
                        >
                        <td class="py-3 pr-3 text-right text-foreground tabular-nums"
                          >{it.countedBase
                            ? qty(it.countedBase, it.baseUnit, it.displayUnit)
                            : '—'}</td
                        >
                        <td class="py-3 pr-3 text-right font-medium text-foreground tabular-nums">
                          {signedQuantity(it.varianceBase, it.baseUnit, it.displayUnit)}
                          {#if it.pctOfUsage}<span
                              class="block text-xs font-normal text-muted-foreground"
                              >{it.pctOfUsage.replace('-', '−')}% of usage</span
                            >{/if}
                        </td>
                        <td class="py-3 pr-3 text-right font-medium text-foreground tabular-nums"
                          >{signed(it.varianceValue)}</td
                        >
                        <td class="py-3">
                          <ToleranceVerdict
                            verdict={it.status === 'not_counted' ? 'uncounted' : it.status}
                            compact
                          />
                        </td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
              <ul class="divide-y border-y md:hidden" aria-label="Variance by item">
                {#each d.items as it (it.inventoryItemId)}
                  <li class="flex items-start justify-between gap-3 py-3">
                    <span class="flex min-w-0 flex-col gap-1">
                      <span class="truncate text-[0.9375rem] font-medium text-foreground"
                        >{it.name}</span
                      >
                      <span class="text-xs text-muted-foreground tabular-nums"
                        >sold {qty(it.salesBase, it.baseUnit, it.displayUnit)} · {signedQuantity(
                          it.varianceBase,
                          it.baseUnit,
                          it.displayUnit,
                        )}</span
                      >
                    </span>
                    <span class="flex shrink-0 flex-col items-end gap-1">
                      <span class="text-sm font-medium text-foreground tabular-nums"
                        >{signed(it.varianceValue)}</span
                      >
                      <ToleranceVerdict
                        verdict={it.status === 'not_counted' ? 'uncounted' : it.status}
                        compact
                      />
                    </span>
                  </li>
                {/each}
              </ul>
            </section>

            <section aria-labelledby="norecipe-h" class="flex flex-col gap-3">
              <div class="flex flex-wrap items-baseline justify-between gap-3">
                <h2 id="norecipe-h" class="text-base font-semibold text-foreground">
                  Sales without a recipe
                </h2>
                {#if d.figures.recipeCoveragePct != null}
                  <Badge tone={Number(d.figures.recipeCoveragePct) < 80 ? 'warning' : 'neutral'}
                    >{d.figures.recipeCoveragePct}% covered</Badge
                  >
                {/if}
              </div>
              <p class="text-sm text-muted-foreground">
                These dishes take nothing from stock, so the report can’t see what they used. Add a
                recipe to bring them in.
              </p>
              {#if d.noRecipe.length}
                <ul class="divide-y border-y">
                  {#each d.noRecipe as n (n.menuItemId ?? n.name)}
                    <li class="flex items-center justify-between gap-3 py-1.5">
                      {#if n.menuItemId && access.editRecipes}
                        <Button
                          variant="ghost"
                          href={`${p.tenant}/menu/items/${n.menuItemId}`}
                          class="-ml-2 px-2 font-normal text-foreground">{n.name}</Button
                        >
                      {:else}
                        <span class="py-2 text-sm text-foreground">{n.name}</span>
                      {/if}
                      <span class="text-sm text-muted-foreground tabular-nums"
                        >{formatMoney(n.sales, cur)}</span
                      >
                    </li>
                  {/each}
                </ul>
              {:else}
                <p class="text-sm text-muted-foreground">Every dish sold has a recipe.</p>
              {/if}
            </section>

            <details class="group max-w-2xl text-sm text-muted-foreground">
              <summary class="min-h-11 cursor-pointer py-2 font-medium text-foreground"
                >How this is calculated</summary
              >
              <div class="flex flex-col gap-2 pb-2">
                <p>
                  Expected = opening + received − recipe usage of sales − logged waste ±
                  adjustments.
                </p>
                <p>Actual usage = opening + received − closing. Variance = counted − expected.</p>
                <p>
                  A count line inside its band (a share of what was used since the last count, or a
                  small fixed amount) is absorbed: weighing is never exact. A positive variance
                  (more on the shelf than expected) usually means a recipe uses too much on paper or
                  a delivery wasn’t entered.
                </p>
              </div>
            </details>
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}

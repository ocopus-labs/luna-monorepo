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
  import { m } from '@ocopus/i18n/messages';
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
      ? r.range.from === r.range.to
        ? m.inv_var_since_one({ from: shortDay(r.range.from) })
        : m.inv_var_since_range({ from: shortDay(r.range.from), to: shortDay(r.range.to) })
      : periodLabel(period, today),
  );
  const presets = $derived([
    { id: 'since_last_count', label: m.inv_var_since_preset() },
    ...PERIOD_PRESETS,
  ]);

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
    label: m.inv_tab_variance(),
    title: m.inv_var_title(),
    value: f ? signed(f.varianceValue) : null,
    hint: f
      ? f.variancePctOfSales != null
        ? (f.withinTarget ? m.inv_var_hint_within : m.inv_var_hint_above)({
            pct: f.variancePctOfSales.replace('-', '−'),
            target: f.varianceTargetPct,
          })
        : m.inv_var_no_sales()
      : null,
    tone: f && f.withinTarget === false ? 'destructive' : 'default',
  });
  const figures = $derived<Figure[]>([
    {
      id: 'theoretical',
      label: m.inv_var_theoretical_cost(),
      title: m.inv_var_theoretical_title(),
      value: money(f?.theoreticalCost),
    },
    {
      id: 'actual',
      label: m.inv_var_actual_cost(),
      title: m.inv_var_actual_title(),
      value: money(f?.actualCost),
    },
    { id: 'waste', label: m.inv_waste_logged(), value: money(f?.wasteValue) },
    {
      id: 'norecipe',
      label: m.inv_var_no_recipe_sales(),
      value: money(f?.salesWithoutRecipe),
      hint:
        f?.recipeCoveragePct != null ? m.inv_var_sales_covered({ pct: f.recipeCoveragePct }) : null,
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
        hint: m.inv_var_of_used({ amount: formatMoney(c.theoreticalCost, cur) }),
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
      longLabel: m.inv_var_week_of({ day: shortDay(w.weekStart) }),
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

<svelte:head
  ><title>{m.inv_tab_variance()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.variance}
  <InventoryHeader
    page={p}
    {access}
    current="variance"
    title={m.inv_tab_variance()}
    lead={m.inv_var_lead_short()}
  />
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="inventory" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_var_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_off_body_short()
        : m.inv_var_forbidden_body()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-8">
    <InventoryHeader page={p} {access} current="variance" lead={m.inv_var_lead()} />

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
              ? m.inv_var_exact_between({
                  from: shortDay(r.counts[0]!.date),
                  to: shortDay(r.range.to),
                })
              : m.inv_var_exact_on({ day: shortDay(r.range.to) })}
          {:else if r.counts.length}
            {m.inv_var_counts_in_range({ count: r.counts.length })}
          {:else}
            {m.inv_var_no_count()}
          {/if}
        </p>
      {/if}
    </div>

    <SectionView
      state={section}
      noun={m.inv_noun_variance_report()}
      featureLabel={m.inv_title()}
      onRetry={() => report.refetch()}
      retrying={report.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-8">
          <FigureStrip label={m.inv_tab_variance()} loading {lead} {figures} />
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
          <FigureStrip label={m.inv_var_strip({ label })} loading={false} {lead} {figures} />

          {#if !anyData}
            <EmptyState
              icon="inventory"
              align="start"
              title={m.inv_var_empty_title()}
              description={m.inv_var_empty_desc()}
            >
              {#snippet actions()}
                {#if access.startCount}<Button href={`${p.tenant}/inventory/counts`}
                    >{m.inv_go_to_counts()}</Button
                  >{/if}
              {/snippet}
            </EmptyState>
          {:else}
            <div class="grid grid-cols-1 gap-10 lg:grid-cols-2">
              <section aria-labelledby="cat-h" class="flex min-w-0 flex-col gap-3">
                <h2 id="cat-h" class="text-base font-semibold text-foreground">
                  {m.inv_by_category()}
                </h2>
                {#if categories.length}
                  <BarList
                    label={m.inv_var_by_category_label({ label })}
                    items={categories}
                    diverging
                  />
                {:else}
                  <p class="text-sm text-muted-foreground">{m.inv_var_no_category_off()}</p>
                {/if}
              </section>
              <section aria-labelledby="week-h" class="flex min-w-0 flex-col gap-3">
                <h2 id="week-h" class="text-base font-semibold text-foreground">
                  {m.inv_var_by_week()}
                </h2>
                <BarChart
                  label={m.inv_var_by_week_label({ label })}
                  data={weeks}
                  series={[
                    { key: 'theoretical', label: m.inv_var_theoretical(), tone: 2 },
                    { key: 'actual', label: m.inv_actual(), tone: 1 },
                  ]}
                  formatTick={compact}
                />
              </section>
            </div>

            <section aria-labelledby="items-h" class="flex flex-col gap-3">
              <h2 id="items-h" class="text-base font-semibold text-foreground">{m.inv_items()}</h2>
              <div class="overflow-x-auto max-md:hidden">
                <table class="w-full border-collapse text-[0.875rem]">
                  <caption class="sr-only">{m.inv_var_items_caption()}</caption>
                  <thead>
                    <tr class="border-b text-left text-[0.75rem] text-muted-foreground">
                      <th scope="col" class="py-2 pr-3 font-medium">{m.inv_item()}</th>
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-xl:hidden"
                        >{m.inv_var_opening()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-xl:hidden"
                        >{m.inv_var_plus_received()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium"
                        >{m.inv_var_minus_sales()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                        >{m.inv_var_minus_waste()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium max-lg:hidden"
                        >{m.inv_expected()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium"
                        >{m.inv_count_counted()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium"
                        >{m.inv_tab_variance()}</th
                      >
                      <th scope="col" class="py-2 pr-3 text-right font-medium">{m.inv_value()}</th>
                      <th scope="col" class="py-2 font-medium">{m.inv_status()}</th>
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
                                ? ` · ${m.inv_var_archived_in_recipes()}`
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
                              >{m.inv_var_pct_of_usage({
                                pct: it.pctOfUsage.replace('-', '−'),
                              })}</span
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
              <ul class="divide-y border-y md:hidden" aria-label={m.inv_var_by_item()}>
                {#each d.items as it (it.inventoryItemId)}
                  <li class="flex items-start justify-between gap-3 py-3">
                    <span class="flex min-w-0 flex-col gap-1">
                      <span class="truncate text-[0.9375rem] font-medium text-foreground"
                        >{it.name}</span
                      >
                      <span class="text-xs text-muted-foreground tabular-nums"
                        >{m.inv_var_sold({ qty: qty(it.salesBase, it.baseUnit, it.displayUnit) })} · {signedQuantity(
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
                  {m.inv_var_no_recipe_sales()}
                </h2>
                {#if d.figures.recipeCoveragePct != null}
                  <Badge tone={Number(d.figures.recipeCoveragePct) < 80 ? 'warning' : 'neutral'}
                    >{m.inv_var_covered({ pct: d.figures.recipeCoveragePct })}</Badge
                  >
                {/if}
              </div>
              <p class="text-sm text-muted-foreground">
                {m.inv_var_no_recipe_note()}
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
                <p class="text-sm text-muted-foreground">{m.inv_var_every_dish_recipe()}</p>
              {/if}
            </section>

            <details class="group max-w-2xl text-sm text-muted-foreground">
              <summary class="min-h-11 cursor-pointer py-2 font-medium text-foreground"
                >{m.inv_var_how()}</summary
              >
              <div class="flex flex-col gap-2 pb-2">
                <p>{m.inv_var_how_expected()}</p>
                <p>{m.inv_var_how_actual()}</p>
                <p>{m.inv_var_how_band()}</p>
              </div>
            </details>
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}

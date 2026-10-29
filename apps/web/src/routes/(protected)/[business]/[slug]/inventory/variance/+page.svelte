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
    type VarianceItem,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    Cell,
    DataTable,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    ToleranceVerdict,
    cn,
    createDataTable,
    moneyColumn,
    renderSnippet,
    type ColumnDef,
  } from '@ocopus/ui';
  import { BarChart, BarList, type BarListItem } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { businessVertical } from '$lib/i18n/vertical';
  import { inventoryPage } from '$lib/inventory/access';
  import { categoryLabel } from '$lib/inventory/format';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Variance (inventory-brief §5.5, §9.1, D21, D22; UI-4b Report): what
   * should be on the shelf against what the counts found. Defaults to "since
   * the last count" (between the two latest posted counts), the only window
   * where the figures are exact; any range through the period stepper.
   *
   * With no posted count in the range the page is one first-run state that
   * names the cause (never a ₹0 lead over identical bars). Otherwise: the
   * variance as the lead with its target, the expected and actual cost and
   * the write-offs, variance by category (diverging bars) and by week, the
   * item table, then (restaurants) the sales that had no recipe. A shop
   * never reads "recipe": expected use is "what sales and write-offs say".
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const vertical = $derived(businessVertical());
  const recipes = $derived(vertical !== 'retail');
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
  const signed = (v: string | null | undefined) => (v == null ? '—' : signedMoneyLabel(v, cur));
  const f = $derived(r?.figures);
  const leadSub = $derived(
    f
      ? f.variancePctOfSales != null
        ? (f.withinTarget ? m.inv_var_hint_within : m.inv_var_hint_above)({
            pct: f.variancePctOfSales.replace('-', '−'),
            target: f.varianceTargetPct,
          })
        : m.inv_var_no_sales()
      : null,
  );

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
    new Intl.NumberFormat('en-IN', {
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
  // No posted count in the range: nothing to compare, whatever was sold.
  const noCount = $derived(!!r && r.counts.length === 0);

  const columns: ColumnDef<VarianceItem>[] = [
    {
      id: 'name',
      accessorKey: 'name',
      header: m.inv_item(),
      size: 260,
      meta: { primary: true, label: m.inv_item() },
      cell: ({ row }) => renderSnippet(nameCell, row.original),
    },
    {
      id: 'expected',
      accessorFn: (it) => Number(it.expectedBase),
      header: m.inv_expected(),
      meta: { numeric: true, label: m.inv_expected() },
      cell: ({ row }) => renderSnippet(expectedCell, row.original),
    },
    {
      id: 'counted',
      accessorFn: (it) => Number(it.countedBase ?? 0),
      header: m.inv_count_counted(),
      meta: { numeric: true, label: m.inv_count_counted() },
      cell: ({ row }) => renderSnippet(countedCell, row.original),
    },
    {
      id: 'variance',
      accessorFn: (it) => Number(it.varianceBase),
      header: m.inv_tab_variance(),
      meta: { numeric: true, label: m.inv_tab_variance() },
      cell: ({ row }) => renderSnippet(varianceCell, row.original),
    },
    moneyColumn<VarianceItem>({
      id: 'value',
      header: m.inv_value(),
      amount: (it) => it.varianceValue,
      currency: () => cur,
      tone: (it) => (Number(it.varianceValue) < 0 ? 'destructive' : 'default'),
    }),
    {
      id: 'status',
      header: m.inv_status(),
      enableSorting: false,
      meta: { label: m.inv_status(), align: 'end' },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
  ];
  const model = createDataTable<VarianceItem>({
    get data() {
      return r?.items ?? [];
    },
    columns,
    getRowId: (it) => it.inventoryItemId,
    features: { sorting: true, pagination: { pageSizes: [25, 50, 100] } },
    initialState: { pagination: { pageIndex: 0, pageSize: 25 } },
  });
</script>

{#snippet nameCell(it: VarianceItem)}
  <Cell
    strong
    value={it.name}
    sub={`${categoryLabel(it.category)}${it.archived ? ` · ${m.inv_var_archived_in_recipes()}` : ''}`}
  />
{/snippet}

{#snippet expectedCell(it: VarianceItem)}
  <Cell
    numeric
    value={qty(it.expectedBase, it.baseUnit, it.displayUnit)}
    sub={m.inv_ui_var_expected_sub({
      vertical,
      opening: qty(it.openingBase, it.baseUnit, it.displayUnit),
      sold: qty(it.salesBase, it.baseUnit, it.displayUnit),
    })}
  />
{/snippet}

{#snippet countedCell(it: VarianceItem)}
  {#if it.countedBase}
    <Cell numeric value={qty(it.countedBase, it.baseUnit, it.displayUnit)} />
  {:else}
    <Cell numeric quiet value="—" />
  {/if}
{/snippet}

{#snippet varianceCell(it: VarianceItem)}
  <Cell
    numeric
    strong
    value={signedQuantity(it.varianceBase, it.baseUnit, it.displayUnit)}
    sub={it.pctOfUsage ? m.inv_var_pct_of_usage({ pct: it.pctOfUsage.replace('-', '−') }) : null}
  />
{/snippet}

{#snippet statusCell(it: VarianceItem)}
  <ToleranceVerdict verdict={it.status === 'not_counted' ? 'uncounted' : it.status} compact />
{/snippet}

<svelte:head
  ><title>{m.inv_tab_variance()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.variance}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_variance()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="variance" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_var_forbidden_title()}
      forbiddenBody={m.inv_var_forbidden_body()}
    />
  </div>
{:else}
  <div class="flex flex-col gap-10 pb-8">
    <PageHeader title={m.inv_tab_variance()} description={m.inv_ui_var_lead({ vertical })}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="variance" />{/snippet}
    </PageHeader>

    <div class="-mt-4 flex flex-wrap items-center justify-between gap-3">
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
      {#if r && !noCount}
        <p class="text-sm text-muted-foreground">
          {#if r.range.exact}
            {r.counts.length > 1 && r.counts[0]!.date !== r.range.to
              ? m.inv_var_exact_between({
                  from: shortDay(r.counts[0]!.date),
                  to: shortDay(r.range.to),
                })
              : m.inv_var_exact_on({ day: shortDay(r.range.to) })}
          {:else}
            {m.inv_var_counts_in_range({ count: r.counts.length })}
          {/if}
        </p>
      {/if}
    </div>

    {#if report.isError && !r}
      <KpiGrid
        label={m.inv_tab_variance()}
        error={{
          message: 'error' in section ? section.error.message : '',
          onRetry: () => report.refetch(),
          retrying: report.isFetching,
        }}
      />
    {:else if r && (noCount || !anyData)}
      <PageEmpty
        kind="first-run"
        icon="inventory"
        title={noCount ? m.inv_ui_var_no_count_title() : m.inv_var_empty_title()}
        description={noCount
          ? m.inv_ui_var_no_count_body({ vertical })
          : m.inv_ui_var_empty_desc({ vertical })}
        action={access.counts
          ? { label: m.inv_go_to_counts(), href: `${p.tenant}/inventory/counts` }
          : null}
      />
    {:else}
      <div class={cn('flex flex-col gap-10', report.isFetching && 'opacity-70')}>
        <KpiGrid label={m.inv_var_strip({ label })} loading={report.isPending}>
          {#snippet lead()}
            <Kpi
              emphasis="lead"
              label={m.inv_tab_variance()}
              value={f ? signed(f.varianceValue) : null}
              sub={leadSub}
              subTone={f && f.withinTarget === false ? 'destructive' : 'default'}
              tone={f && f.withinTarget === false ? 'destructive' : 'default'}
              loading={report.isPending}
            />
          {/snippet}
          <Kpi
            label={m.inv_ui_var_theoretical({ vertical })}
            amount={f?.theoreticalCost ?? null}
            currency={cur}
            sub={m.inv_ui_var_theoretical_sub({ vertical })}
            loading={report.isPending}
          />
          <Kpi
            label={m.inv_var_actual_cost()}
            amount={f?.actualCost ?? null}
            currency={cur}
            sub={m.inv_ui_var_actual_sub()}
            loading={report.isPending}
          />
          <Kpi
            label={m.inv_ui_waste_total({ vertical })}
            amount={f?.wasteValue ?? null}
            currency={cur}
            quietLine={f && chartNumber(f.wasteValue) === 0
              ? m.inv_ui_var_no_waste({ vertical })
              : null}
            action={f && chartNumber(f.wasteValue) > 0 && access.wastage
              ? {
                  href: `${p.tenant}/inventory/wastage?from=${period.from}&to=${period.to}`,
                  label: m.inv_ui_show_these(),
                }
              : null}
            loading={report.isPending}
          />
          {#if recipes}
            <Kpi
              label={m.inv_var_no_recipe_sales()}
              amount={f?.salesWithoutRecipe ?? null}
              currency={cur}
              sub={f?.recipeCoveragePct != null
                ? m.inv_var_sales_covered({ pct: f.recipeCoveragePct })
                : null}
              subTone={f && Number(f.recipeCoveragePct ?? 100) < 80 ? 'warning' : 'default'}
              quietLine={f && chartNumber(f.salesWithoutRecipe) === 0
                ? m.inv_var_every_dish_recipe()
                : null}
              loading={report.isPending}
            />
          {/if}
        </KpiGrid>

        <div class="grid grid-cols-1 gap-10 xl:grid-cols-2">
          <Section title={m.inv_by_category()}>
            {#if categories.length}
              <BarList
                label={m.inv_var_by_category_label({ label })}
                items={categories}
                diverging
              />
            {:else}
              <p class="text-sm text-muted-foreground">{m.inv_var_no_category_off()}</p>
            {/if}
          </Section>
          <Section title={m.inv_var_by_week()}>
            <BarChart
              label={m.inv_var_by_week_label({ label })}
              data={weeks}
              series={[
                { key: 'theoretical', label: m.inv_ui_var_theoretical({ vertical }), tone: 2 },
                { key: 'actual', label: m.inv_actual(), tone: 1 },
              ]}
              formatTick={compact}
            />
          </Section>
        </div>

        <Section title={m.inv_var_by_item()} count={r?.items.length ?? null}>
          <DataTable
            {model}
            label={m.inv_var_items_caption()}
            status={report.isPending ? 'loading' : 'data'}
            rowHref={(it) => `${p.tenant}/inventory?item=${it.inventoryItemId}`}
            rowLabel={(it) => it.name}
            stickyFirstColumn
          />
        </Section>

        {#if recipes && r && r.noRecipe.length}
          <Section title={m.inv_var_no_recipe_sales()} description={m.inv_var_no_recipe_note()}>
            {#snippet actions()}
              {#if r.figures.recipeCoveragePct != null}
                <Badge tone={Number(r.figures.recipeCoveragePct) < 80 ? 'warning' : 'neutral'}
                  >{m.inv_var_covered({ pct: r.figures.recipeCoveragePct })}</Badge
                >
              {/if}
            {/snippet}
            <ul class="flex flex-col divide-y border-y">
              {#each r.noRecipe as n (n.menuItemId ?? n.name)}
                <li class="flex min-h-14 items-center justify-between gap-3">
                  {#if n.menuItemId && access.editRecipes}
                    <Button
                      variant="ghost"
                      href={`${p.tenant}/menu/items/${n.menuItemId}`}
                      class="-ml-2 px-2 font-normal text-foreground">{n.name}</Button
                    >
                  {:else}
                    <span class="text-sm text-foreground">{n.name}</span>
                  {/if}
                  <Cell numeric amount={n.sales} currency={cur} />
                </li>
              {/each}
            </ul>
          </Section>
        {/if}

        <details class="group max-w-2xl text-sm text-muted-foreground">
          <summary class="min-h-11 cursor-pointer py-2 font-medium text-foreground"
            >{m.inv_var_how()}</summary
          >
          <div class="flex flex-col gap-2 pb-2">
            <p>{m.inv_ui_var_how_expected({ vertical })}</p>
            <p>{m.inv_var_how_actual()}</p>
            <p>{m.inv_ui_var_how_band({ vertical })}</p>
          </div>
        </details>
      </div>
    {/if}
  </div>
{/if}

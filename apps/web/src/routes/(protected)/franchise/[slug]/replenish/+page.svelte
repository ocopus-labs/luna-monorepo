<script lang="ts">
  import {
    fetchBrandOutlets,
    fetchHqReplenishment,
    fetchHqStockHealth,
    hqAdminKeys,
    hqKeys,
    isBrandOwner,
    replenishmentKeys,
    toSectionState,
    type HqReplenishment,
    type HqReplenishmentOutlet,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Cell,
    DataTable,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    countText,
    createDataTable,
    namesText,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { problemLabel, qtyText } from '$lib/inventory/replenishment';
  import {
    PLANS_HREF,
    hqMeta,
    notIncludedText,
    outletOpenable,
    roFirstRun,
    shortOutletName,
  } from '$lib/hq/page';
  import { tenantBase } from '$lib/tenant/paths';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Replenish (RX-47 `hq/replenishment`; UI-4a Report): what each
   * covered outlet needs now and where it comes from (its warehouse or a
   * supplier), from the outlets' own reorder rules. Read-only and
   * quantities only: each outlet's manager confirms its drafts in
   * Inventory › Reorder. Stock health (RX-43) says why there may be no
   * suggestion at all: items out of stock at outlets with no reorder
   * levels, which nothing will suggest.
   */
  type Line = HqReplenishmentOutlet['lines'][number] & { outlet: string };

  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const env = publicEnv();

  const query = createQuery(() => ({
    queryKey: replenishmentKeys.hq(brand?.id ?? '', null),
    queryFn: () => fetchHqReplenishment(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const health = createQuery(() => ({
    queryKey: hqKeys.stockHealth(brand?.id ?? ''),
    queryFn: () => fetchHqStockHealth(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) => d.outlets.length === 0 && d.notCovered.length === 0,
    }),
  );
  const metaParts = $derived(hqMeta(coverage, query.data?.asOf));
  const shortName = (name: string) => (brand ? shortOutletName(name, brand.name) : name);

  /** Out of stock at outlets with no reorder levels: never suggested. */
  const unruled = $derived(
    (health.data?.outlets ?? []).filter((h) => h.rules === 0 && h.outOfStock > 0),
  );
  const unruledItems = $derived(unruled.reduce((s, h) => s + h.outOfStock, 0));
  const anyRules = $derived((health.data?.outlets ?? []).some((h) => h.rules > 0));
  // CQ-25: outlets with par levels and no reorder rule. Their items show low
  // on stock pages, but only a rule makes a suggestion here, so say so and
  // link to the first one HQ can open (its Inventory › Reorder).
  const parOnly = $derived(
    (health.data?.outlets ?? []).filter((h) => h.rules === 0 && h.levels > 0),
  );
  const brandOutlets = createQuery(() => ({
    queryKey: hqAdminKeys.outlets(brand?.id ?? ''),
    queryFn: () => fetchBrandOutlets(client, brand!.id),
    enabled: !!brand && parOnly.length > 0,
    gcTime: 60_000,
  }));
  const setRulesHref = $derived.by(() => {
    if (!brand) return null;
    const ids = new Set(parOnly.map((h) => h.businessId));
    const o = (brandOutlets.data ?? []).find((x) => ids.has(x.id) && outletOpenable(brand.role, x));
    return o ? `${tenantBase(o.type, o.slug)}/inventory/reorder` : null;
  });

  function totals(d: HqReplenishment) {
    const sum = (f: (o: HqReplenishmentOutlet) => number) =>
      d.outlets.reduce((s, o) => s + f(o), 0);
    return {
      need: sum((o) => o.needCount),
      warehouse: sum((o) => o.fromWarehouse),
      supplier: sum((o) => o.fromSupplier),
      problems: sum((o) => o.problemCount),
      at: d.outlets.filter((o) => o.needCount > 0).length,
    };
  }

  const lines = $derived<Line[]>(
    (query.data?.outlets ?? []).flatMap((o) => o.lines.map((l) => ({ ...l, outlet: o.name }))),
  );
  const columns: ColumnDef<Line>[] = [
    textColumn<Line>({
      id: 'item',
      header: m.hq_ro_col_item(),
      value: (l) => l.name,
      sub: (l) => m.inv_ro_on_hand({ qty: qtyText(l.onHand, l.displayUnit) }),
      primary: true,
    }),
    textColumn<Line>({
      id: 'outlet',
      header: m.hq_col_outlet(),
      value: (l) => l.outlet,
    }),
    {
      id: 'from',
      accessorFn: (l) => l.source,
      header: m.hq_ro_col_from(),
      meta: { label: m.hq_ro_col_from() },
      cell: ({ row }) => renderSnippet(fromCell, row.original),
    },
    {
      id: 'suggested',
      accessorFn: (l) => Number(l.suggestedQty),
      header: m.hq_ro_col_suggested(),
      meta: { numeric: true, label: m.hq_ro_col_suggested() },
      cell: ({ row }) => renderSnippet(qtyCell, row.original),
    },
  ];
  const model = createDataTable<Line>({
    get data() {
      return lines;
    },
    columns,
    getRowId: (l) => `${l.outlet}:${l.inventoryItemId}`,
    features: { sorting: true },
  });
</script>

{#snippet fromCell(l: Line)}
  {@const problem = problemLabel(l.problem)}
  <Cell
    value={l.source === 'warehouse'
      ? (l.warehouse?.name ?? m.inv_ro_source_warehouse())
      : (l.supplier?.name ?? m.inv_ro_no_supplier())}
    sub={problem}
    tone={problem ? 'warning' : 'default'}
  />
{/snippet}

{#snippet qtyCell(l: Line)}
  <Cell numeric strong value={qtyText(l.suggestedQty, l.displayUnit)} />
{/snippet}

{#snippet summary(d: HqReplenishment)}
  {@const t = totals(d)}
  <KpiGrid label={m.hq_ro_summary()}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.hq_ro_to_restock()}
        value={countText(t.need)}
        sub={m.hq_ro_to_restock_sub({ count: t.at })}
      >
        <MiniBar
          label={m.hq_ro_by_source()}
          segments={[
            {
              id: 'warehouse',
              label: m.hq_ro_from_warehouse(),
              value: t.warehouse,
              display: countText(t.warehouse),
              tone: 1,
            },
            {
              id: 'supplier',
              label: m.hq_ro_from_supplier(),
              value: t.supplier,
              display: countText(t.supplier),
              tone: 2,
              hatched: true,
            },
          ]}
        />
      </Kpi>
    {/snippet}
    {#if t.problems}
      <Kpi
        label={m.hq_ro_problems()}
        value={countText(t.problems)}
        tone="warning"
        sub={m.hq_ro_problems_sub()}
      />
    {:else}
      <Kpi label={m.hq_ro_problems()} value="0" quietLine={m.hq_ro_problems_none()} />
    {/if}
    {#if health.isPending || health.isError || unruledItems > 0}
      <Kpi
        label={m.hq_ro_out_unruled()}
        value={health.data ? countText(unruledItems) : null}
        loading={health.isPending}
        onRetry={() => void health.refetch()}
        tone="warning"
        sub={unruled.length ? m.hq_ro_out_unruled_sub({ count: unruled.length }) : null}
        action={brand ? { href: `/franchise/${brand.slug}/stock`, label: m.hq_nav_stock() } : null}
      />
    {:else}
      <Kpi label={m.hq_ro_out_unruled()} value="0" quietLine={m.hq_ro_out_unruled_none()} />
    {/if}
  </KpiGrid>
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_replenish(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_replenish()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_ro_title()} description={m.hq_ro_lead()}>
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
      noun={m.hq_ro_noun()}
      onRetry={() => query.refetch()}
      retrying={query.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.hq_ro_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.hq_ro_to_restock()} value="" loading />
            {/snippet}
            <Kpi label={m.hq_ro_problems()} value="" loading />
            <Kpi label={m.hq_ro_out_unruled()} value="" loading />
          </KpiGrid>
          <Section title={m.hq_ro_suggestions()} loading>
            <TableSkeleton
              columns={[
                { label: m.hq_ro_col_item() },
                { label: m.hq_col_outlet() },
                { label: m.hq_ro_col_from() },
                { label: m.hq_ro_col_suggested(), numeric: true },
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
        />
      {/snippet}
      {#snippet data(d)}
        {@const t = totals(d)}
        {@const idle = d.outlets.filter((o) => o.state !== 'off' && o.needCount === 0)}
        {@const off = d.outlets.filter((o) => o.state === 'off')}
        <div class="flex flex-col gap-10" data-testid="hq-replenish">
          {#if d.outlets.length === 0}
            <PageEmpty
              kind="locked"
              level={2}
              title={m.hq_none_covered_title()}
              description={notIncludedText(d.notCovered) ?? undefined}
              action={owner ? { label: m.hq_compare_plans(), href: PLANS_HREF } : null}
            />
          {:else if t.need === 0 && health.data && !anyRules}
            <PageEmpty
              kind="first-run"
              level={2}
              icon="inventory"
              title={m.hq_ro_first_title()}
              {...roFirstRun({
                parOnly: parOnly.length,
                unruledItems,
                unruledOutlets: unruled.length,
                setRulesHref,
                stockHref: `/franchise/${brand.slug}/stock`,
              })}
            />
          {:else}
            {@render summary(d)}
            <Section
              title={m.hq_ro_suggestions()}
              count={lines.length}
              description={m.hq_ro_suggestions_lead()}
            >
              {#if lines.length === 0}
                <PageEmpty kind="filtered" icon="inventory" title={m.hq_ro_none()} />
              {:else}
                <DataTable {model} label={m.hq_ro_suggestions()} stickyFirstColumn />
              {/if}
              {#snippet footnote()}
                {#if idle.length && lines.length}
                  <p>
                    {m.hq_ro_nothing_at({
                      count: idle.length,
                      names: namesText(
                        idle.map((o) => shortName(o.name)),
                        8,
                      ),
                    })}
                  </p>
                {/if}
                {#if off.length}
                  <p class="mt-1">
                    {m.hq_ro_off_at({
                      count: off.length,
                      names: namesText(off.map((o) => shortName(o.name))),
                    })}
                  </p>
                {/if}
                {#each d.outlets.filter((o) => o.truncated) as o (o.businessId)}
                  <p class="mt-1">{m.hq_ro_more_at({ name: o.name })}</p>
                {/each}
                {#if d.notCovered.length}
                  <p class="mt-1" data-testid="hq-not-covered">
                    {notIncludedText(d.notCovered)}
                    {#if owner}
                      <a
                        href={PLANS_HREF}
                        class="font-medium text-primary underline-offset-4 hover:underline"
                        >{m.hq_compare_plans()}</a
                      >
                    {/if}
                  </p>
                {/if}
              {/snippet}
            </Section>
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}

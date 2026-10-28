<script lang="ts">
  import {
    fetchHqStock,
    fetchHqStockHealth,
    hqKeys,
    hqStockByFrom,
    isBrandOwner,
    toPresentedError,
    toSectionState,
    type HqStock,
    type HqStockHealthOutlet,
    type HqStockRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Button,
    DataTable,
    Field,
    FilterBar,
    Input,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    SegmentedControl,
    Switch,
    TableSkeleton,
    countColumn,
    countText,
    createDataTable,
    moneyColumn,
    moneyText,
    namesText,
    textColumn,
    toast,
    type ColumnDef,
    type MiniSegment,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import HqStockView from '$lib/hq/HqStockView.svelte';
  import { PLANS_HREF, hqMeta, notIncludedText, shortOutletName } from '$lib/hq/page';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ stock (RX-37 `hq/stock` + RX-43 `hq/stock-health`; UI-4a Report):
   * the summary leads with the stock value at cost (per currency, each
   * outlet's share as its bar), then what's on the road, what's out of
   * stock and what's below its reorder level. By outlet: value, items and
   * health in one table (health is its own query: if it fails, only its
   * figures say so). Then the item × outlet matrix, keyset pages of 50; the
   * view, the variant split and the search are in the URL. A brand without
   * a brand catalog lists by SKU, since there are no brand styles.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const owner = $derived(!!brand && isBrandOwner(brand.role));
  const client = browserStaffClient();
  const env = publicEnv();
  const PAGE = 50;

  const byParam = $derived(page.url.searchParams.get('by'));
  const by = $derived(hqStockByFrom(byParam));
  const variants = $derived(by === 'style' && page.url.searchParams.get('variants') === '1');
  const q = $derived((page.url.searchParams.get('q') ?? '').trim());
  let searchText = $state(page.url.searchParams.get('q') ?? '');

  const first = createQuery(() => ({
    queryKey: hqKeys.stock(brand?.id ?? '', by, variants, q),
    queryFn: () => fetchHqStock(client, brand!.id, { by, variants, q, limit: PAGE }),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const health = createQuery(() => ({
    queryKey: hqKeys.stockHealth(brand?.id ?? ''),
    queryFn: () => fetchHqStockHealth(client, brand!.id),
    enabled: !!brand,
    gcTime: 60_000,
  }));

  // No brand styles without a brand catalog: list by SKU instead of a dead end.
  const noBrandStyles = $derived(by === 'style' && first.data?.brandCatalog === false);
  $effect(() => {
    if (noBrandStyles && byParam !== 'style') setParams({ by: 'sku', variants: null });
  });

  // Later pages, appended; dropped when the first page changes.
  let more = $state<HqStockRow[]>([]);
  let cursor = $state<string | null>(null);
  let loadingMore = $state(false);
  let generation = 0;
  $effect(() => {
    const d = first.data;
    generation += 1;
    more = [];
    cursor = d?.nextCursor ?? null;
    loadingMore = false;
  });
  const rows = $derived([...(first.data?.rows ?? []), ...more]);
  const section = $derived(
    toSectionState(first, {
      isEmpty: (d) => d.rows.length === 0 && d.outlets.length === 0 && d.notCovered.length === 0,
    }),
  );
  const metaParts = $derived(hqMeta(coverage, first.data?.asOf));

  async function loadMore() {
    if (!brand || !cursor || loadingMore) return;
    const started = generation;
    loadingMore = true;
    try {
      const next = await fetchHqStock(client, brand.id, {
        by,
        variants,
        q,
        after: cursor,
        limit: PAGE,
      });
      if (started !== generation) return;
      more = [...more, ...next.rows];
      cursor = next.nextCursor;
    } catch (e) {
      if (started !== generation) return;
      toast.error(m.hq_stock_more_failed(), { description: toPresentedError(e).message });
    } finally {
      if (started === generation) loadingMore = false;
    }
  }

  function setParams(set: Record<string, string | null>) {
    const next = new URL(page.url);
    for (const [k, v] of Object.entries(set)) {
      if (v === null || v === '') next.searchParams.delete(k);
      else next.searchParams.set(k, v);
    }
    void goto(next, { replaceState: true, keepFocus: true, noScroll: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(value: string) {
    searchText = value;
    clearTimeout(timer);
    timer = setTimeout(() => setParams({ q: value.trim() || null }), 300);
  }

  // ── Summary ───────────────────────────────────────────────────────────
  const shortName = (name: string) => (brand ? shortOutletName(name, brand.name) : name);
  const n = (v: string | number | null | undefined) => Number(v ?? 0);
  const healthRows = $derived(health.data?.outlets ?? []);
  const healthOf = (id: string) => healthRows.find((h) => h.businessId === id) ?? null;
  const withRules = $derived(healthRows.filter((h) => h.rules > 0));
  const outSum = $derived(healthRows.reduce((s, h) => s + h.outOfStock, 0));
  const lowSum = $derived(healthRows.reduce((s, h) => s + h.low, 0));
  const worst = $derived(
    [...healthRows].sort((a, b) => b.outOfStock - a.outOfStock)[0] ?? null,
  );
  const healthError = $derived(
    health.isError
      ? {
          message: m.hq_stock_health_failed(),
          onRetry: () => void health.refetch(),
          retrying: health.isFetching,
        }
      : null,
  );

  function valueSegments(d: HqStock, currency: string): MiniSegment[] {
    const totals = (d.outletTotals ?? [])
      .filter((t) => t.currency === currency && n(t.value) > 0)
      .sort((a, b) => n(b.value) - n(a.value));
    const name = (id: string) => d.outlets.find((o) => o.businessId === id)?.name ?? '';
    const seg = (id: string, label: string, v: number, tone: MiniSegment['tone'], hatched = false) => ({
      id,
      label,
      value: v,
      display: moneyText(v, currency)?.short ?? '',
      tone,
      hatched,
    });
    const tones = [1, 2, 3] as const;
    const rest = totals.slice(3).reduce((s, t) => s + n(t.value), 0);
    return [
      ...totals
        .slice(0, 3)
        .map((t, i) => seg(t.businessId, shortName(name(t.businessId)), n(t.value), tones[i]!)),
      ...(rest > 0 ? [seg('rest', m.hq_cmp_other_outlets(), rest, 'muted', true)] : []),
    ];
  }
  const itemsAt = (d: HqStock, currency: string) =>
    (d.outletTotals ?? []).filter((t) => t.currency === currency);

  // ── By outlet ─────────────────────────────────────────────────────────
  type OutletRow = HqStock['outlets'][number] & {
    items: number | null;
    value: string | null;
    inTransitValue: string | null;
    health: HqStockHealthOutlet | null;
  };
  const outletRows = $derived<OutletRow[]>(
    (first.data?.outlets ?? []).map((o) => {
      const t = first.data?.outletTotals?.find((x) => x.businessId === o.businessId) ?? null;
      return {
        ...o,
        items: t?.items ?? null,
        value: t?.value ?? null,
        inTransitValue: t?.inTransitValue ?? null,
        health: healthOf(o.businessId),
      };
    }),
  );
  const money = $derived(first.data?.money ?? false);
  const healthSub = (o: OutletRow) =>
    o.kind === 'warehouse'
      ? m.hq_kind_warehouse()
      : o.health && o.health.rules === 0 && withRules.length > 0
        ? m.hq_sh_no_rules()
        : null;
  const outletColumns: ColumnDef<OutletRow>[] = [
    textColumn<OutletRow>({
      id: 'name',
      header: m.hq_col_outlet(),
      value: (o) => o.name,
      sub: healthSub,
      primary: true,
    }),
    countColumn<OutletRow>({ id: 'items', header: m.hq_stock_col_items(), count: (o) => o.items }),
    moneyColumn<OutletRow>({
      id: 'value',
      header: m.hq_col_stock_value(),
      amount: (o) => o.value,
      currency: (o) => o.currency,
      sub: (o) =>
        n(o.inTransitValue) > 0
          ? m.hq_stock_cell_transit({
              amount: moneyText(o.inTransitValue, o.currency, { compactFrom: Infinity })?.short ?? '',
            })
          : null,
    }),
    countColumn<OutletRow>({
      id: 'out',
      header: m.hq_sh_col_out(),
      count: (o) => o.health?.outOfStock ?? null,
      tone: (o) => ((o.health?.outOfStock ?? 0) > 0 ? 'destructive' : 'default'),
    }),
    countColumn<OutletRow>({
      id: 'low',
      header: m.hq_sh_col_low(),
      count: (o) => o.health?.low ?? null,
      tone: (o) => ((o.health?.low ?? 0) > 0 ? 'warning' : 'default'),
    }),
    countColumn<OutletRow>({
      id: 'over',
      header: m.hq_sh_col_over(),
      count: (o) => o.health?.over ?? null,
    }),
    countColumn<OutletRow>({
      id: 'coming',
      header: m.hq_sh_col_coming(),
      count: (o) => o.health?.inboundTransfers ?? null,
    }),
  ];
  const outletModel = createDataTable<OutletRow>({
    get data() {
      return outletRows;
    },
    columns: outletColumns,
    getRowId: (o) => o.businessId,
    features: { sorting: true },
    initialState: { sorting: [{ id: 'out', desc: true }] },
    state: {
      // No dead columns: low and over only mean something with reorder levels,
      // health only once it loaded, value only for roles that see money.
      get columnVisibility() {
        const rules = withRules.length > 0;
        const h = !!health.data;
        return { value: money, out: h, low: h && rules, over: h && rules, coming: h };
      },
    },
  });
</script>

{#snippet summary(d: HqStock)}
  {#each money ? (d.byCurrency ?? []) : [null] as c, i (c?.currency ?? i)}
    <KpiGrid
      label={c && (d.byCurrency ?? []).length > 1
        ? m.hq_stock_value_in({ currency: c.currency })
        : m.hq_stock_summary()}
    >
      {#snippet lead()}
        {#if c}
          <Kpi
            emphasis="lead"
            label={m.hq_stock_value()}
            amount={c.value}
            currency={c.currency}
            sub={m.hq_stock_value_sub({
              items: countText(itemsAt(d, c.currency).reduce((s, t) => s + t.items, 0)),
              count: itemsAt(d, c.currency).length,
            })}
          >
            <MiniBar label={m.hq_stock_by_outlet_bar()} segments={valueSegments(d, c.currency)} />
          </Kpi>
        {:else}
          <Kpi
            emphasis="lead"
            label={m.hq_sh_col_out()}
            value={health.data ? countText(outSum) : null}
            loading={health.isPending}
            onRetry={() => void health.refetch()}
            tone={outSum > 0 ? 'destructive' : 'default'}
          />
        {/if}
      {/snippet}
      {#if c}
        {#if n(c.inTransitValue) > 0}
          <Kpi
            label={m.hq_stock_transit_value()}
            amount={c.inTransitValue}
            currency={c.currency}
            sub={m.hq_stock_transit_sub()}
            action={{ href: `/franchise/${brand?.slug}/transfers?state=in_transit`, label: m.hq_stock_open_transfers() }}
          />
        {:else}
          <Kpi label={m.hq_stock_transit_value()} value="0" quietLine={m.hq_stock_transit_none()} />
        {/if}
        {#if health.isPending || health.isError || outSum > 0}
          <Kpi
            label={m.hq_sh_col_out()}
            value={health.data ? countText(outSum) : null}
            loading={health.isPending}
            onRetry={() => void health.refetch()}
            tone="destructive"
            sub={worst && outSum
              ? m.hq_stock_out_sub({
                  count: healthRows.filter((h) => h.outOfStock > 0).length,
                  name: shortName(worst.name),
                })
              : null}
            action={outSum
              ? { href: `/franchise/${brand?.slug}/replenish`, label: m.hq_stock_restock() }
              : null}
          />
        {:else}
          <Kpi label={m.hq_sh_col_out()} value="0" quietLine={m.hq_stock_out_none()} />
        {/if}
      {/if}
      {#if health.data && withRules.length === 0}
        <Kpi label={m.hq_stock_low_label()} value="0" quietLine={m.hq_stock_no_rules_any()} />
      {:else if lowSum > 0}
        <Kpi
          label={m.hq_stock_low_label()}
          value={countText(lowSum)}
          tone="warning"
          sub={m.hq_stock_low_sub({ count: healthRows.filter((h) => h.low > 0).length })}
          action={{ href: `/franchise/${brand?.slug}/replenish`, label: m.hq_stock_restock() }}
        />
      {:else if health.data}
        <Kpi label={m.hq_stock_low_label()} value="0" quietLine={m.hq_stock_low_none()} />
      {/if}
    </KpiGrid>
  {/each}
{/snippet}

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_stock(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_stock()}</title
  ></svelte:head
>

{#if brand}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.hq_stock_title()} description={m.hq_stock_lead()}>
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
      noun={m.hq_noun_stock()}
      onRetry={() => first.refetch()}
      retrying={first.isFetching}
    >
      {#snippet loading()}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.hq_stock_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.hq_stock_value()} value="" loading />
            {/snippet}
            <Kpi label={m.hq_stock_transit_value()} value="" loading />
            <Kpi label={m.hq_sh_col_out()} value="" loading />
            <Kpi label={m.hq_stock_low_label()} value="" loading />
          </KpiGrid>
          <Section title={m.hq_by_outlet()} loading>
            <TableSkeleton
              columns={[
                { label: m.hq_col_outlet() },
                { label: m.hq_stock_col_items(), numeric: true },
                { label: m.hq_col_stock_value(), numeric: true },
                { label: m.hq_sh_col_out(), numeric: true },
                { label: m.hq_sh_col_coming(), numeric: true },
              ]}
              rows={5}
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
        <div class="flex flex-col gap-10" data-testid="hq-stock">
          {#if d.outlets.length === 0}
            <PageEmpty
              kind="locked"
              level={2}
              title={m.hq_none_covered_title()}
              description={notIncludedText(d.notCovered) ?? undefined}
              action={owner ? { label: m.hq_compare_plans(), href: PLANS_HREF } : null}
            />
          {:else if (d.outletTotals ?? []).every((t) => t.items === 0) && rows.length === 0 && !q}
            <PageEmpty
              kind="first-run"
              level={2}
              icon="inventory"
              title={m.hq_stock_first_title()}
              description={m.hq_stock_first_body()}
            />
          {:else}
            {@render summary(d)}

            <Section
              title={m.hq_by_outlet()}
              count={outletRows.length}
              description={health.data && withRules.length === 0
                ? m.hq_stock_outlets_no_rules()
                : m.hq_stock_outlets_lead()}
              error={healthError}
            >
              <div data-testid="hq-stock-health">
                <DataTable model={outletModel} label={m.hq_sh_table()} stickyFirstColumn />
              </div>
              {#snippet footnote()}
                {#if d.notCovered.length}
                  <p data-testid="hq-not-covered">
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

            <Section
              id="items"
              title={m.hq_stock_matrix_title()}
              description={noBrandStyles || (by === 'sku' && d.brandCatalog === false)
                ? m.hq_stock_switched_sku()
                : m.hq_stock_matrix_lead()}
            >
              <FilterBar count={m.hq_stock_rows_more({ shown: countText(rows.length) })}>
                {#snippet search()}
                  <Field.Root class="w-full sm:w-72">
                    <Field.Label class="sr-only">{m.hq_stock_search_label()}</Field.Label>
                    <Input
                      type="search"
                      value={searchText}
                      oninput={(e: Event) =>
                        onSearch((e.currentTarget as HTMLInputElement).value)}
                      placeholder={m.hq_stock_search_placeholder()}
                      maxlength={100}
                    />
                  </Field.Root>
                {/snippet}
                {#snippet filters()}
                  {#if d.brandCatalog}
                    <SegmentedControl
                      value={by}
                      options={[
                        { value: 'style', label: m.hq_stock_by_style() },
                        { value: 'sku', label: m.hq_stock_by_sku() },
                      ]}
                      onValueChange={(v) =>
                        setParams({ by: v === 'sku' ? 'sku' : 'style', variants: null })}
                      aria-label={m.hq_stock_view_label()}
                    />
                  {/if}
                  {#if by === 'style' && d.brandCatalog}
                    <Field.Root orientation="horizontal" class="min-h-11 items-center">
                      <Switch
                        checked={variants}
                        onCheckedChange={(v: boolean) => setParams({ variants: v ? '1' : null })}
                      />
                      <Field.Label>{m.hq_stock_variants()}</Field.Label>
                    </Field.Root>
                  {/if}
                {/snippet}
              </FilterBar>
              {#if rows.length === 0}
                <PageEmpty
                  kind="filtered"
                  title={q ? m.hq_stock_no_match({ q }) : m.hq_stock_empty()}
                  onClear={q ? () => onSearch('') : undefined}
                />
              {:else}
                <HqStockView data={d} {rows} brandName={brand.name} />
                <p class="sr-only" role="status">
                  {m.hq_stock_rows_shown({ count: String(rows.length) })}
                </p>
                {#if cursor}
                  <Button variant="outline" class="self-start" loading={loadingMore} onclick={loadMore}
                    >{m.hq_stock_load_more()}</Button
                  >
                {/if}
              {/if}
            </Section>
          {/if}
        </div>
      {/snippet}
    </SectionView>
  </div>
{/if}

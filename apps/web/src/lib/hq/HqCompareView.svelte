<script lang="ts">
  import type { HqComparison } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import {
    DataTable,
    Kpi,
    KpiGrid,
    MiniBar,
    Section,
    countColumn,
    countText,
    createDataTable,
    deltaText,
    foldRows,
    moneyColumn,
    moneyText,
    namesText,
    renderSnippet,
    textColumn,
    type ColumnDef,
    type DataTableModel,
    type MiniSegment,
  } from '@ocopus/ui';
  import { countingFromTexts, notIncludedText, shortOutletName } from './page';

  /**
   * One HQ comparison (RX-37 `today` and `compare`, UI-4a Overview/Report
   * parts): per currency, a summary (net sales as the lead, with each
   * outlet's share as its bar; bills, average bill and refunds, each against
   * the comparison window) and a row per outlet. Nothing is added across
   * currencies: each currency is its own summary and table. Without revenue
   * visibility (`money` false) only order counts show.
   *
   * Outlets with no sale in the window fold into the table's footnote. The
   * "partial" mark only appears on the outlets whose window differs from the
   * rest (an outlet that joined inside it); a window that is still open for
   * every outlet is said once, in the section description.
   */
  type Currency = HqComparison['currencies'][number];
  type Outlet = Currency['outlets'][number];

  interface Props {
    data: HqComparison;
    /** "vs last Wed at this time" / "vs the previous 7 days": deltas and the change column. */
    vs: string;
    /** The change column's header ("vs last week"). */
    changeHeader: string;
    brandName: string;
    /** The block's test id. */
    testid?: string;
    /** Where an owner compares plans, under the not-included outlets (null: not an owner). */
    plansHref?: string | null;
  }

  let {
    data,
    vs,
    changeHeader,
    brandName,
    testid = 'hq-compare',
    plansHref = null,
  }: Props = $props();
  const multi = $derived(data.currencies.length > 1);
  const allPartial = $derived(data.currencies.every((c) => c.outlets.every((o) => o.partial)));

  const quiet = (o: Outlet) => o.orders === 0 && Number(o.sales?.netSales ?? 0) === 0;
  const pct = (v: number | null | undefined) =>
    v === null || v === undefined
      ? null
      : `${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 }).format(v)}%`;

  /** Each outlet's share of the currency's net sales: the top three, then the rest. */
  function shareSegments(c: Currency): MiniSegment[] {
    const rows = [...c.outlets]
      .filter((o) => Number(o.sales?.netSales ?? 0) > 0)
      .sort((a, b) => Number(b.sales?.netSales ?? 0) - Number(a.sales?.netSales ?? 0));
    const top = rows.slice(0, 3);
    const rest = rows.slice(3).reduce((s, o) => s + Number(o.sales?.netSales ?? 0), 0);
    const seg = (
      id: string,
      label: string,
      v: number,
      tone: MiniSegment['tone'],
      hatched = false,
    ) => ({
      id,
      label,
      value: v,
      display: moneyText(v, c.currency)?.short ?? '',
      tone,
      hatched,
    });
    const tones = [1, 2, 3] as const;
    return [
      ...top.map((o, i) =>
        seg(
          o.businessId,
          shortOutletName(o.name, brandName),
          Number(o.sales?.netSales ?? 0),
          tones[i]!,
        ),
      ),
      ...(rest > 0 ? [seg('rest', m.hq_cmp_other_outlets(), rest, 'muted', true)] : []),
    ];
  }

  function ordersOf(c: Currency) {
    const now = c.outlets.reduce((s, o) => s + o.orders, 0);
    const previous = c.outlets.reduce((s, o) => s + o.ordersChange.previous, 0);
    return { now, previous };
  }

  function changeOf(
    o: Outlet,
  ): { text: string; tone: 'default' | 'success' | 'destructive' } | null {
    const d = data.money
      ? deltaText(o.sales?.netSales, o.change?.netSales.previous, { vs: '' })
      : deltaText(o.orders, o.ordersChange.previous, { vs: '' });
    if (!d) return null;
    return {
      text: d.text.trim(),
      tone: d.tone === 'success' ? 'success' : d.tone === 'destructive' ? 'destructive' : 'default',
    };
  }

  /** The change as a number, for sorting (no basis sorts last). */
  function changeRatio(o: Outlet): number | undefined {
    const [now, before] = data.money
      ? [Number(o.sales?.netSales ?? 0), Number(o.change?.netSales.previous ?? 0)]
      : [o.orders, o.ordersChange.previous];
    return before ? (now - before) / Math.abs(before) : undefined;
  }

  function outletSub(o: Outlet): string | null {
    const parts: string[] = [];
    if (o.partial && !allPartial) parts.push(m.hq_cmp_joined_inside());
    if (o.coverage === 'grace') parts.push(m.hq_badge_grace());
    return parts.join(' · ') || null;
  }

  function columns(c: Currency): ColumnDef<Outlet>[] {
    const name = textColumn<Outlet>({
      id: 'name',
      header: m.hq_col_outlet(),
      value: (o) => o.name,
      sub: outletSub,
      primary: true,
    });
    const change: ColumnDef<Outlet> = {
      id: 'change',
      accessorFn: (o) => changeRatio(o),
      header: changeHeader,
      sortUndefined: 'last',
      meta: { numeric: true, label: changeHeader },
      cell: ({ row }) => renderSnippet(changeCell, row.original),
    };
    if (!data.money) {
      return [
        name,
        countColumn<Outlet>({ id: 'orders', header: m.hq_col_orders(), count: (o) => o.orders }),
        change,
      ];
    }
    return [
      name,
      moneyColumn<Outlet>({
        id: 'net',
        header: m.hq_col_net_sales(),
        amount: (o) => o.sales?.netSales ?? 0,
        currency: () => c.currency,
        sub: (o) => (o.sharePct ? m.hq_cmp_share_sub({ share: pct(o.sharePct) ?? '' }) : null),
      }),
      change,
      countColumn<Outlet>({
        id: 'bills',
        header: m.hq_col_bills(),
        count: (o) => o.sales?.bills ?? 0,
        sub: (o) =>
          o.sales?.bills
            ? m.hq_cmp_avg_sub({
                amount:
                  moneyText(o.sales.averageBill, c.currency, { compactFrom: Infinity })?.short ??
                  '',
              })
            : null,
      }),
      moneyColumn<Outlet>({
        id: 'refunds',
        header: m.hq_col_refunds(),
        amount: (o) => o.sales?.refunds ?? 0,
        currency: () => c.currency,
      }),
    ];
  }

  const splits = $derived(
    new Map(data.currencies.map((c) => [c.currency, foldRows(c.outlets, quiet)] as const)),
  );
  // One table per currency, made once (it keeps its sort across refetches);
  // its rows follow the latest data.
  // A plain cache, read only while rendering: nothing reacts to it changing.
  // eslint-disable-next-line svelte/prefer-svelte-reactivity
  const models = new Map<string, DataTableModel<Outlet>>();
  function modelFor(c: Currency): DataTableModel<Outlet> {
    let model = models.get(c.currency);
    if (!model) {
      const currency = c.currency;
      model = createDataTable<Outlet>({
        get data() {
          return splits.get(currency)?.rows ?? [];
        },
        columns: columns(c),
        getRowId: (o) => o.businessId,
        features: { sorting: true },
        initialState: { sorting: [{ id: data.money ? 'net' : 'orders', desc: true }] },
      });
      models.set(currency, model);
    }
    return model;
  }
</script>

{#snippet changeCell(o: Outlet)}
  {@const ch = changeOf(o)}
  <span
    class={ch?.tone === 'success'
      ? 'text-success'
      : ch?.tone === 'destructive'
        ? 'text-destructive'
        : 'text-muted-foreground'}>{ch?.text ?? '—'}</span
  >
{/snippet}

<div class="flex flex-col gap-10" data-testid={testid}>
  {#each data.currencies as c, ci (c.currency)}
    {@const t = { split: splits.get(c.currency) ?? { rows: [], folded: [] }, model: modelFor(c) }}
    {@const orders = ordersOf(c)}
    <div class="flex flex-col gap-10" data-currency={c.currency}>
      {#if data.money && c.sales}
        <KpiGrid
          label={multi ? m.hq_currency_heading({ currency: c.currency }) : m.hq_cmp_summary()}
        >
          {#snippet lead()}
            <Kpi
              emphasis="lead"
              label={m.hq_kpi_net_sales()}
              amount={c.sales!.netSales}
              currency={c.currency}
              delta={deltaText(c.sales!.netSales, c.change?.netSales.previous, { vs })}
            >
              <MiniBar label={m.hq_cmp_by_outlet()} segments={shareSegments(c)} />
            </Kpi>
          {/snippet}
          {#if c.sales.bills > 0}
            <Kpi
              label={m.hq_kpi_bills()}
              value={countText(c.sales.bills)}
              delta={deltaText(c.sales.bills, c.change?.bills.previous, { vs })}
            />
            <Kpi
              label={m.hq_kpi_average_bill()}
              amount={c.sales.averageBill ?? 0}
              currency={c.currency}
              delta={deltaText(c.sales.averageBill, c.change?.averageBill?.previous, { vs })}
            />
          {:else}
            <Kpi label={m.hq_kpi_bills()} value="0" quietLine={m.hq_cmp_no_bills()} />
          {/if}
          {#if Number(c.sales.refunds) > 0}
            <Kpi
              label={m.hq_col_refunds()}
              amount={c.sales.refunds}
              currency={c.currency}
              delta={deltaText(c.sales.refunds, c.change?.refunds.previous, {
                vs,
                higherIsBetter: false,
              })}
            />
          {:else}
            <Kpi label={m.hq_col_refunds()} value="0" quietLine={m.hq_cmp_no_refunds()} />
          {/if}
        </KpiGrid>
      {:else}
        <KpiGrid
          label={multi ? m.hq_currency_heading({ currency: c.currency }) : m.hq_cmp_summary()}
        >
          {#snippet lead()}
            <Kpi
              emphasis="lead"
              label={m.hq_kpi_orders()}
              value={countText(orders.now)}
              delta={deltaText(orders.now, orders.previous, { vs })}
            />
          {/snippet}
          <Kpi
            label={m.hq_cmp_selling()}
            value={countText(t.split.rows.length)}
            sub={m.hq_cmp_selling_sub({ count: c.outlets.length })}
          />
        </KpiGrid>
      {/if}

      <Section
        title={multi ? m.hq_cmp_outlets_in({ currency: c.currency }) : m.hq_by_outlet()}
        count={t.split.rows.length}
        description={allPartial ? m.hq_cmp_open_window() : undefined}
      >
        {#if t.split.rows.length === 0}
          <p class="text-sm text-muted-foreground">{m.hq_cmp_no_sales_any()}</p>
        {:else}
          <DataTable
            model={t.model}
            label={m.hq_outlets_table({ currency: c.currency })}
            stickyFirstColumn
          />
        {/if}
        {#snippet footnote()}
          {#if t.split.folded.length && t.split.rows.length}
            <p data-testid="{testid}-folded">
              {m.hq_cmp_no_sales({
                count: t.split.folded.length,
                names: namesText(
                  t.split.folded.map((o) => shortOutletName(o.name, brandName)),
                  8,
                ),
              })}
            </p>
          {/if}
          {#if ci === data.currencies.length - 1}
            {#each countingFromTexts(data.countingFrom) as note (note.id)}
              <p class="mt-1" data-testid="hq-counting-from">{note.text}</p>
            {/each}
          {/if}
          {#if ci === data.currencies.length - 1 && data.notCovered.length}
            <p class="mt-1" data-testid="hq-not-covered">
              {notIncludedText(data.notCovered)}
              {#if plansHref}
                <a
                  href={plansHref}
                  class="font-medium text-primary underline-offset-4 hover:underline"
                  >{m.hq_compare_plans()}</a
                >
              {/if}
            </p>
          {/if}
        {/snippet}
      </Section>
    </div>
  {/each}
</div>

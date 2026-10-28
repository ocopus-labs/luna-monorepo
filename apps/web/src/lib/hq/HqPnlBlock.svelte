<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HqPnl, HqPnlCurrency, HqPnlOutlet } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import {
    Cell,
    DataTable,
    Kpi,
    KpiGrid,
    MiniBar,
    Section,
    actionsColumn,
    createDataTable,
    deltaText,
    moneyColumn,
    foldRows,
    moneyText,
    namesText,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { marginText, pnlChange } from '$lib/finance/books/pnl';
  import { outletHref } from './oversight';
  import {
    hasEliminations,
    outletNote,
    outletsIn,
    statementRows,
    type StatementRow,
  } from './pnl-view';

  /**
   * One currency of HQ › Profit and loss (UI-4a): the summary (net profit
   * as the lead, with where revenue went as its bar), the brand statement
   * (sections with their accounts, gross and net profit, the compared
   * period beside it) and the outlets' own totals, each opening its books.
   * The statement has one figure column per meaning, never one per outlet,
   * so it never scrolls sideways; an outlet's own lines are in its books.
   */
  interface Props {
    data: HqPnl;
    currency: HqPnlCurrency;
    /** "vs 1–28 Sept": the compared period, when there is one. */
    vs: string | null;
    period: string;
    /** Under the outlets table: who isn't in it (the page passes it to the last block). */
    notes?: Snippet;
  }

  let { data, currency: c, vs, period, notes }: Props = $props();
  const multi = $derived(data.currencies.length > 1);
  const n = (v: string | number | null | undefined) => Number(v ?? 0);
  const short = (v: string | number) => moneyText(v, c.currency)?.short ?? '';
  const t = $derived(c.consolidated);
  const p = $derived(c.comparison);
  const delta = (cur: string, prev: string | null | undefined, higherIsBetter = true) =>
    vs && prev !== undefined && prev !== null ? deltaText(cur, prev, { vs, higherIsBetter }) : null;

  const segments = $derived.by(() => {
    const revenue = n(t.revenue) + n(t.otherIncome);
    if (revenue <= 0) return [];
    const net = Math.max(0, n(t.netProfit));
    return [
      { id: 'cost', label: m.finance_books_pl_cost_of_sales(), value: n(t.costOfSales), display: short(t.costOfSales), tone: 3 as const, hatched: true },
      { id: 'expenses', label: m.finance_books_pl_expenses(), value: n(t.expenses), display: short(t.expenses), tone: 'warning' as const },
      { id: 'net', label: m.hq_pl_col_net(), value: net, display: short(net), tone: 1 as const },
    ];
  });

  // ── Statement ─────────────────────────────────────────────────────────
  const rows = $derived(statementRows(c));
  const statementColumns: ColumnDef<StatementRow>[] = [
    {
      id: 'account',
      accessorKey: 'label',
      header: m.finance_books_col_account(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_books_col_account() },
      cell: ({ row }) => renderSnippet(accountCell, row.original),
      aggregatedCell: ({ row }) => renderSnippet(accountCell, row.original),
    },
    {
      id: 'moved',
      header: m.hq_pl_col_moved(),
      enableSorting: false,
      meta: { numeric: true, label: m.hq_pl_col_moved() },
      cell: ({ row }) => renderSnippet(movedCell, row.original),
      aggregatedCell: ({ row }) => renderSnippet(movedCell, row.original),
    },
    {
      id: 'brand',
      header: m.hq_pl_col_brand(),
      enableSorting: false,
      meta: { numeric: true, label: m.hq_pl_col_brand() },
      cell: ({ row }) => renderSnippet(brandCell, row.original),
      aggregatedCell: ({ row }) => renderSnippet(brandCell, row.original),
    },
    {
      id: 'previous',
      header: m.hq_pl_col_previous(),
      enableSorting: false,
      meta: { numeric: true, label: m.hq_pl_col_previous() },
      cell: ({ row }) => renderSnippet(previousCell, row.original),
      aggregatedCell: ({ row }) => renderSnippet(previousCell, row.original),
    },
  ];
  const statement = createDataTable<StatementRow>({
    get data() {
      return rows;
    },
    columns: statementColumns,
    getRowId: (r) => r.key,
    getSubRows: (r) => r.subRows,
    features: { expanding: true },
    initialState: { expanded: true },
    state: {
      get columnVisibility() {
        return { moved: hasEliminations(c), previous: !!p };
      },
    },
  });

  // ── By outlet ─────────────────────────────────────────────────────────
  const all = $derived(outletsIn(data, c));
  const split = $derived(
    foldRows(all, (o) => !o.totals || (n(o.totals.revenue) === 0 && n(o.totals.netProfit) === 0)),
  );
  const outlets = $derived(split.rows);
  const anyExpenses = $derived(outlets.some((o) => n(o.totals?.expenses) !== 0));
  const booksHref = (o: HqPnlOutlet) =>
    outletHref(
      o.link,
      `/books/profit-and-loss?${new URLSearchParams({
        from: o.from ?? data.from,
        to: data.to,
        ...(data.compare ? { compare: data.compare } : {}),
      }).toString()}`,
    );
  const money = (id: string, header: string, pick: (o: HqPnlOutlet) => string | null | undefined, sub?: (o: HqPnlOutlet) => string | null) =>
    moneyColumn<HqPnlOutlet>({
      id,
      header,
      amount: (o) => pick(o) ?? null,
      currency: () => c.currency,
      sub,
      tone: id === 'net' ? (o) => (n(pick(o)) < 0 ? 'destructive' : 'default') : undefined,
    });
  const outletColumns: ColumnDef<HqPnlOutlet>[] = [
    textColumn<HqPnlOutlet>({
      id: 'name',
      header: m.hq_col_outlet(),
      value: (o) => o.name,
      sub: (o) => outletNote(data, o),
      primary: true,
    }),
    money('revenue', m.finance_books_pl_revenue(), (o) => o.totals?.revenue),
    money('gross', m.finance_books_pl_gross_profit(), (o) => o.totals?.grossProfit, (o) =>
      o.totals?.grossMarginPct !== null && o.totals?.grossMarginPct !== undefined
        ? marginText(o.totals.grossMarginPct)
        : null,
    ),
    money('expenses', m.finance_books_pl_expenses(), (o) => o.totals?.expenses),
    money('net', m.hq_pl_col_net(), (o) => o.totals?.netProfit),
    actionsColumn<HqPnlOutlet>({
      label: (o) => o.name,
      actions: (o) => {
        const href = booksHref(o);
        return href ? [{ label: m.hq_pl_open_outlet_books(), href, icon: 'books' }] : [];
      },
    }),
  ];
  const byOutlet = createDataTable<HqPnlOutlet>({
    get data() {
      return outlets;
    },
    columns: outletColumns,
    getRowId: (o) => o.businessId,
    features: { sorting: true },
    initialState: { sorting: [{ id: 'revenue', desc: true }] },
    state: {
      get columnVisibility() {
        return { expenses: anyExpenses };
      },
    },
  });
  const linked = $derived(outlets.length > 0 && outlets.every((o) => !!o.link));
</script>

{#snippet accountCell(r: StatementRow)}
  <span
    class={r.kind === 'account' ? 'text-foreground' : 'font-semibold text-foreground'}
    data-row={r.key}>{r.label}</span
  >
{/snippet}

{#snippet movedCell(r: StatementRow)}
  <Cell amount={r.eliminated} currency={c.currency} />
{/snippet}

{#snippet brandCell(r: StatementRow)}
  <span data-consolidated={r.key}>
    <Cell
      amount={r.amount}
      currency={c.currency}
      strong={r.kind !== 'account'}
      showZero={r.kind !== 'account'}
      tone={r.kind === 'result' && n(r.amount) < 0 ? 'destructive' : 'default'}
      sub={r.margin !== undefined ? marginText(r.margin) : null}
    />
  </span>
{/snippet}

{#snippet previousCell(r: StatementRow)}
  {@const ch = r.comparison !== null ? pnlChange(r.amount, r.comparison, r.cost) : null}
  <Cell
    amount={r.comparison ?? 0}
    currency={c.currency}
    sub={ch && n(r.comparison) !== 0 ? ch.text : null}
    tone={ch?.tone === 'success' ? 'success' : ch?.tone === 'destructive' ? 'destructive' : 'default'}
  />
{/snippet}

<div class="flex flex-col gap-10" data-currency={c.currency}>
  <KpiGrid label={multi ? m.hq_pl_block_title_in({ currency: c.currency }) : m.hq_pl_summary()}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={n(t.netProfit) < 0 ? m.finance_books_pl_net_loss() : m.finance_books_pl_net_profit()}
        amount={t.netProfit}
        currency={c.currency}
        tone={n(t.netProfit) < 0 ? 'destructive' : 'default'}
        sub={m.hq_pl_net_sub({ period })}
        delta={delta(t.netProfit, p?.netProfit)}
      >
        {#if segments.length}<MiniBar label={m.hq_pl_where_went()} {segments} />{/if}
      </Kpi>
    {/snippet}
    <Kpi
      label={m.finance_books_pl_revenue()}
      amount={t.revenue}
      currency={c.currency}
      delta={delta(t.revenue, p?.revenue)}
    />
    <Kpi
      label={m.finance_books_pl_gross_profit()}
      amount={t.grossProfit}
      currency={c.currency}
      sub={m.hq_pl_margin_sub({ margin: marginText(t.grossMarginPct) })}
      delta={delta(t.grossProfit, p?.grossProfit)}
    />
    {#if n(t.expenses) !== 0}
      <Kpi
        label={m.finance_books_pl_expenses()}
        amount={t.expenses}
        currency={c.currency}
        delta={delta(t.expenses, p?.expenses, false)}
      />
    {:else}
      <Kpi label={m.finance_books_pl_expenses()} value="0" quietLine={m.hq_pl_no_expenses()} />
    {/if}
  </KpiGrid>

  <Section
    title={multi ? m.hq_pl_statement_in({ currency: c.currency }) : m.hq_pl_statement()}
    description={m.hq_pl_statement_lead()}
  >
    <DataTable
      model={statement}
      label={multi ? m.hq_pl_statement_in({ currency: c.currency }) : m.hq_pl_statement()}
      stickyFirstColumn
    />
    {#snippet footnote()}
      {#if hasEliminations(c)}<p>{m.hq_pl_note()}</p>{/if}
    {/snippet}
  </Section>

  <Section
    title={multi ? m.hq_pl_table_in({ currency: c.currency }) : m.hq_by_outlet()}
    count={outlets.length}
    description={m.hq_pl_by_outlet_lead()}
  >
    <div data-testid="hq-pnl-outlets">
      <DataTable
        model={byOutlet}
        label={multi ? m.hq_pl_table_in({ currency: c.currency }) : m.hq_pl_table()}
        stickyFirstColumn
        rowHref={linked ? (o) => booksHref(o) ?? '' : undefined}
        rowLabel={(o) => m.hq_pl_open_books({ name: o.name })}
      />
    </div>
    {#snippet footnote()}
      {#if split.folded.length}
        <p data-testid="hq-pnl-folded">
          {m.hq_pl_nothing_at({
            count: split.folded.length,
            names: namesText(split.folded.map((o) => o.name)),
          })}
        </p>
      {/if}
      {#if notes}{@render notes()}{/if}
    {/snippet}
  </Section>
</div>

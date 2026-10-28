<script lang="ts">
  import type { Snippet } from 'svelte';
  import {
    formatDateKey,
    type HqBalanceSheet,
    type HqBalanceSheetCurrency,
    type HqBalanceSheetOutlet,
    type HqBalanceSheetRow,
  } from '@ocopus/client-core';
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
    moneyColumn,
    moneyText,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { accountLabel, bsLineLabel, bsSectionLabel, groupLabel } from '$lib/finance/books/labels';
  import { outletHref } from './oversight';

  /**
   * One currency of HQ › Balance sheet (RX-45; UI-4a): the summary (total
   * assets as the lead, with what funds them as its bar, and whether the
   * books balance), the brand statement (sections with their accounts, one
   * figure column) and the outlets' own totals, each opening its books. An
   * outlet's own lines are in its books, so the statement never scrolls
   * sideways (it overflowed even at 1440 as an outlet-per-column matrix).
   */
  interface StmtRow {
    key: string;
    label: string;
    sub: string | null;
    section: boolean;
    amount: string;
    eliminated: string;
    subRows?: StmtRow[];
  }

  interface Props {
    data: HqBalanceSheet;
    currency: HqBalanceSheetCurrency;
    notes?: Snippet;
  }

  let { data, currency: c, notes }: Props = $props();
  const multi = $derived(data.currencies.length > 1);
  const n = (v: string | number | null | undefined) => Number(v ?? 0);
  const short = (v: string | number) => moneyText(v, c.currency)?.short ?? '';
  const t = $derived(c.consolidated);
  const SECTIONS = ['assets', 'liabilities', 'equity'] as const;
  const totalFor = (s: (typeof SECTIONS)[number]) =>
    s === 'assets' ? t.assets : s === 'liabilities' ? t.liabilities : t.equity;

  const rowName = (r: HqBalanceSheetRow) =>
    r.kind === 'account' ? accountLabel({ code: r.code, name: r.name }) : bsLineLabel(r.kind);
  /** The group under the name, unless it only repeats it ("Cash in hand / Cash in hand"). */
  function groupSub(r: HqBalanceSheetRow): string | null {
    const g = groupLabel(r.group);
    return g && g !== rowName(r) && g !== r.name ? g : null;
  }
  const rows = $derived<StmtRow[]>(
    SECTIONS.map((s) => ({
      key: `section:${s}`,
      label: bsSectionLabel(s),
      sub: null,
      section: true,
      amount: totalFor(s),
      eliminated: '0',
      subRows: c.rows
        .filter((r) => r.section === s)
        .map((r) => ({
          key: r.key,
          label: rowName(r),
          sub: groupSub(r),
          section: false,
          amount: r.outletTotal,
          eliminated: r.eliminated,
        })),
    })),
  );
  const merged = $derived(c.rows.some((r) => n(r.eliminated) !== 0));

  const statementColumns: ColumnDef<StmtRow>[] = [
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
      id: 'merged',
      header: m.hq_bs_col_merged(),
      enableSorting: false,
      meta: { numeric: true, label: m.hq_bs_col_merged() },
      cell: ({ row }) => renderSnippet(mergedCell, row.original),
      aggregatedCell: ({ row }) => renderSnippet(mergedCell, row.original),
    },
    {
      id: 'brand',
      header: m.hq_bs_col_brand(),
      enableSorting: false,
      meta: { numeric: true, label: m.hq_bs_col_brand() },
      cell: ({ row }) => renderSnippet(brandCell, row.original),
      aggregatedCell: ({ row }) => renderSnippet(brandCell, row.original),
    },
  ];
  const statement = createDataTable<StmtRow>({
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
        return { merged };
      },
    },
  });

  // ── By outlet ─────────────────────────────────────────────────────────
  const outlets = $derived(
    c.outletIds.flatMap((id) => data.outlets.filter((o) => o.businessId === id)),
  );
  const booksHref = (o: HqBalanceSheetOutlet) =>
    outletHref(
      o.link,
      `/books/balance-sheet?${new URLSearchParams({ asOf: data.asOf }).toString()}`,
    );
  function outletSub(o: HqBalanceSheetOutlet): string | null {
    const parts = [
      o.lockedThrough ? m.hq_pl_closed_through({ date: formatDateKey(o.lockedThrough) }) : null,
      o.totals && !o.totals.balanced ? m.hq_bs_unbalanced() : null,
    ].filter(Boolean);
    return parts.join(' · ') || null;
  }
  const money = (id: string, header: string, pick: (o: HqBalanceSheetOutlet) => string | undefined) =>
    moneyColumn<HqBalanceSheetOutlet>({
      id,
      header,
      amount: (o) => pick(o) ?? null,
      currency: () => c.currency,
    });
  const outletColumns: ColumnDef<HqBalanceSheetOutlet>[] = [
    textColumn<HqBalanceSheetOutlet>({
      id: 'name',
      header: m.hq_col_outlet(),
      value: (o) => o.name,
      sub: outletSub,
      primary: true,
    }),
    money('assets', m.finance_books_bs_assets(), (o) => o.totals?.assets),
    money('liabilities', m.finance_books_bs_liabilities(), (o) => o.totals?.liabilities),
    money('equity', m.finance_books_bs_equity(), (o) => o.totals?.equity),
    actionsColumn<HqBalanceSheetOutlet>({
      label: (o) => o.name,
      actions: (o) => {
        const href = booksHref(o);
        return href ? [{ label: m.hq_pl_open_outlet_books(), href, icon: 'books' }] : [];
      },
    }),
  ];
  const byOutlet = createDataTable<HqBalanceSheetOutlet>({
    get data() {
      return outlets;
    },
    columns: outletColumns,
    getRowId: (o) => o.businessId,
    features: { sorting: true },
    initialState: { sorting: [{ id: 'assets', desc: true }] },
  });
  const linked = $derived(outlets.length > 0 && outlets.every((o) => !!o.link));
  const gap = $derived(n(t.assets) - n(t.liabilitiesAndEquity));
</script>

{#snippet accountCell(r: StmtRow)}
  <span data-row={r.key}>
    <Cell value={r.label} sub={r.sub} strong={r.section} />
  </span>
{/snippet}

{#snippet mergedCell(r: StmtRow)}
  <Cell amount={r.eliminated} currency={c.currency} />
{/snippet}

{#snippet brandCell(r: StmtRow)}
  <Cell amount={r.amount} currency={c.currency} strong={r.section} showZero={r.section} />
{/snippet}

<div class="flex flex-col gap-10" data-currency={c.currency}>
  <KpiGrid label={multi ? m.hq_bs_block_title_in({ currency: c.currency }) : m.hq_bs_summary()}>
    {#snippet lead()}
      <Kpi
        emphasis="lead"
        label={m.finance_books_bs_assets()}
        amount={t.assets}
        currency={c.currency}
        sub={m.hq_bs_assets_sub({ date: formatDateKey(data.asOf) })}
      >
        <MiniBar
          label={m.hq_bs_funded_by()}
          segments={[
            {
              id: 'liabilities',
              label: m.finance_books_bs_liabilities(),
              value: Math.max(0, n(t.liabilities)),
              display: short(t.liabilities),
              tone: 3,
              hatched: true,
            },
            {
              id: 'equity',
              label: m.finance_books_bs_equity(),
              value: Math.max(0, n(t.equity)),
              display: short(t.equity),
              tone: 1,
            },
          ]}
        />
      </Kpi>
    {/snippet}
    <Kpi label={m.finance_books_bs_liabilities()} amount={t.liabilities} currency={c.currency} />
    <Kpi label={m.finance_books_bs_equity()} amount={t.equity} currency={c.currency} />
    {#if t.balanced}
      <Kpi label={m.hq_bs_check()} value="0" quietLine={m.hq_bs_balanced()} />
    {:else}
      <Kpi
        label={m.hq_bs_check()}
        value={m.hq_bs_off_by({ amount: short(Math.abs(gap)) })}
        tone="destructive"
        sub={m.hq_bs_off_sub()}
      />
    {/if}
  </KpiGrid>

  <Section
    title={multi ? m.hq_bs_block_title_in({ currency: c.currency }) : m.hq_bs_block_title()}
    description={m.hq_bs_statement_lead()}
  >
    <div data-brand-identity={t.balanced ? 'balanced' : 'off'}>
      <DataTable
        model={statement}
        label={multi ? m.hq_bs_block_title_in({ currency: c.currency }) : m.hq_bs_block_title()}
        stickyFirstColumn
      />
    </div>
    {#snippet footnote()}
      {#if merged || n(c.interBranchDifference) !== 0}
        <p data-eliminated>
          {m.hq_bs_eliminated({
            eliminated: moneyText(c.eliminated, c.currency, { compactFrom: Infinity })?.short ?? '',
            difference:
              moneyText(c.interBranchDifference, c.currency, { compactFrom: Infinity })?.short ?? '',
          })}
        </p>
      {/if}
    {/snippet}
  </Section>

  <Section
    title={multi ? m.hq_bs_table_in({ currency: c.currency }) : m.hq_by_outlet()}
    count={outlets.length}
    description={m.hq_bs_by_outlet_lead()}
  >
    <DataTable
      model={byOutlet}
      label={multi ? m.hq_bs_table_in({ currency: c.currency }) : m.hq_bs_table()}
      stickyFirstColumn
      rowHref={linked ? (o) => booksHref(o) ?? '' : undefined}
      rowLabel={(o) => m.hq_pl_open_books({ name: o.name })}
    />
    {#snippet footnote()}{#if notes}{@render notes()}{/if}{/snippet}
  </Section>
</div>

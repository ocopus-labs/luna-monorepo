<script lang="ts">
  import {
    booksKeys,
    booksRangeFromParams,
    exportProfitAndLossCsv,
    fetchProfitAndLoss,
    formatDateKey,
    periodLabel,
    pnlCompareFrom,
    toPresentedError,
    PNL_COMPARE_MODES,
    type ProfitAndLossRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    DataTable,
    ErrorState,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Section,
    SegmentedControl,
    TableSkeleton,
    createDataTable,
    deltaText,
    moneyText,
    renderSnippet,
    type ColumnDef,
  } from '@ocopus/ui';
  import { WaterfallChart, type WaterfallStep } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksActions from '$lib/finance/books/BooksActions.svelte';
  import BooksBody from '$lib/finance/books/BooksBody.svelte';
  import BooksGate from '$lib/finance/books/BooksGate.svelte';
  import BooksTabs from '$lib/finance/books/BooksTabs.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { booksMoney, booksMoneyColumn } from '$lib/finance/books/columns';
  import { booksPeriod } from '$lib/finance/books/period';
  import { accountLabel } from '$lib/finance/books/labels';
  import {
    PNL_SECTION_ORDER,
    isCostSection,
    marginText,
    pnlChange,
    pnlCompareLabel,
    pnlSectionLabel,
    pnlSectionTotalLabel,
    type PnlSection,
  } from '$lib/finance/books/pnl';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-30/RX-44 Profit and loss (UI-4c Report): net profit as the lead with
   * where the revenue went as its bar, revenue, gross profit and margin and
   * expenses beside it; a waterfall from sales through returns, cost of
   * goods and expenses to the profit; then the statement (each account
   * opens its ledger for the period), optionally beside the previous
   * period or the same dates last year. One currency; every figure is the
   * server's (the waterfall only splits revenue into sales and returns).
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const range = $derived(
    books.today ? booksRangeFromParams(page.url.searchParams, books.today) : null,
  );
  const compare = $derived(pnlCompareFrom(page.url.searchParams.get('compare')));
  const filters = $derived(
    range && books.currency ? { ...range, currency: books.currency, compare } : null,
  );

  const pl = createQuery(() => ({
    queryKey: booksKeys.profitAndLoss(
      p?.businessId ?? '',
      filters ?? { from: '', to: '', currency: '' },
    ),
    queryFn: () => fetchProfitAndLoss(books.client, p!.businessId, filters!),
    enabled: books.ready && !!filters,
  }));
  const r = $derived(pl.data ?? null);
  const cur = $derived(r?.currency ?? books.currency ?? 'INR');
  const lines = $derived(r ? [...r.income, ...r.expenses] : []);
  const empty = $derived(!!r && lines.length === 0);
  const cmp = $derived(r?.comparison ?? null);
  const exportCsv = $derived(
    filters && p ? () => exportProfitAndLossCsv(books.client, p.businessId, filters) : null,
  );
  const period = $derived(
    range && p ? booksPeriod(() => page.url, range, books.today, p.fyStartMonth) : null,
  );
  const compareOptions = $derived([
    { value: 'none', label: pnlCompareLabel(null) },
    ...PNL_COMPARE_MODES.map((c) => ({ value: c, label: pnlCompareLabel(c) })),
  ]);
  const periodText = (x: { from: string; to: string }) =>
    books.today ? periodLabel(x, books.today) : `${formatDateKey(x.from)} – ${formatDateKey(x.to)}`;
  const vs = $derived(cmp ? m.finance_ui_books_vs({ period: periodText(cmp) }) : null);
  const delta = (cur: number, prev: number | undefined, higherIsBetter = true) =>
    vs && prev !== undefined ? deltaText(cur, prev, { vs, higherIsBetter }) : null;
  const short = (v: number) => moneyText(v, cur)?.short ?? '';
  const lockCovers = $derived(!!r?.lockedThrough && r.lockedThrough >= r.from);
  const statementHref = (accountId: string) =>
    `${p!.tenant}/books/accounts/${accountId}?${new URLSearchParams({
      currency: cur,
      from: r!.from,
      to: r!.to,
    }).toString()}`;

  // ── Summary bar: where the revenue went ────────────────────────────────
  const segments = $derived.by(() => {
    if (!r) return [];
    const t = r.totals;
    if (t.revenue + t.otherIncome <= 0) return [];
    const net = Math.max(0, t.netProfit);
    return [
      {
        id: 'cost',
        label: m.finance_books_pl_cost_of_sales(),
        value: t.costOfSales,
        display: short(t.costOfSales),
        tone: 3 as const,
        hatched: true,
      },
      {
        id: 'expenses',
        label: m.finance_books_pl_expenses(),
        value: t.expenses,
        display: short(t.expenses),
        tone: 'warning' as const,
      },
      {
        id: 'net',
        label: m.finance_books_pl_net_profit(),
        value: net,
        display: short(net),
        tone: 1 as const,
      },
    ].filter((s) => s.value > 0);
  });

  // ── Waterfall: sales → returns → cost of goods → gross → other income → expenses → net
  const waterfall = $derived.by<WaterfallStep[]>(() => {
    if (!r) return [];
    const t = r.totals;
    const revenueRows = r.income.filter((l) => l.section === 'revenue');
    const returns = revenueRows.filter((l) => l.amount < 0).reduce((s, l) => s + l.amount, 0);
    const sales = t.revenue - returns;
    const money = (v: number) => (v < 0 ? `−${short(-v)}` : short(v));
    const steps: WaterfallStep[] = [
      {
        id: 'sales',
        label: m.finance_ui_books_wf_sales(),
        value: sales,
        total: true,
        display: money(sales),
      },
    ];
    if (returns !== 0)
      steps.push({
        id: 'returns',
        label: m.finance_ui_books_wf_returns(),
        value: returns,
        display: money(returns),
      });
    if (t.costOfSales !== 0)
      steps.push({
        id: 'cogs',
        label: m.finance_books_pl_cost_of_sales(),
        value: -t.costOfSales,
        display: money(-t.costOfSales),
      });
    steps.push({
      id: 'gross',
      label: m.finance_books_pl_gross_profit(),
      value: t.grossProfit,
      total: true,
      display: money(t.grossProfit),
    });
    if (t.otherIncome !== 0)
      steps.push({
        id: 'other',
        label: m.finance_books_pl_other_income(),
        value: t.otherIncome,
        display: money(t.otherIncome),
      });
    if (t.expenses !== 0)
      steps.push({
        id: 'expenses',
        label: m.finance_books_pl_expenses(),
        value: -t.expenses,
        display: money(-t.expenses),
      });
    steps.push({
      id: 'net',
      label: t.netProfit < 0 ? m.finance_books_pl_net_loss() : m.finance_books_pl_net_profit(),
      value: t.netProfit,
      total: true,
      display: money(t.netProfit),
    });
    return steps;
  });

  // ── The statement ──────────────────────────────────────────────────────
  type Totals = NonNullable<typeof r>['totals'];
  const totalOf = (s: PnlSection, t: Totals) =>
    s === 'revenue'
      ? t.revenue
      : s === 'cost_of_sales'
        ? t.costOfSales
        : s === 'other_income'
          ? t.otherIncome
          : t.expenses;
  type Row = {
    key: string;
    kind: 'section' | 'account' | 'total' | 'result';
    label: string;
    href: string | null;
    amount: number | null;
    comparison: number | null;
    cost: boolean;
    sub?: string | null;
    code?: string;
  };
  const rows = $derived.by<Row[]>(() => {
    if (!r) return [];
    const out: Row[] = [];
    for (const s of PNL_SECTION_ORDER) {
      const of: ProfitAndLossRow[] = lines.filter((l) => l.section === s);
      if (of.length) {
        out.push({
          key: `s-${s}`,
          kind: 'section',
          label: pnlSectionLabel(s),
          href: null,
          amount: null,
          comparison: null,
          cost: false,
        });
        for (const l of of)
          out.push({
            key: l.account.id,
            kind: 'account',
            code: l.account.code,
            label: accountLabel(l.account),
            href: statementHref(l.account.id),
            amount: l.amount,
            comparison: l.comparison,
            cost: isCostSection(s),
          });
        out.push({
          key: `t-${s}`,
          kind: 'total',
          label: pnlSectionTotalLabel(s),
          href: null,
          amount: totalOf(s, r.totals),
          comparison: cmp ? totalOf(s, cmp) : null,
          cost: isCostSection(s),
        });
      }
      if (s === 'cost_of_sales')
        out.push({
          key: 'gross',
          kind: 'result',
          label: m.finance_books_pl_gross_profit(),
          href: null,
          amount: r.totals.grossProfit,
          comparison: cmp ? cmp.grossProfit : null,
          cost: false,
          sub: m.finance_books_pl_margin_hint({ margin: marginText(r.totals.grossMarginPct) }),
        });
    }
    out.push({
      key: 'net',
      kind: 'result',
      label: r.netProfit < 0 ? m.finance_books_pl_net_loss() : m.finance_books_pl_net_profit(),
      href: null,
      amount: r.netProfit,
      comparison: cmp ? cmp.netProfit : null,
      cost: false,
    });
    return out;
  });
  const signed = (v: number | null) =>
    v === null ? null : v < 0 ? `−${booksMoney(-v, cur)}` : booksMoney(v, cur);
  const columns: ColumnDef<Row>[] = [
    {
      id: 'account',
      header: m.finance_books_col_account(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_books_col_account() },
      cell: ({ row }) => renderSnippet(labelCell, row.original),
    },
    booksMoneyColumn<Row>({
      id: 'amount',
      header: m.finance_books_col_balance(),
      amount: (x) => x.amount,
      currency: () => cur,
      blank: (x) => x.kind === 'section',
      text: (x) => signed(x.amount),
      strong: (x) => x.kind === 'total' || x.kind === 'result',
      tone: (x) => (x.kind === 'result' && (x.amount ?? 0) < 0 ? 'destructive' : 'default'),
      def: { size: 180, header: () => (r ? periodText(r) : m.finance_books_col_balance()) },
    }),
    booksMoneyColumn<Row>({
      id: 'comparison',
      header: m.finance_books_pl_compare_label(),
      amount: (x) => x.comparison,
      currency: () => cur,
      blank: (x) => x.kind === 'section',
      text: (x) => (x.kind === 'section' ? null : signed(x.comparison ?? 0)),
      sub: (x) =>
        x.kind === 'section' || x.amount === null || !x.comparison
          ? null
          : (pnlChange(x.amount, x.comparison, x.cost)?.text ?? null),
      def: { size: 180, header: () => (cmp ? periodText(cmp) : '') },
    }),
  ];
  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (x) => x.key,
    state: {
      get columnVisibility() {
        return { comparison: !!cmp };
      },
    },
  });
</script>

{#snippet labelCell(x: Row)}
  {#if x.kind === 'section'}
    <span class="block pt-3 text-[0.8125rem] font-semibold text-muted-foreground" data-section
      >{x.label}</span
    >
  {:else if x.kind === 'account' && x.href}
    <a
      href={x.href}
      aria-label={m.finance_books_pl_open_ledger({ account: x.label })}
      data-account={x.code}
      class="-my-2 inline-flex min-h-10 items-center py-2 pl-3 text-sm whitespace-normal text-foreground underline-offset-4 hover:underline"
      >{x.label}</a
    >
  {:else}
    <span class="flex flex-col" data-total={x.key}>
      <span
        class={['text-sm text-foreground', x.kind === 'result' ? 'font-semibold' : 'font-medium']}
        >{x.label}</span
      >
      {#if x.sub}<span class="text-xs text-muted-foreground">{x.sub}</span>{/if}
    </span>
  {/if}
{/snippet}

<svelte:head
  ><title
    >{m.finance_books_tab_profit_and_loss()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && books.access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_books_tab_profit_and_loss()}
      description={m.finance_books_pl_lead()}
    >
      {#snippet actions()}
        {#if books.access?.read}
          <BooksActions
            access={books.access}
            overview={books.overview.data}
            currency={books.currency}
            {exportCsv}
            exportName={filters
              ? `profit-and-loss-${filters.currency}-${filters.from}-to-${filters.to}.csv`
              : 'profit-and-loss.csv'}
          />
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if books.access?.read}<BooksTabs
            page={p}
            access={books.access}
            current="profit-and-loss"
          />{/if}
      {/snippet}
    </PageHeader>

    {#if !books.access.read}
      <BooksGate page={p} access={books.access} />
    {:else}
      <BooksBody overview={books.overview} current="profit-and-loss">
        <div class="flex flex-wrap items-center gap-x-6 gap-y-3">
          {#if period}<PeriodStepper {...period} />{/if}
          <div class="flex max-w-full flex-wrap items-center gap-2">
            <span id="pl-compare" class="text-sm text-muted-foreground"
              >{m.finance_books_pl_compare_label()}</span
            >
            <SegmentedControl
              size="touch"
              value={compare ?? 'none'}
              options={compareOptions}
              onValueChange={(v) => setQuery(page.url, { compare: v === 'none' ? null : v })}
              aria-labelledby="pl-compare"
            />
          </div>
        </div>

        {#if pl.isError && !pl.data}
          <ErrorState
            title={m.finance_books_error()}
            message={toPresentedError(pl.error).message}
            onRetry={() => pl.refetch()}
            class="items-start text-left"
          />
        {:else if pl.isPending}
          <div class="flex flex-col gap-10">
            <KpiGrid label={m.finance_ui_books_pl_summary()} loading>
              {#snippet lead()}
                <Kpi emphasis="lead" label={m.finance_books_pl_net_profit()} value="" loading />
              {/snippet}
              <Kpi label={m.finance_books_pl_revenue()} value="" loading />
              <Kpi label={m.finance_books_pl_gross_profit()} value="" loading />
              <Kpi label={m.finance_books_pl_expenses()} value="" loading />
            </KpiGrid>
            <TableSkeleton
              label={m.finance_books_loading()}
              columns={[
                { label: m.finance_books_col_account() },
                { label: m.finance_books_col_balance(), numeric: true },
              ]}
              rows={8}
            />
          </div>
        {:else if r}
          {#if lockCovers && r.lockedThrough}
            <p class="text-sm text-muted-foreground" data-locked>
              <span class="font-medium text-foreground"
                >{r.to <= r.lockedThrough
                  ? m.finance_books_pl_locked_final()
                  : m.finance_books_pl_locked_partly()}</span
              >
              {m.finance_books_pl_locked_body({ date: formatDateKey(r.lockedThrough) })}
            </p>
          {/if}
          {#if empty}
            <PageEmpty kind="filtered" level={2} title={m.finance_books_pl_none()} />
          {:else}
            {@const t = r.totals}
            <div class={['flex flex-col gap-10', pl.isFetching && 'opacity-70']} data-pl>
              <KpiGrid label={m.finance_ui_books_pl_summary()}>
                {#snippet lead()}
                  <Kpi
                    emphasis="lead"
                    label={t.netProfit < 0
                      ? m.finance_books_pl_net_loss()
                      : m.finance_books_pl_net_profit()}
                    amount={t.netProfit}
                    currency={cur}
                    tone={t.netProfit < 0 ? 'destructive' : 'default'}
                    sub={periodText(r)}
                    delta={delta(t.netProfit, cmp?.netProfit)}
                  >
                    {#if segments.length}<MiniBar
                        label={m.finance_ui_books_pl_where_went()}
                        {segments}
                      />{/if}
                  </Kpi>
                {/snippet}
                <Kpi
                  label={m.finance_books_pl_revenue()}
                  amount={t.revenue}
                  currency={cur}
                  delta={delta(t.revenue, cmp?.revenue)}
                />
                <Kpi
                  label={m.finance_books_pl_gross_profit()}
                  amount={t.grossProfit}
                  currency={cur}
                  sub={m.finance_books_pl_margin_hint({ margin: marginText(t.grossMarginPct) })}
                  delta={delta(t.grossProfit, cmp?.grossProfit)}
                />
                {#if t.expenses !== 0}
                  <Kpi
                    label={m.finance_books_pl_expenses()}
                    amount={t.expenses}
                    currency={cur}
                    delta={delta(t.expenses, cmp?.expenses, false)}
                  />
                {:else}
                  <Kpi
                    label={m.finance_books_pl_expenses()}
                    value="0"
                    quietLine={m.finance_ui_books_pl_no_expenses()}
                  />
                {/if}
              </KpiGrid>

              <Section
                title={m.finance_ui_books_pl_how_title()}
                description={m.finance_ui_books_pl_how_lead()}
              >
                <WaterfallChart
                  label={m.finance_ui_books_pl_how_title()}
                  description={m.finance_ui_books_pl_how_lead()}
                  steps={waterfall}
                  scale={{ kind: 'money', currency: cur }}
                  height="h-72"
                />
              </Section>

              <Section
                title={m.finance_books_pl_caption({ period: periodText(r) })}
                description={m.finance_ui_books_pl_statement_lead()}
              >
                <DataTable
                  {model}
                  label={m.finance_books_pl_caption({ period: periodText(r) })}
                  stickyFirstColumn
                  exportFilename={null}
                />
              </Section>
            </div>
          {/if}
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}

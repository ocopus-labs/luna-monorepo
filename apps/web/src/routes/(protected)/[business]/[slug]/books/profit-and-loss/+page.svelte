<script lang="ts">
  import {
    booksKeys,
    booksRangeFromParams,
    exportProfitAndLossCsv,
    fetchProfitAndLoss,
    formatDateKey,
    formatMoney,
    periodLabel,
    pnlCompareFrom,
    signedMoney,
    toPresentedError,
    PNL_COMPARE_MODES,
    type ProfitAndLossRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    ErrorState,
    SegmentedControl,
    Skeleton,
    StatStrip,
    Table,
    cn,
    type Stat,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import BooksRange from '$lib/finance/books/BooksRange.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { accountLabel } from '$lib/finance/books/labels';
  import {
    PNL_SECTION_ORDER,
    headlineMoney,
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
   * RX-30 Profit and loss for a period (business calendar), one currency,
   * from the journal. RX-44: revenue, cost of sales, gross profit and margin,
   * other income, expenses and the net result, optionally beside the
   * previous period or the same dates last year, each head opening its
   * ledger for the period; the period lock is shown when it covers the
   * period. Every figure is the server's.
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

  const compareOptions = $derived([
    { value: 'none', label: pnlCompareLabel(null) },
    ...PNL_COMPARE_MODES.map((c) => ({ value: c, label: pnlCompareLabel(c) })),
  ]);
  function setCompare(v: string) {
    setQuery(page.url, { compare: v === 'none' ? null : v });
  }

  const sectionRows = (s: PnlSection): ProfitAndLossRow[] => lines.filter((l) => l.section === s);
  const totalOf = (s: PnlSection, t: NonNullable<typeof r>['totals']) =>
    s === 'revenue'
      ? t.revenue
      : s === 'cost_of_sales'
        ? t.costOfSales
        : s === 'other_income'
          ? t.otherIncome
          : t.expenses;
  const statementHref = (accountId: string) =>
    `${p!.tenant}/books/accounts/${accountId}?${new URLSearchParams({
      currency: cur,
      from: r!.from,
      to: r!.to,
    }).toString()}`;
  const periodText = (x: { from: string; to: string }) =>
    books.today ? periodLabel(x, books.today) : `${formatDateKey(x.from)} – ${formatDateKey(x.to)}`;

  function stats(): Stat[] {
    if (!r) return [];
    const t = r.totals;
    const c = r.comparison;
    const delta = (a: number, b: number | undefined, cost = false) =>
      c ? pnlChange(a, b ?? null, cost) : null;
    return [
      {
        id: 'revenue',
        label: m.finance_books_pl_revenue(),
        value: headlineMoney(t.revenue, cur),
        delta: delta(t.revenue, c?.revenue),
      },
      {
        id: 'gross',
        label: m.finance_books_pl_gross_profit(),
        value: headlineMoney(t.grossProfit, cur),
        delta: delta(t.grossProfit, c?.grossProfit),
      },
      {
        id: 'margin',
        label: m.finance_books_pl_gross_margin(),
        value: marginText(t.grossMarginPct),
      },
      {
        id: 'net',
        label: t.netProfit < 0 ? m.finance_books_pl_net_loss() : m.finance_books_pl_net_profit(),
        value: headlineMoney(t.netProfit, cur),
        delta: delta(t.netProfit, c?.netProfit),
      },
    ];
  }
  const lockCovers = $derived(!!r?.lockedThrough && r.lockedThrough >= r.from);
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="profit-and-loss"
  title={m.finance_books_tab_profit_and_loss()}
  lead={m.finance_books_pl_lead()}
  currency={books.currency}
  {exportCsv}
  exportName={filters
    ? `profit-and-loss-${filters.currency}-${filters.from}-to-${filters.to}.csv`
    : 'profit-and-loss.csv'}
>
  {#snippet controls()}
    {#if range && p}
      <BooksRange
        from={range.from}
        to={range.to}
        today={books.today}
        fyStartMonth={p.fyStartMonth}
      />
    {/if}
  {/snippet}

  <div class="flex max-w-full flex-wrap items-center gap-2">
    <span id="pl-compare" class="text-sm text-muted-foreground"
      >{m.finance_books_pl_compare_label()}</span
    >
    <SegmentedControl
      value={compare ?? 'none'}
      options={compareOptions}
      onValueChange={setCompare}
      aria-labelledby="pl-compare"
    />
  </div>

  {#if pl.isError && !pl.data}
    <ErrorState
      title={m.finance_books_error()}
      message={toPresentedError(pl.error).message}
      onRetry={() => pl.refetch()}
      class="items-start text-left"
    />
  {:else if pl.isPending}
    <div class="flex flex-col gap-8" aria-busy="true">
      <span class="sr-only">{m.finance_books_loading()}</span>
      <div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {#each [0, 1, 2, 3] as i (i)}
          <div class="flex flex-col gap-2">
            <Skeleton class="h-3 w-20" /><Skeleton class="h-6 w-28" />
          </div>
        {/each}
      </div>
      {#each [4, 3] as n, i (i)}
        <div class="flex flex-col gap-2">
          <Skeleton class="h-4 w-24" />
          <div class="divide-y border-y">
            {#each Array.from({ length: n }, (_, j) => j) as j (j)}
              <div class="flex justify-between py-2.5">
                <Skeleton class="h-4 w-48" /><Skeleton class="h-4 w-24" />
              </div>
            {/each}
          </div>
        </div>
      {/each}
    </div>
  {:else if r}
    {#if lockCovers && r.lockedThrough}
      <div data-locked>
        <Alert
          tone="info"
          title={r.to <= r.lockedThrough
            ? m.finance_books_pl_locked_final()
            : m.finance_books_pl_locked_partly()}
        >
          {m.finance_books_pl_locked_body({ date: formatDateKey(r.lockedThrough) })}
        </Alert>
      </div>
    {/if}
    {#if empty}
      <p class="border-y py-10 text-center text-sm text-muted-foreground">
        {m.finance_books_pl_none()}
      </p>
    {:else}
      <div class="flex max-w-4xl flex-col gap-8" data-pl>
        <StatStrip stats={stats()} />
        <Table.Root
          caption={m.finance_books_pl_caption({ period: periodText(r) })}
          class={cn(pl.isFetching && 'opacity-70')}
        >
          <Table.Header>
            <Table.Row>
              <Table.Head>{m.finance_books_col_account()}</Table.Head>
              <Table.Head numeric>{periodText(r)}</Table.Head>
              {#if cmp}
                <Table.Head numeric data-comparison-head>{periodText(cmp)}</Table.Head>
                <Table.Head numeric class="max-sm:hidden"
                  >{m.finance_books_pl_col_change()}</Table.Head
                >
              {/if}
            </Table.Row>
          </Table.Header>
          {#each PNL_SECTION_ORDER as s (s)}
            {@const rows = sectionRows(s)}
            {#if rows.length > 0}
              <Table.Body class="[&>tr:last-child]:border-b">
                <Table.Row data-section={s}>
                  <Table.Head
                    scope="rowgroup"
                    colspan={cmp ? 4 : 2}
                    class="h-11 pt-5 text-[0.9375rem] font-semibold text-foreground"
                    >{pnlSectionLabel(s)}</Table.Head
                  >
                </Table.Row>
                {#each rows as row (row.account.id)}
                  {@const change = pnlChange(row.amount, row.comparison, isCostSection(s))}
                  <Table.Row data-account={row.account.code}>
                    <Table.Head scope="row" class="text-sm font-normal whitespace-normal">
                      <Button
                        variant="link"
                        href={statementHref(row.account.id)}
                        aria-label={m.finance_books_pl_open_ledger({
                          account: accountLabel(row.account),
                        })}
                        class="h-auto min-h-11 justify-start p-0 text-left whitespace-normal text-foreground"
                        >{accountLabel(row.account)}</Button
                      >
                    </Table.Head>
                    <Table.Cell numeric>{signedMoney(row.amount, cur)}</Table.Cell>
                    {#if cmp}
                      <Table.Cell numeric class="text-muted-foreground"
                        >{signedMoney(row.comparison ?? 0, cur)}</Table.Cell
                      >
                      <Table.Cell
                        numeric
                        class={cn(
                          'max-sm:hidden',
                          change?.tone === 'success' && 'text-success',
                          change?.tone === 'destructive' && 'text-destructive',
                        )}>{change?.text ?? ''}</Table.Cell
                      >
                    {/if}
                  </Table.Row>
                {/each}
                <Table.Row class="font-medium" data-total={s}>
                  <Table.Head scope="row" class="font-medium text-foreground"
                    >{pnlSectionTotalLabel(s)}</Table.Head
                  >
                  <Table.Cell numeric class="font-medium"
                    >{signedMoney(totalOf(s, r.totals), cur)}</Table.Cell
                  >
                  {#if cmp}
                    <Table.Cell numeric class="font-medium text-muted-foreground"
                      >{signedMoney(totalOf(s, cmp), cur)}</Table.Cell
                    >
                    <Table.Cell numeric class="max-sm:hidden"
                      >{pnlChange(totalOf(s, r.totals), totalOf(s, cmp), isCostSection(s))?.text ??
                        ''}</Table.Cell
                    >
                  {/if}
                </Table.Row>
              </Table.Body>
            {/if}
            {#if s === 'cost_of_sales'}
              <Table.Body>
                <Table.Row class="border-t-2 border-foreground/80" data-gross-profit>
                  <Table.Head scope="row" class="font-semibold text-foreground">
                    <span class="block">{m.finance_books_pl_gross_profit()}</span>
                    <span class="block text-xs font-normal text-muted-foreground"
                      >{m.finance_books_pl_margin_hint({
                        margin: marginText(r.totals.grossMarginPct),
                      })}</span
                    >
                  </Table.Head>
                  <Table.Cell numeric class="font-semibold"
                    >{signedMoney(r.totals.grossProfit, cur)}</Table.Cell
                  >
                  {#if cmp}
                    <Table.Cell numeric class="text-muted-foreground">
                      <span class="block">{signedMoney(cmp.grossProfit, cur)}</span>
                      <span class="block text-xs">{marginText(cmp.grossMarginPct)}</span>
                    </Table.Cell>
                    <Table.Cell numeric class="max-sm:hidden"
                      >{pnlChange(r.totals.grossProfit, cmp.grossProfit)?.text ?? ''}</Table.Cell
                    >
                  {/if}
                </Table.Row>
              </Table.Body>
            {/if}
          {/each}
          <tfoot>
            <tr class="border-t-2 border-foreground/80" data-net-profit>
              <th scope="row" class="h-14 text-left text-base font-semibold text-foreground">
                {r.netProfit < 0 ? m.finance_books_pl_net_loss() : m.finance_books_pl_net_profit()}
              </th>
              <td
                class="px-3 text-right text-xl font-semibold whitespace-nowrap text-foreground tabular-nums last:pr-0"
                >{signedMoney(r.netProfit, cur)}</td
              >
              {#if cmp}
                <td class="px-3 text-right whitespace-nowrap text-muted-foreground tabular-nums"
                  >{signedMoney(cmp.netProfit, cur)}</td
                >
                <td class="pl-3 text-right whitespace-nowrap tabular-nums max-sm:hidden"
                  >{pnlChange(r.netProfit, cmp.netProfit)?.text ?? ''}</td
                >
              {/if}
            </tr>
          </tfoot>
        </Table.Root>
      </div>
    {/if}
  {/if}
</BooksShell>

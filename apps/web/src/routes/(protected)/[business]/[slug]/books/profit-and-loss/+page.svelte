<script lang="ts">
  import {
    booksKeys,
    booksRangeFromParams,
    exportProfitAndLossCsv,
    fetchProfitAndLoss,
    formatMoney,
    signedMoney,
    toPresentedError,
    type ProfitAndLossRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { ErrorState, LedgerTable, Skeleton, type LedgerRow } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import BooksRange from '$lib/finance/books/BooksRange.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { accountLabel } from '$lib/finance/books/labels';
  import type { PageProps } from './$types';

  /**
   * RX-30 Profit and loss for a period (business calendar), one currency:
   * income net of returns (sales by rate, delivery charges), the expense
   * heads (expenses by category, discounts, round off; cost of goods sold
   * once RX-29 posts it) and the net result, every figure the server's.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const range = $derived(
    books.today ? booksRangeFromParams(page.url.searchParams, books.today) : null,
  );
  const filters = $derived(range && books.currency ? { ...range, currency: books.currency } : null);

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
  const rows = (list: readonly ProfitAndLossRow[]): LedgerRow[] =>
    list.map((x) => ({
      id: x.account.id,
      label: accountLabel(x.account),
      amount: signedMoney(x.amount, cur),
    }));
  const empty = $derived(!!r && r.income.length === 0 && r.expenses.length === 0);
  const exportCsv = $derived(
    filters && p ? () => exportProfitAndLossCsv(books.client, p.businessId, filters) : null,
  );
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
    {#if empty}
      <p class="border-y py-10 text-center text-sm text-muted-foreground">
        {m.finance_books_pl_none()}
      </p>
    {:else}
      <div class="flex max-w-3xl flex-col gap-10" data-pl>
        <LedgerTable
          caption={m.finance_books_pl_income()}
          rows={rows(r.income)}
          columns={{ label: m.finance_books_col_account(), amount: m.finance_books_col_amount() }}
          total={{
            label: m.finance_books_pl_total_income(),
            amount: formatMoney(r.totalIncome, cur),
          }}
          class="[&_caption]:text-base [&_caption]:font-semibold [&_caption]:text-foreground"
        />
        <LedgerTable
          caption={m.finance_books_pl_expenses()}
          rows={rows(r.expenses)}
          columns={{ label: m.finance_books_col_account(), amount: m.finance_books_col_amount() }}
          total={{
            label: m.finance_books_pl_total_expenses(),
            amount: formatMoney(r.totalExpenses, cur),
          }}
          class="[&_caption]:text-base [&_caption]:font-semibold [&_caption]:text-foreground"
        />
        <div
          class="flex items-baseline justify-between gap-6 border-t-2 border-foreground/80 pt-3"
          data-net-profit
        >
          <span class="text-base font-semibold text-foreground">
            {r.netProfit < 0 ? m.finance_books_pl_net_loss() : m.finance_books_pl_net_profit()}
          </span>
          <span class="text-xl font-semibold text-foreground tabular-nums"
            >{signedMoney(r.netProfit, cur)}</span
          >
        </div>
      </div>
    {/if}
  {/if}
</BooksShell>

<script lang="ts">
  import {
    booksAsOfFromParams,
    booksKeys,
    exportBalanceSheetCsv,
    fetchBalanceSheet,
    formatDateKey,
    formatMoney,
    isDateKey,
    toPresentedError,
    type BalanceSheetLine,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, DateStepper, ErrorState, Skeleton, Table, cn } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import {
    accountLabel,
    balanceCheckLabel,
    bsLineLabel,
    bsSectionLabel,
    groupLabel,
  } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-45 Balance sheet: assets, liabilities and equity from the journal as
   * at the end of a day (business calendar), one currency, with an optional
   * comparison date. Equity carries this financial year's profit (the P&L
   * from the year's first day) and the profit brought forward. Each head
   * opens its ledger; the checks compare Stock in hand with the stock
   * ledger, and Debtors / Creditors with Receivables / Payables.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const asOf = $derived(books.today ? booksAsOfFromParams(page.url.searchParams, books.today) : '');
  const compareAsOf = $derived.by(() => {
    const c = page.url.searchParams.get('compare');
    return c && isDateKey(c) && c <= books.today ? c : null;
  });

  const bs = createQuery(() => ({
    queryKey: booksKeys.balanceSheet(p?.businessId ?? '', {
      asOf,
      currency: books.currency ?? '',
      compareAsOf,
    }),
    queryFn: () =>
      fetchBalanceSheet(books.client, p!.businessId, {
        asOf,
        currency: books.currency!,
        compareAsOf,
      }),
    enabled: books.ready && !!asOf,
  }));
  const s = $derived(bs.data ?? null);
  const cur = $derived(s?.currency ?? books.currency ?? 'INR');
  const money = (n: number | null | undefined) => (n == null ? '' : formatMoney(n, cur));
  const exportCsv = $derived(
    p && asOf && books.currency
      ? () =>
          exportBalanceSheetCsv(books.client, p.businessId, {
            asOf,
            currency: books.currency!,
            compareAsOf,
          })
      : null,
  );
  const statementHref = (l: BalanceSheetLine) =>
    l.account && p && s
      ? `${p.tenant}/books/accounts/${l.account.id}?${new URLSearchParams({
          currency: cur,
          from: s.yearStart,
          to: s.asOf,
        }).toString()}`
      : null;
  const lineName = (l: BalanceSheetLine) =>
    l.account ? accountLabel(l.account) : bsLineLabel(l.kind);
  const lastYearEnd = $derived(asOf ? `${Number(asOf.slice(0, 4)) - 1}${asOf.slice(4)}` : '');
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="balance-sheet"
  title={m.finance_books_tab_balance_sheet()}
  lead={m.finance_books_bs_lead()}
  currency={books.currency}
  {exportCsv}
  exportName={`balance-sheet-${cur}-${asOf}.csv`}
>
  {#snippet controls()}
    {#if asOf}
      <div class="flex items-center gap-2" role="group" aria-labelledby="bs-as-of">
        <span id="bs-as-of" class="text-sm text-muted-foreground">{m.finance_books_as_of()}</span>
        <DateStepper
          value={asOf}
          today={books.today}
          max={books.today}
          format={(k) => formatDateKey(k)}
          onchange={(k) => setQuery(page.url, { asOf: k === books.today ? null : k })}
        />
      </div>
      <Button
        variant={compareAsOf ? 'secondary' : 'outline'}
        size="sm"
        aria-pressed={!!compareAsOf}
        onclick={() => setQuery(page.url, { compare: compareAsOf ? null : lastYearEnd })}
        >{compareAsOf
          ? m.finance_books_bs_compare_off({ date: formatDateKey(compareAsOf) })
          : m.finance_books_bs_compare_last_year()}</Button
      >
    {/if}
  {/snippet}

  {#if bs.isError && !bs.data}
    <ErrorState
      title={m.finance_books_error()}
      message={toPresentedError(bs.error).message}
      onRetry={() => bs.refetch()}
      class="items-start text-left"
    />
  {:else if bs.isPending}
    <div aria-busy="true">
      <span class="sr-only">{m.finance_books_loading()}</span>
      <div class="divide-y border-y">
        {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-28" />
          </div>
        {/each}
      </div>
    </div>
  {:else if s}
    <div data-balanced={s.totals.balanced ? 'yes' : 'no'}>
      <Alert
        tone={s.totals.balanced ? 'success' : 'destructive'}
        title={s.totals.balanced
          ? m.finance_books_bs_balanced()
          : m.finance_books_bs_not_balanced()}
      >
        <span class="tabular-nums"
          >{m.finance_books_bs_identity({
            assets: money(s.totals.assets),
            le: money(s.totals.liabilitiesAndEquity),
            date: formatDateKey(s.asOf),
          })}</span
        >
      </Alert>
    </div>
    {#if s.pending > 0}
      <p class="text-sm text-muted-foreground">
        {m.finance_books_bs_pending({ count: s.pending })}
      </p>
    {/if}

    {#each s.sections as sec (sec.section)}
      <Table.Root
        caption={bsSectionLabel(sec.section)}
        class={cn(bs.isFetching && 'opacity-70')}
        data-bs-section={sec.section}
      >
        <Table.Header>
          <Table.Row>
            <Table.Head>{bsSectionLabel(sec.section)}</Table.Head>
            <Table.Head numeric>{formatDateKey(s.asOf)}</Table.Head>
            {#if s.compareAsOf}
              <Table.Head numeric class="max-sm:hidden">{formatDateKey(s.compareAsOf)}</Table.Head>
            {/if}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each sec.groups as g (g.group)}
            <Table.Row>
              <Table.Cell
                class="pt-5 text-xs font-medium tracking-wide text-muted-foreground uppercase"
                >{groupLabel(g.group)}</Table.Cell
              >
              <Table.Cell numeric class="pt-5 text-muted-foreground">{money(g.total)}</Table.Cell>
              {#if s.compareAsOf}
                <Table.Cell numeric class="pt-5 text-muted-foreground max-sm:hidden"
                  >{money(g.comparison)}</Table.Cell
                >
              {/if}
            </Table.Row>
            {#each g.lines as l (l.account?.id ?? l.kind)}
              {@const href = statementHref(l)}
              <Table.Row>
                <Table.Cell class="pl-4">
                  {#if href}
                    <Button
                      variant="link"
                      {href}
                      class="h-auto min-h-11 justify-start p-0 text-left whitespace-normal text-foreground"
                      >{lineName(l)}</Button
                    >
                  {:else}
                    <span class="text-foreground">{lineName(l)}</span>
                  {/if}
                </Table.Cell>
                <Table.Cell numeric>{money(l.amount)}</Table.Cell>
                {#if s.compareAsOf}
                  <Table.Cell numeric class="max-sm:hidden">{money(l.comparison)}</Table.Cell>
                {/if}
              </Table.Row>
            {/each}
          {/each}
        </Table.Body>
        <tfoot>
          <tr class="border-t-2 border-foreground/80">
            <th scope="row" class="h-12 text-left font-semibold text-foreground"
              >{m.finance_books_bs_total({ section: bsSectionLabel(sec.section) })}</th
            >
            <td
              class="pl-3 text-right font-semibold whitespace-nowrap text-foreground tabular-nums"
              data-section-total>{money(sec.total)}</td
            >
            {#if s.compareAsOf}
              <td
                class="pl-3 text-right whitespace-nowrap text-muted-foreground tabular-nums max-sm:hidden"
                >{money(sec.comparison)}</td
              >
            {/if}
          </tr>
        </tfoot>
      </Table.Root>
    {/each}

    {#if s.checks.length}
      <section class="flex flex-col gap-2" aria-labelledby="bs-checks">
        <h2 id="bs-checks" class="text-base font-semibold text-foreground">
          {m.finance_books_bs_checks()}
        </h2>
        <ul class="divide-y border-y" data-bs-checks>
          {#each s.checks as c (c.key)}
            <li class="flex flex-wrap items-baseline justify-between gap-2 py-3 text-sm">
              <span class="text-foreground">{balanceCheckLabel(c.key)}</span>
              <span
                class={cn(
                  'tabular-nums',
                  c.matches ? 'text-success' : 'text-warning-soft-foreground',
                )}
                data-check={c.key}
                data-matches={c.matches ? 'yes' : 'no'}
                >{c.matches
                  ? m.finance_books_bs_check_ok({ amount: money(c.books) })
                  : m.finance_books_bs_check_off({
                      books: money(c.books),
                      source: money(c.source),
                    })}</span
              >
            </li>
          {/each}
        </ul>
        <p class="text-xs text-muted-foreground">{m.finance_books_bs_checks_note()}</p>
      </section>
    {/if}
  {/if}
</BooksShell>

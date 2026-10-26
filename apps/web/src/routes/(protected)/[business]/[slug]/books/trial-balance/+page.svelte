<script lang="ts">
  import {
    booksAsOfFromParams,
    booksKeys,
    exportTrialBalanceCsv,
    fetchTrialBalance,
    formatDateKey,
    formatMoney,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, DateStepper, ErrorState, Skeleton, Table, cn } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { ACCOUNT_TYPES, accountLabel, accountTypeLabel } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-30 Trial balance: every head's closing balance as of a day (business
   * calendar), on its debit or credit side, one currency, with the totals
   * and the server's check that they are equal ("Balanced"). Every entry is
   * balanced by a database constraint, so a mismatch would be a fault, said
   * plainly.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const asOf = $derived(books.today ? booksAsOfFromParams(page.url.searchParams, books.today) : '');

  const tb = createQuery(() => ({
    queryKey: booksKeys.trialBalance(p?.businessId ?? '', asOf, books.currency ?? ''),
    queryFn: () => fetchTrialBalance(books.client, p!.businessId, asOf, books.currency!),
    enabled: books.ready && !!asOf,
  }));
  const t = $derived(tb.data ?? null);
  const cur = $derived(t?.currency ?? books.currency ?? 'INR');
  const amount = (n: number) => (n ? formatMoney(n, cur) : '');
  const ordered = $derived(
    t ? ACCOUNT_TYPES.flatMap((type) => t.rows.filter((r) => r.account.type === type)) : [],
  );
  const dayLabel = (key: string) => formatDateKey(key);
  const exportCsv = $derived(
    p && asOf && books.currency
      ? () => exportTrialBalanceCsv(books.client, p.businessId, asOf, books.currency!)
      : null,
  );
  const statementHref = (id: string) =>
    `${p!.tenant}/books/accounts/${id}?currency=${encodeURIComponent(cur)}`;
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="trial-balance"
  title={m.finance_books_tab_trial_balance()}
  lead={m.finance_books_trial_balance_lead()}
  currency={books.currency}
  {exportCsv}
  exportName={`trial-balance-${cur}-${asOf}.csv`}
>
  {#snippet controls()}
    {#if asOf}
      <div class="flex items-center gap-2" role="group" aria-labelledby="tb-as-of">
        <span id="tb-as-of" class="text-sm text-muted-foreground">{m.finance_books_as_of()}</span>
        <DateStepper
          value={asOf}
          today={books.today}
          max={books.today}
          format={dayLabel}
          onchange={(k) => setQuery(page.url, { asOf: k === books.today ? null : k })}
        />
      </div>
    {/if}
  {/snippet}

  {#if tb.isError && !tb.data}
    <ErrorState
      title={m.finance_books_error()}
      message={toPresentedError(tb.error).message}
      onRetry={() => tb.refetch()}
      class="items-start text-left"
    />
  {:else if tb.isPending}
    <div aria-busy="true">
      <span class="sr-only">{m.finance_books_loading()}</span>
      <div class="divide-y border-y">
        {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="h-4 w-48" /><Skeleton class="ml-auto h-4 w-24" /><Skeleton
              class="h-4 w-24"
            />
          </div>
        {/each}
      </div>
    </div>
  {:else if t}
    <div data-balanced={t.balanced ? 'yes' : 'no'}>
      <Alert
        tone={t.balanced ? 'success' : 'destructive'}
        title={t.balanced ? m.finance_books_balanced() : m.finance_books_not_balanced()}
      >
        <span class="tabular-nums"
          >{m.finance_books_balanced_detail({
            debit: formatMoney(t.totalDebit, cur),
            credit: formatMoney(t.totalCredit, cur),
            date: formatDateKey(t.asOf),
          })}</span
        >
      </Alert>
    </div>

    {#if t.rows.length === 0}
      <p class="border-y py-10 text-center text-sm text-muted-foreground">
        {m.finance_books_trial_balance_none()}
      </p>
    {:else}
      <Table.Root
        caption={m.finance_books_trial_balance_caption({ date: formatDateKey(t.asOf) })}
        class={cn(tb.isFetching && 'opacity-70')}
        data-trial-balance
      >
        <Table.Header>
          <Table.Row>
            <Table.Head>{m.finance_books_col_account()}</Table.Head>
            <Table.Head class="max-md:hidden">{m.finance_books_col_type()}</Table.Head>
            <Table.Head numeric>{m.finance_books_col_debit()}</Table.Head>
            <Table.Head numeric>{m.finance_books_col_credit()}</Table.Head>
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {#each ordered as r (r.account.id)}
            <Table.Row>
              <Table.Cell>
                <Button
                  variant="link"
                  href={statementHref(r.account.id)}
                  class="h-auto min-h-11 justify-start p-0 text-left whitespace-normal text-foreground"
                  >{accountLabel(r.account)}</Button
                >
              </Table.Cell>
              <Table.Cell class="text-muted-foreground max-md:hidden"
                >{accountTypeLabel(r.account.type)}</Table.Cell
              >
              <Table.Cell numeric>{amount(r.closingDebit)}</Table.Cell>
              <Table.Cell numeric>{amount(r.closingCredit)}</Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
        <tfoot>
          <tr class="border-t-2 border-foreground/80">
            <th scope="row" class="h-12 text-left font-semibold text-foreground"
              >{m.finance_books_total()}</th
            >
            <td class="max-md:hidden"></td>
            <td
              class="px-3 text-right font-semibold whitespace-nowrap text-foreground tabular-nums"
              data-total-debit>{formatMoney(t.totalDebit, cur)}</td
            >
            <td
              class="pl-3 text-right font-semibold whitespace-nowrap text-foreground tabular-nums"
              data-total-credit>{formatMoney(t.totalCredit, cur)}</td
            >
          </tr>
        </tfoot>
      </Table.Root>
    {/if}
  {/if}
</BooksShell>

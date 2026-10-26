<script lang="ts">
  import {
    booksKeys,
    fetchLedgerAccounts,
    fetchTrialBalance,
    formatMoney,
    toPresentedError,
    type LedgerAccount,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Button, ErrorState, Skeleton, Table } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import {
    ACCOUNT_TYPES,
    accountLabel,
    accountTypeLabel,
    groupLabel,
  } from '$lib/finance/books/labels';
  import type { PageProps } from './$types';

  /**
   * RX-30 Accounts: the chart of accounts by type (assets, liabilities,
   * income, expenses), each head with its balance today from the trial
   * balance (the server's figure, debit or credit side), linking to its
   * statement. Heads with no entries yet show a dash.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);

  const accounts = createQuery(() => ({
    queryKey: booksKeys.accounts(p?.businessId ?? ''),
    queryFn: () => fetchLedgerAccounts(books.client, p!.businessId),
    enabled: books.ready,
  }));
  const tb = createQuery(() => ({
    queryKey: booksKeys.trialBalance(p?.businessId ?? '', books.today, books.currency ?? ''),
    queryFn: () => fetchTrialBalance(books.client, p!.businessId, books.today, books.currency!),
    enabled: books.ready,
  }));
  const balances = $derived(new Map((tb.data?.rows ?? []).map((r) => [r.account.id, r])));
  const groups = $derived(
    ACCOUNT_TYPES.map((type) => ({
      type,
      rows: (accounts.data ?? [])
        .filter((a) => a.type === type)
        .sort((a, b) => accountLabel(a).localeCompare(accountLabel(b))),
    })).filter((g) => g.rows.length > 0),
  );
  const cur = $derived(books.currency ?? 'INR');
  function balance(a: LedgerAccount): string {
    const r = balances.get(a.id);
    if (!r) return '—';
    if (r.closingDebit > 0)
      return m.finance_books_balance_dr({ amount: formatMoney(r.closingDebit, cur) });
    if (r.closingCredit > 0)
      return m.finance_books_balance_cr({ amount: formatMoney(r.closingCredit, cur) });
    return formatMoney(0, cur);
  }
  const statementHref = (a: LedgerAccount) => {
    const c = page.url.searchParams.get('currency');
    return `${p!.tenant}/books/accounts/${a.id}${c ? `?currency=${encodeURIComponent(c)}` : ''}`;
  };
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="accounts"
  title={m.finance_books_tab_accounts()}
  lead={m.finance_books_accounts_lead()}
  currency={books.currency}
>
  {#if accounts.isError && !accounts.data}
    <ErrorState
      title={m.finance_books_error()}
      message={toPresentedError(accounts.error).message}
      onRetry={() => accounts.refetch()}
      class="items-start text-left"
    />
  {:else if accounts.isPending}
    <div aria-busy="true">
      <span class="sr-only">{m.finance_books_loading()}</span>
      <div class="divide-y border-y">
        {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="h-4 w-48" /><Skeleton class="h-4 w-28 max-md:hidden" /><Skeleton
              class="ml-auto h-4 w-24"
            />
          </div>
        {/each}
      </div>
    </div>
  {:else}
    <div class="flex flex-col gap-8">
      {#each groups as g (g.type)}
        <section class="flex flex-col gap-2" aria-labelledby={`acct-${g.type}`}>
          <h2 id={`acct-${g.type}`} class="text-base font-semibold text-foreground">
            {accountTypeLabel(g.type)}
          </h2>
          <Table.Root label={accountTypeLabel(g.type)} rowNavigation data-accounts={g.type}>
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.finance_books_col_account()}</Table.Head>
                <Table.Head class="max-md:hidden">{m.finance_books_col_group()}</Table.Head>
                <Table.Head numeric>{m.finance_books_col_balance_today()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each g.rows as a (a.id)}
                <Table.Row interactive>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={statementHref(a)}
                      data-row-primary
                      class="h-auto min-h-11 p-0 text-left font-medium whitespace-normal text-foreground"
                      >{accountLabel(a)}</Button
                    >
                  </Table.Cell>
                  <Table.Cell class="text-muted-foreground max-md:hidden"
                    >{groupLabel(a.group)}</Table.Cell
                  >
                  <Table.Cell numeric class={balances.has(a.id) ? '' : 'text-muted-foreground'}
                    >{tb.isPending ? '' : balance(a)}</Table.Cell
                  >
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        </section>
      {/each}
    </div>
  {/if}
</BooksShell>

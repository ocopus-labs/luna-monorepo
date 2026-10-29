<script lang="ts">
  import {
    booksKeys,
    fetchLedgerAccounts,
    fetchTrialBalance,
    toPresentedError,
    type LedgerAccount,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    DataTable,
    ErrorState,
    PageHeader,
    Section,
    TableSkeleton,
    createDataTable,
    textColumn,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksActions from '$lib/finance/books/BooksActions.svelte';
  import BooksBody from '$lib/finance/books/BooksBody.svelte';
  import BooksGate from '$lib/finance/books/BooksGate.svelte';
  import BooksTabs from '$lib/finance/books/BooksTabs.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { booksMoney, booksMoneyColumn } from '$lib/finance/books/columns';
  import {
    ACCOUNT_TYPES,
    accountLabel,
    accountTypeLabel,
    groupLabel,
    type AccountType,
  } from '$lib/finance/books/labels';
  import type { PageProps } from './$types';

  /**
   * RX-30 Accounts (UI-4c List): the chart of accounts by type (assets,
   * liabilities, equity, income, expenses), each with its balance today
   * from the trial balance (the server's figure, debit or credit side).
   * Each row opens the account's statement. The group shows only where it
   * says more than the account's own name.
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
  const cur = $derived(books.currency ?? 'INR');

  function balanceText(a: LedgerAccount): string | null {
    const r = balances.get(a.id);
    if (!r) return null;
    if (r.closingDebit > 0)
      return m.finance_books_balance_dr({ amount: booksMoney(r.closingDebit, cur) ?? '' });
    if (r.closingCredit > 0)
      return m.finance_books_balance_cr({ amount: booksMoney(r.closingCredit, cur) ?? '' });
    return null;
  }
  const groupSub = (a: LedgerAccount) => {
    const g = groupLabel(a.group);
    return g && g !== accountLabel(a) ? g : null;
  };
  const statementHref = (a: LedgerAccount) => {
    const c = page.url.searchParams.get('currency');
    return `${p!.tenant}/books/accounts/${a.id}${c ? `?currency=${encodeURIComponent(c)}` : ''}`;
  };

  const columns = [
    textColumn<LedgerAccount>({
      id: 'account',
      header: m.finance_books_col_account(),
      value: (a) => accountLabel(a),
      sub: groupSub,
      primary: true,
    }),
    booksMoneyColumn<LedgerAccount>({
      id: 'balance',
      header: m.finance_books_col_balance_today(),
      amount: (a) => {
        const r = balances.get(a.id);
        return r ? r.closingDebit || r.closingCredit : null;
      },
      currency: () => cur,
      text: balanceText,
      def: { size: 200 },
    }),
  ];
  // One model per account type (each is its own table under its heading).
  const models = Object.fromEntries(
    ACCOUNT_TYPES.map((type) => [
      type,
      createDataTable<LedgerAccount>({
        get data() {
          return (accounts.data ?? [])
            .filter((a) => a.type === type)
            .sort((a, b) => accountLabel(a).localeCompare(accountLabel(b)));
        },
        columns,
        getRowId: (a) => a.id,
      }),
    ]),
  ) as Record<AccountType, ReturnType<typeof createDataTable<LedgerAccount>>>;
  const types = $derived(
    ACCOUNT_TYPES.filter((t) => (accounts.data ?? []).some((a) => a.type === t)),
  );
</script>

<svelte:head
  ><title
    >{m.finance_books_tab_accounts()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && books.access}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_books_tab_accounts()}
      description={m.finance_books_accounts_lead()}
    >
      {#snippet actions()}
        {#if books.access?.read}
          <BooksActions
            access={books.access}
            overview={books.overview.data}
            currency={books.currency}
          />
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if books.access?.read}<BooksTabs page={p} access={books.access} current="accounts" />{/if}
      {/snippet}
    </PageHeader>

    {#if !books.access.read}
      <BooksGate page={p} access={books.access} />
    {:else}
      <BooksBody overview={books.overview} current="accounts">
        {#if accounts.isError && !accounts.data}
          <ErrorState
            title={m.finance_books_error()}
            message={toPresentedError(accounts.error).message}
            onRetry={() => accounts.refetch()}
            class="items-start text-left"
          />
        {:else if accounts.isPending}
          <TableSkeleton
            label={m.finance_books_loading()}
            columns={[
              { label: m.finance_books_col_account() },
              { label: m.finance_books_col_balance_today(), numeric: true },
            ]}
            rows={7}
          />
        {:else}
          <div class="flex flex-col gap-10">
            {#each types as type (type)}
              <Section
                title={accountTypeLabel(type)}
                count={(accounts.data ?? []).filter((a) => a.type === type).length}
              >
                <div data-accounts={type}>
                  <DataTable
                    model={models[type]}
                    label={accountTypeLabel(type)}
                    stickyFirstColumn
                    exportFilename={null}
                    rowHref={statementHref}
                    rowLabel={(a) =>
                      m.finance_ui_books_open_statement({ account: accountLabel(a) })}
                  />
                </div>
              </Section>
            {/each}
          </div>
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}

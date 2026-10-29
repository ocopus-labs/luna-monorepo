<script lang="ts">
  import {
    booksAsOfFromParams,
    booksKeys,
    exportTrialBalanceCsv,
    fetchTrialBalance,
    formatDateKey,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    DataTable,
    DateStepper,
    ErrorState,
    Icon,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    createDataTable,
    foldRows,
    namesText,
    renderSnippet,
    type ColumnDef,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksActions from '$lib/finance/books/BooksActions.svelte';
  import BooksBody from '$lib/finance/books/BooksBody.svelte';
  import BooksGate from '$lib/finance/books/BooksGate.svelte';
  import BooksTabs from '$lib/finance/books/BooksTabs.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { booksMoney, booksMoneyColumn } from '$lib/finance/books/columns';
  import { ACCOUNT_TYPES, accountLabel, accountTypeLabel } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-30 Trial balance (UI-4c Report): every account's closing balance as
   * of a day (business calendar), on its debit or credit side, one
   * currency, grouped by type, with the totals and the server's check that
   * they are equal. Accounts with nothing on either side are folded into
   * the footnote. Every entry is balanced by a database constraint, so a
   * mismatch would be a fault, said plainly.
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
  const exportCsv = $derived(
    p && asOf && books.currency
      ? () => exportTrialBalanceCsv(books.client, p.businessId, asOf, books.currency!)
      : null,
  );
  const statementHref = (id: string) =>
    `${p!.tenant}/books/accounts/${id}?currency=${encodeURIComponent(cur)}`;

  type TbRow = NonNullable<typeof t>['rows'][number];
  const split = $derived(
    foldRows(t?.rows ?? [], (r) => r.closingDebit === 0 && r.closingCredit === 0),
  );
  type Row = {
    key: string;
    kind: 'type' | 'account' | 'total';
    label: string;
    href: string | null;
    debit: number | null;
    credit: number | null;
  };
  const rows = $derived.by<Row[]>(() => {
    if (!t) return [];
    const out: Row[] = [];
    for (const type of ACCOUNT_TYPES) {
      const of: TbRow[] = split.rows.filter((r) => r.account.type === type);
      if (!of.length) continue;
      out.push({
        key: `type-${type}`,
        kind: 'type',
        label: accountTypeLabel(type),
        href: null,
        debit: null,
        credit: null,
      });
      for (const r of of)
        out.push({
          key: r.account.id,
          kind: 'account',
          label: accountLabel(r.account),
          href: statementHref(r.account.id),
          debit: r.closingDebit,
          credit: r.closingCredit,
        });
    }
    out.push({
      key: 'total',
      kind: 'total',
      label: m.finance_books_total(),
      href: null,
      debit: t.totalDebit,
      credit: t.totalCredit,
    });
    return out;
  });
  const columns: ColumnDef<Row>[] = [
    {
      id: 'account',
      header: m.finance_books_col_account(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_books_col_account() },
      cell: ({ row }) => renderSnippet(labelCell, row.original),
    },
    booksMoneyColumn<Row>({
      id: 'debit',
      header: m.finance_books_col_debit(),
      amount: (r) => r.debit,
      currency: () => cur,
      blank: (r) => r.kind === 'type',
      strong: (r) => r.kind === 'total',
      def: { size: 170 },
    }),
    booksMoneyColumn<Row>({
      id: 'credit',
      header: m.finance_books_col_credit(),
      amount: (r) => r.credit,
      currency: () => cur,
      blank: (r) => r.kind === 'type',
      strong: (r) => r.kind === 'total',
      def: { size: 170 },
    }),
  ];
  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    columns,
    getRowId: (r) => r.key,
  });
</script>

{#snippet labelCell(r: Row)}
  {#if r.kind === 'type'}
    <span class="block pt-3 text-[0.8125rem] font-semibold text-muted-foreground" data-tb-type
      >{r.label}</span
    >
  {:else if r.kind === 'total'}
    <span class="block text-sm font-semibold text-foreground" data-tb-total>{r.label}</span>
  {:else if r.href}
    <a
      href={r.href}
      class="-my-2 inline-flex min-h-10 items-center py-2 pl-3 text-sm whitespace-normal text-foreground underline-offset-4 hover:underline"
      >{r.label}</a
    >
  {/if}
{/snippet}

<svelte:head
  ><title
    >{m.finance_books_tab_trial_balance()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && books.access}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_books_tab_trial_balance()}
      description={m.finance_books_trial_balance_lead()}
    >
      {#snippet actions()}
        {#if books.access?.read}
          <BooksActions
            access={books.access}
            overview={books.overview.data}
            currency={books.currency}
            {exportCsv}
            exportName={`trial-balance-${cur}-${asOf}.csv`}
          />
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if books.access?.read}<BooksTabs
            page={p}
            access={books.access}
            current="trial-balance"
          />{/if}
      {/snippet}
    </PageHeader>

    {#if !books.access.read}
      <BooksGate page={p} access={books.access} />
    {:else}
      <BooksBody overview={books.overview} current="trial-balance">
        {#if asOf}
          <div class="flex flex-wrap items-center gap-2" role="group" aria-labelledby="tb-as-of">
            <span id="tb-as-of" class="text-sm text-muted-foreground"
              >{m.finance_books_as_of()}</span
            >
            <DateStepper
              value={asOf}
              today={books.today}
              max={books.today}
              format={(k) => formatDateKey(k)}
              onchange={(k) => setQuery(page.url, { asOf: k === books.today ? null : k })}
            />
          </div>
        {/if}

        {#if tb.isError && !tb.data}
          <ErrorState
            title={m.finance_books_error()}
            message={toPresentedError(tb.error).message}
            onRetry={() => tb.refetch()}
            class="items-start text-left"
          />
        {:else if tb.isPending}
          <TableSkeleton
            label={m.finance_books_loading()}
            columns={[
              { label: m.finance_books_col_account() },
              { label: m.finance_books_col_debit(), numeric: true },
              { label: m.finance_books_col_credit(), numeric: true },
            ]}
            rows={8}
          />
        {:else if t}
          {#if t.rows.length === 0}
            <PageEmpty kind="filtered" level={2} title={m.finance_books_trial_balance_none()} />
          {:else}
            <Section title={m.finance_books_trial_balance_caption({ date: formatDateKey(t.asOf) })}>
              {#snippet actions()}
                <span
                  class={[
                    'inline-flex items-center gap-1.5 text-sm font-medium',
                    t.balanced ? 'text-success' : 'text-destructive',
                  ]}
                  data-balanced={t.balanced ? 'yes' : 'no'}
                  ><Icon name={t.balanced ? 'check-circle' : 'x-circle'} size={16} />{t.balanced
                    ? m.finance_books_balanced()
                    : m.finance_books_not_balanced()}</span
                >
              {/snippet}
              <div data-trial-balance class={tb.isFetching ? 'opacity-70' : ''}>
                <DataTable
                  {model}
                  label={m.finance_books_trial_balance_caption({ date: formatDateKey(t.asOf) })}
                  stickyFirstColumn
                  exportFilename={null}
                />
              </div>
              {#snippet footnote()}
                <p class="tabular-nums">
                  {m.finance_books_balanced_detail({
                    debit: booksMoney(t.totalDebit, cur) ?? '0',
                    credit: booksMoney(t.totalCredit, cur) ?? '0',
                    date: formatDateKey(t.asOf),
                  })}
                </p>
                {#if split.folded.length}
                  <p data-tb-folded>
                    {m.finance_ui_books_tb_folded({
                      count: split.folded.length,
                      names: namesText(split.folded.map((r) => accountLabel(r.account))),
                    })}
                  </p>
                {/if}
              {/snippet}
            </Section>
          {/if}
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}

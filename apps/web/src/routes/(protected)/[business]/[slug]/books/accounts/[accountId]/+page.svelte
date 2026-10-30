<script lang="ts">
  import {
    booksKeys,
    booksRangeFromParams,
    exportStatementCsv,
    fetchCustomerDetail,
    fetchCustomers,
    fetchStatement,
    searchKey,
    formatDateKey,
    toPresentedError,
    type StatementParty,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Combobox,
    DataTable,
    ErrorState,
    FactList,
    Field,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Select,
    TableSkeleton,
    createDataTable,
    renderSnippet,
    type ColumnDef,
    type Fact,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksActions from '$lib/finance/books/BooksActions.svelte';
  import BooksBody from '$lib/finance/books/BooksBody.svelte';
  import BooksGate from '$lib/finance/books/BooksGate.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { booksMoney, booksMoneyColumn } from '$lib/finance/books/columns';
  import { booksPeriod } from '$lib/finance/books/period';
  import {
    accountLabel,
    docTypeLabel,
    documentHref,
    narrationText,
  } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-30 Account statement: one head's lines in a period with the opening
   * balance, a running balance after each line and the closing balance (the
   * server's, debit positive, shown as Dr/Cr). On Debtors the statement
   * narrows to walk-in sales or to one customer (the sub-ledger by id; the
   * customer's name comes from Customers, never from the books).
   * UI-4c Detail: back to Accounts, the opening / debits / credits /
   * closing facts, then the lines on the shared table; an account with
   * nothing in the period says so instead of a table of dead columns.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const params = $derived(page.url.searchParams);
  const accountId = $derived(page.params.accountId ?? '');
  const range = $derived(books.today ? booksRangeFromParams(params, books.today) : null);
  const party = $derived.by<StatementParty>(() => {
    const v = params.get('party');
    const id = params.get('customer');
    if (v === 'walk_in') return { kind: 'walk_in' };
    if (v === 'customer' && id) return { kind: 'customer', id };
    return null;
  });
  const filters = $derived(
    range && books.currency ? { ...range, currency: books.currency, party } : null,
  );

  const statement = createQuery(() => ({
    queryKey: booksKeys.statement(
      p?.businessId ?? '',
      accountId,
      filters ?? { from: '', to: '', currency: '' },
    ),
    queryFn: () => fetchStatement(books.client, p!.businessId, accountId, filters!),
    enabled: books.ready && !!filters && !!accountId,
  }));
  const st = $derived(statement.data ?? null);
  const cur = $derived(st?.currency ?? books.currency ?? 'INR');
  const isDebtors = $derived(st?.account.code === 'debtors');

  // The customer filter: search Customers (MANAGER+, the accountant when
  // allowed); the chosen name is kept here, never in the URL.
  let term = $state('');
  let chosenName = $state<string | null>(null);
  const search = createQuery(() => ({
    queryKey: [
      'biz',
      p?.businessId ?? '',
      'finance',
      'books',
      'customer-pick',
      searchKey(term),
    ] as const,
    queryFn: () => fetchCustomers(books.client, p!.businessId, { limit: 20 }, term),
    enabled: !!p && isDebtors && !!books.access?.customers && term.trim().length >= 2,
  }));
  const chosen = createQuery(() => ({
    queryKey: [
      'biz',
      p?.businessId ?? '',
      'finance',
      'books',
      'customer',
      party?.kind === 'customer' ? party.id : '',
    ] as const,
    queryFn: () => fetchCustomerDetail(books.client, p!.businessId, (party as { id: string }).id),
    enabled: !!p && party?.kind === 'customer' && !chosenName && !!books.access?.customers,
  }));
  const customerName = $derived(chosenName ?? chosen.data?.customer.name ?? null);
  const customerOptions = $derived([
    ...(party?.kind === 'customer' && customerName
      ? [{ value: party.id, label: customerName }]
      : []),
    ...(search.data?.customers ?? [])
      .filter((c) => !(party?.kind === 'customer' && c.id === party.id))
      .map((c) => ({ value: c.id, label: c.name })),
  ]);
  const partyMode = $derived(party ? party.kind : '');
  const partyOptions = $derived([
    { value: '', label: m.finance_books_party_all() },
    { value: 'walk_in', label: m.finance_books_party_walk_in() },
    ...(books.access?.customers
      ? [{ value: 'customer', label: m.finance_books_party_one_customer() }]
      : []),
  ]);
  let wantCustomer = $state(false);

  function signed(n: number): string {
    if (n > 0) return m.finance_books_balance_dr({ amount: booksMoney(n, cur) ?? '' });
    if (n < 0) return m.finance_books_balance_cr({ amount: booksMoney(-n, cur) ?? '' });
    return m.finance_ui_books_nil();
  }
  const exportCsv = $derived(
    filters && p && accountId
      ? () => exportStatementCsv(books.client, p.businessId, accountId, filters)
      : null,
  );
  const exportName = $derived(
    st && filters
      ? `ledger-${st.account.code}-${filters.currency}-${filters.from}-to-${filters.to}.csv`
      : 'ledger.csv',
  );
  const back = $derived(
    p
      ? {
          href: `${p.tenant}/books/accounts${books.currency ? `?currency=${encodeURIComponent(books.currency)}` : ''}`,
          label: m.finance_books_tab_accounts(),
        }
      : null,
  );
  const period = $derived(
    range && p ? booksPeriod(() => page.url, range, books.today, p.fyStartMonth) : null,
  );
  // The period's debits and credits on this account (one currency, the
  // server's lines; the opening and closing are the server's own figures).
  const moved = $derived.by(() => {
    const lines = st?.lines ?? [];
    return {
      debit: lines.reduce((s, l) => s + l.debit, 0),
      credit: lines.reduce((s, l) => s + l.credit, 0),
      debits: lines.filter((l) => l.debit > 0).length,
      credits: lines.filter((l) => l.credit > 0).length,
    };
  });
  const facts = $derived<Fact[]>(
    st
      ? [
          {
            id: 'opening',
            label: m.finance_books_opening_balance(),
            value: signed(st.opening),
            sub: formatDateKey(st.from),
          },
          {
            id: 'debit',
            label: m.finance_books_col_debit(),
            value: booksMoney(moved.debit, cur) ?? '—',
            sub: m.finance_ui_books_entries({ count: moved.debits }),
          },
          {
            id: 'credit',
            label: m.finance_books_col_credit(),
            value: booksMoney(moved.credit, cur) ?? '—',
            sub: m.finance_ui_books_entries({ count: moved.credits }),
          },
          {
            id: 'closing',
            label: m.finance_books_closing_balance(),
            value: signed(st.closing),
            sub: formatDateKey(st.to),
          },
        ]
      : [],
  );
  type Line = NonNullable<typeof st>['lines'][number];
  const columns: ColumnDef<Line>[] = [
    {
      id: 'particulars',
      header: m.finance_books_col_particulars(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_books_col_particulars() },
      cell: ({ row }) => renderSnippet(lineCell, row.original),
    },
    booksMoneyColumn<Line>({
      id: 'debit',
      header: m.finance_books_col_debit(),
      amount: (l) => l.debit,
      currency: () => cur,
      def: { size: 140 },
    }),
    booksMoneyColumn<Line>({
      id: 'credit',
      header: m.finance_books_col_credit(),
      amount: (l) => l.credit,
      currency: () => cur,
      def: { size: 140 },
    }),
    booksMoneyColumn<Line>({
      id: 'balance',
      header: m.finance_books_col_balance(),
      amount: (l) => l.balance,
      currency: () => cur,
      text: (l) => signed(l.balance),
      def: { size: 170 },
    }),
  ];
  const model = createDataTable<Line>({
    get data() {
      return st?.lines ?? [];
    },
    columns,
    getRowId: (l, i) => `${l.entryId}-${i}`,
  });
</script>

{#snippet lineCell(l: Line)}
  {@const href = p ? documentHref(p.tenant, l.document) : null}
  <div class="flex min-w-0 flex-col gap-0.5">
    {#if href}
      <a
        {href}
        class="-my-2 inline-flex min-h-10 items-center py-2 text-sm font-medium whitespace-normal text-foreground underline-offset-4 hover:underline"
        >{narrationText(l.narration)}</a
      >
    {:else}
      <span class="text-sm font-medium whitespace-normal text-foreground"
        >{narrationText(l.narration)}</span
      >
    {/if}
    <span class="text-xs text-muted-foreground tabular-nums"
      >{formatDateKey(l.entryDate)} · {docTypeLabel(l.sourceType)}{#if l.partyType === 'customer'}
        · {l.partyId
          ? m.finance_books_party_customer()
          : m.finance_books_party_walk_in()}{/if}</span
    >
  </div>
{/snippet}

<svelte:head
  ><title
    >{st ? accountLabel(st.account) : m.finance_books_statement()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && books.access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={st ? accountLabel(st.account) : m.finance_books_statement()}
      description={m.finance_books_statement_lead()}
      {back}
    >
      {#snippet actions()}
        {#if books.access?.read}
          <BooksActions
            access={books.access}
            overview={books.overview.data}
            currency={books.currency}
            {exportCsv}
            {exportName}
          />
        {/if}
      {/snippet}
    </PageHeader>

    {#if !books.access.read}
      <BooksGate page={p} access={books.access} />
    {:else}
      <BooksBody overview={books.overview} current="accounts">
        <div class="flex flex-wrap items-end gap-3">
          {#if period}<PeriodStepper {...period} />{/if}
          {#if isDebtors}
            <div class="flex flex-wrap items-end gap-3" data-party-filter>
              <Field.Root class="w-full sm:w-52">
                <Field.Label>{m.finance_books_party()}</Field.Label>
                <Select
                  value={wantCustomer && !party ? 'customer' : partyMode}
                  options={partyOptions}
                  onValueChange={(v) => {
                    wantCustomer = v === 'customer';
                    if (v === 'customer') return;
                    chosenName = null;
                    setQuery(page.url, { party: v || null, customer: null });
                  }}
                />
              </Field.Root>
              {#if (wantCustomer || party?.kind === 'customer') && books.access?.customers}
                <Field.Root class="w-full sm:w-72">
                  <Field.Label>{m.finance_books_customer()}</Field.Label>
                  <Combobox
                    value={party?.kind === 'customer' ? party.id : ''}
                    options={customerOptions}
                    placeholder={m.finance_books_customer_search()}
                    emptyText={term.trim().length < 2
                      ? m.finance_books_customer_type()
                      : m.finance_books_customer_none()}
                    onSearch={(q) => (term = q)}
                    onValueChange={(id) => {
                      chosenName = customerOptions.find((o) => o.value === id)?.label ?? null;
                      setQuery(page.url, { party: 'customer', customer: id });
                    }}
                  />
                </Field.Root>
              {/if}
            </div>
          {/if}
        </div>

        {#if statement.isError && !statement.data}
          <ErrorState
            title={m.finance_books_error()}
            message={toPresentedError(statement.error).message}
            onRetry={() => statement.refetch()}
            class="items-start text-left"
          />
        {:else if statement.isPending}
          <FactList label={m.finance_books_statement()} facts={[]} loading />
          <TableSkeleton
            label={m.finance_books_loading()}
            columns={[
              { label: m.finance_books_col_particulars() },
              { label: m.finance_books_col_debit(), numeric: true },
              { label: m.finance_books_col_credit(), numeric: true },
              { label: m.finance_books_col_balance(), numeric: true },
            ]}
            rows={6}
          />
        {:else if st}
          <div class={['flex flex-col gap-8', statement.isFetching && 'opacity-70']}>
            <FactList label={m.finance_books_statement()} {facts} />
            {#if st.truncated}
              <p class="text-sm text-warning-ink">
                {m.finance_books_statement_truncated({ count: st.lines.length })}
              </p>
            {/if}
            {#if st.lines.length === 0}
              <PageEmpty kind="filtered" level={2} title={m.finance_books_statement_none()} />
            {:else}
              <div data-statement>
                <DataTable
                  {model}
                  label={m.finance_books_statement_caption()}
                  stickyFirstColumn
                  exportFilename={null}
                />
              </div>
            {/if}
          </div>
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}

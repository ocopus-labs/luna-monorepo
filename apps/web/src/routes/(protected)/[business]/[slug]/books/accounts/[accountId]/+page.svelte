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
    formatMoney,
    toPresentedError,
    type StatementParty,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Combobox,
    ErrorState,
    Field,
    Select,
    Skeleton,
    Table,
    cn,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import BooksRange from '$lib/finance/books/BooksRange.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import { accountLabel, docTypeLabel, documentHref } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-30 Account statement: one head's lines in a period with the opening
   * balance, a running balance after each line and the closing balance (the
   * server's, debit positive, shown as Dr/Cr). On Debtors the statement
   * narrows to walk-in sales or to one customer (the sub-ledger by id; the
   * customer's name comes from Customers, never from the books).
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
    if (n > 0) return m.finance_books_balance_dr({ amount: formatMoney(n, cur) });
    if (n < 0) return m.finance_books_balance_cr({ amount: formatMoney(-n, cur) });
    return formatMoney(0, cur);
  }
  const amount = (n: number) => (n ? formatMoney(n, cur) : '');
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
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="accounts"
  title={st ? accountLabel(st.account) : m.finance_books_statement()}
  lead={m.finance_books_statement_lead()}
  currency={books.currency}
  {exportCsv}
  {exportName}
  {back}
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

  {#if statement.isError && !statement.data}
    <ErrorState
      title={m.finance_books_error()}
      message={toPresentedError(statement.error).message}
      onRetry={() => statement.refetch()}
      class="items-start text-left"
    />
  {:else if statement.isPending}
    <div aria-busy="true">
      <span class="sr-only">{m.finance_books_loading()}</span>
      <div class="divide-y border-y">
        {#each [0, 1, 2, 3, 4] as i (i)}
          <div class="flex items-center gap-4 py-3.5">
            <Skeleton class="h-4 w-20" /><Skeleton class="h-4 w-56" /><Skeleton
              class="ml-auto h-4 w-24"
            />
          </div>
        {/each}
      </div>
    </div>
  {:else if st}
    {#if st.truncated}
      <Alert tone="warning">{m.finance_books_statement_truncated({ count: st.lines.length })}</Alert
      >
    {/if}
    <Table.Root
      caption={m.finance_books_statement_caption()}
      class={cn(statement.isFetching && 'opacity-70')}
      data-statement
    >
      <Table.Header>
        <Table.Row>
          <Table.Head>{m.finance_books_col_date()}</Table.Head>
          <Table.Head>{m.finance_books_col_particulars()}</Table.Head>
          <Table.Head numeric class="max-sm:hidden">{m.finance_books_col_debit()}</Table.Head>
          <Table.Head numeric class="max-sm:hidden">{m.finance_books_col_credit()}</Table.Head>
          <Table.Head numeric>{m.finance_books_col_balance()}</Table.Head>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        <Table.Row>
          <Table.Cell class="text-muted-foreground tabular-nums"
            >{formatDateKey(st.from)}</Table.Cell
          >
          <Table.Cell class="font-medium">{m.finance_books_opening_balance()}</Table.Cell>
          <Table.Cell class="max-sm:hidden"></Table.Cell>
          <Table.Cell class="max-sm:hidden"></Table.Cell>
          <Table.Cell numeric class="font-medium" data-opening>{signed(st.opening)}</Table.Cell>
        </Table.Row>
        {#each st.lines as l, i (`${l.entryId}-${i}`)}
          {@const href = p ? documentHref(p.tenant, l.document) : null}
          <Table.Row>
            <Table.Cell class="text-muted-foreground tabular-nums"
              >{formatDateKey(l.entryDate)}</Table.Cell
            >
            <Table.Cell>
              <span class="flex flex-col">
                {#if href}
                  <Button
                    variant="link"
                    {href}
                    class="h-auto min-h-11 justify-start p-0 text-left whitespace-normal text-foreground"
                    >{l.narration}</Button
                  >
                {:else}
                  <span class="text-foreground">{l.narration}</span>
                {/if}
                <span class="text-xs text-muted-foreground">
                  {docTypeLabel(l.sourceType)}{#if l.partyType === 'customer'}
                    · {l.partyId
                      ? m.finance_books_party_customer()
                      : m.finance_books_party_walk_in()}{/if}
                  <span class="tabular-nums sm:hidden">
                    · {l.debit
                      ? m.finance_books_balance_dr({ amount: formatMoney(l.debit, cur) })
                      : m.finance_books_balance_cr({ amount: formatMoney(l.credit, cur) })}</span
                  >
                </span>
              </span>
            </Table.Cell>
            <Table.Cell numeric class="max-sm:hidden">{amount(l.debit)}</Table.Cell>
            <Table.Cell numeric class="max-sm:hidden">{amount(l.credit)}</Table.Cell>
            <Table.Cell numeric>{signed(l.balance)}</Table.Cell>
          </Table.Row>
        {/each}
        {#if st.lines.length === 0}
          <Table.Row>
            <Table.Cell colspan={5} class="py-6 text-center text-sm text-muted-foreground">
              {m.finance_books_statement_none()}
            </Table.Cell>
          </Table.Row>
        {/if}
      </Table.Body>
      <tfoot>
        <tr class="border-t-2 border-foreground/80">
          <th scope="row" colspan={2} class="h-12 text-left font-semibold text-foreground"
            >{m.finance_books_closing_balance()}</th
          >
          <td class="max-sm:hidden"></td>
          <td class="max-sm:hidden"></td>
          <td
            class="text-right font-semibold whitespace-nowrap text-foreground tabular-nums"
            data-closing>{signed(st.closing)}</td
          >
        </tr>
      </tfoot>
    </Table.Root>
  {/if}
</BooksShell>

<script lang="ts">
  import {
    booksKeys,
    booksRangeFromParams,
    exportDayBookCsv,
    fetchDayBook,
    formatDateKey,
    formatMoney,
    toPresentedError,
    type JournalEntry,
  } from '@ocopus/client-core';
  import { isAccountingDocType, type AccountingDocType } from '@ocopus/domain/browser';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Badge, Button, ErrorState, Icon, Select, Skeleton, Table, cn } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import BooksShell from '$lib/finance/books/BooksShell.svelte';
  import BooksRange from '$lib/finance/books/BooksRange.svelte';
  import { useBooks } from '$lib/finance/books/books.svelte';
  import {
    DAY_BOOK_DOC_TYPES,
    accountLabel,
    docTypeLabel,
    documentHref,
  } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-30 Day book: every journal entry in a period, in posting order, one
   * currency, optionally one document type, 50 at a time ("Show more" pages
   * on the server's cursor). Each entry links to its document (the sale's
   * order, the expense). Debits and credits are the server's; nothing is
   * added up here.
   */
  let { data }: PageProps = $props();
  const books = useBooks(() => data);
  const p = $derived(books.p);
  const params = $derived(page.url.searchParams);
  const range = $derived(books.today ? booksRangeFromParams(params, books.today) : null);
  const sourceType = $derived.by<AccountingDocType | null>(() => {
    const t = params.get('type');
    return t && isAccountingDocType(t) ? t : null;
  });
  const filters = $derived(
    range && books.currency ? { ...range, currency: books.currency, sourceType } : null,
  );

  const first = createQuery(() => ({
    queryKey: booksKeys.dayBook(p?.businessId ?? '', filters ?? { from: '', to: '', currency: '' }),
    queryFn: () => fetchDayBook(books.client, p!.businessId, filters!),
    enabled: books.ready && !!filters,
  }));

  let more = $state<JournalEntry[]>([]);
  let cursor = $state<string | null | undefined>(undefined);
  let loadingMore = $state(false);
  let moreError = $state<string | null>(null);
  $effect(() => {
    void first.dataUpdatedAt;
    more = [];
    cursor = undefined;
    moreError = null;
  });
  const next = $derived(cursor === undefined ? (first.data?.nextCursor ?? null) : cursor);
  const entries = $derived([...(first.data?.entries ?? []), ...more]);

  async function loadMore() {
    if (!next || !filters || !p) return;
    loadingMore = true;
    moreError = null;
    try {
      const res = await fetchDayBook(books.client, p.businessId, filters, next);
      more = [...more, ...res.entries];
      cursor = res.nextCursor;
    } catch (e) {
      moreError = toPresentedError(e).message;
    } finally {
      loadingMore = false;
    }
  }

  const typeOptions = $derived([
    { value: '', label: m.finance_books_every_document() },
    ...DAY_BOOK_DOC_TYPES.map((t) => ({ value: t, label: docTypeLabel(t) })),
  ]);
  const amount = (n: number) => (n ? formatMoney(n, books.currency ?? 'INR') : '');
  const exportCsv = $derived(
    filters && p ? () => exportDayBookCsv(books.client, p.businessId, filters) : null,
  );
  const exportName = $derived(
    filters ? `day-book-${filters.currency}-${filters.from}-to-${filters.to}.csv` : 'day-book.csv',
  );
</script>

<BooksShell
  page={p}
  access={books.access}
  overview={books.overview}
  current="day-book"
  title={m.finance_books_tab_day_book()}
  lead={m.finance_books_day_book_lead()}
  currency={books.currency}
  {exportCsv}
  {exportName}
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
    <Select
      aria-label={m.finance_books_document_type_value({
        value: sourceType ? docTypeLabel(sourceType) : m.finance_books_every_document(),
      })}
      value={sourceType ?? ''}
      options={typeOptions}
      onValueChange={(v) => setQuery(page.url, { type: v || null })}
      class="w-full sm:w-48"
    />
  {/snippet}

  {#if first.isError && !first.data}
    <ErrorState
      title={m.finance_books_error()}
      message={toPresentedError(first.error).message}
      onRetry={() => first.refetch()}
      class="items-start text-left"
    />
  {:else if first.isPending}
    <div class="flex flex-col" aria-busy="true">
      <span class="sr-only">{m.finance_books_loading()}</span>
      <div class="divide-y border-y">
        {#each [0, 1, 2, 3] as i (i)}
          <div class="flex flex-col gap-2 py-3">
            <Skeleton class="h-4 w-64" />
            <div class="flex justify-between pl-4">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-20" />
            </div>
            <div class="flex justify-between pl-4">
              <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-20" />
            </div>
          </div>
        {/each}
      </div>
    </div>
  {:else if entries.length === 0}
    <p class="border-y py-10 text-center text-sm text-muted-foreground" data-books-empty>
      {sourceType ? m.finance_books_day_book_none_type() : m.finance_books_day_book_none()}
    </p>
  {:else}
    <Table.Root
      caption={m.finance_books_day_book_caption()}
      class={cn(first.isFetching && 'opacity-70')}
      data-day-book
    >
      <Table.Header>
        <Table.Row>
          <Table.Head>{m.finance_books_col_particulars()}</Table.Head>
          <Table.Head numeric>{m.finance_books_col_debit()}</Table.Head>
          <Table.Head numeric>{m.finance_books_col_credit()}</Table.Head>
        </Table.Row>
      </Table.Header>
      {#each entries as e (e.id)}
        {@const href = p ? documentHref(p.tenant, e.document) : null}
        <Table.Body>
          <Table.Row class="border-b-0" data-entry={e.sourceType}>
            <Table.Cell colspan={3} class="h-auto pt-4 pb-1">
              <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span class="text-sm font-medium text-foreground tabular-nums"
                  >{formatDateKey(e.entryDate)}</span
                >
                <span class="text-sm text-muted-foreground">{docTypeLabel(e.sourceType)}</span>
                {#if href}
                  <Button
                    variant="link"
                    {href}
                    class="h-auto min-h-11 p-0 text-sm font-medium text-foreground tabular-nums"
                    >{e.narration}</Button
                  >
                {:else}
                  <span class="text-sm text-foreground tabular-nums">{e.narration}</span>
                {/if}
                {#if e.kind === 'reversal'}
                  <Badge tone="warning">{m.finance_books_reversal()}</Badge>
                {/if}
                {#if e.documentDate !== e.entryDate}
                  <span class="text-xs text-muted-foreground"
                    >{m.finance_books_document_dated({ date: formatDateKey(e.documentDate) })}</span
                  >
                {/if}
              </div>
            </Table.Cell>
          </Table.Row>
          {#each e.lines as l, i (i)}
            <Table.Row class={cn(i < e.lines.length - 1 && 'border-b-0')}>
              <Table.Cell class={cn('h-9 py-1 text-sm', l.credit > 0 ? 'pl-8' : 'pl-3')}>
                {accountLabel({ code: l.accountCode, name: l.accountName })}
                {#if l.partyType === 'customer'}
                  <span class="text-xs text-muted-foreground"
                    >· {l.partyId
                      ? m.finance_books_party_customer()
                      : m.finance_books_party_walk_in()}</span
                  >
                {/if}
              </Table.Cell>
              <Table.Cell numeric class="h-9 py-1 text-sm">{amount(l.debit)}</Table.Cell>
              <Table.Cell numeric class="h-9 py-1 text-sm">{amount(l.credit)}</Table.Cell>
            </Table.Row>
          {/each}
        </Table.Body>
      {/each}
    </Table.Root>
    {#if next || moreError}
      <div class="flex flex-wrap items-center gap-3">
        {#if next}
          <Button variant="outline" onclick={loadMore} disabled={loadingMore}>
            <Icon name="chevron-down" size={16} />{loadingMore
              ? m.finance_books_loading_more()
              : m.finance_books_show_more()}
          </Button>
        {/if}
        {#if moreError}<span class="text-sm text-destructive" role="alert">{moreError}</span>{/if}
      </div>
    {/if}
  {/if}
</BooksShell>

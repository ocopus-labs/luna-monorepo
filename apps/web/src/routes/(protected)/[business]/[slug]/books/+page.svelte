<script lang="ts">
  import {
    booksKeys,
    booksRangeFromParams,
    exportDayBookCsv,
    fetchDayBook,
    formatDateKey,
    toPresentedError,
    type JournalEntry,
  } from '@ocopus/client-core';
  import { isAccountingDocType, type AccountingDocType } from '@ocopus/domain/browser';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    DataTable,
    ErrorState,
    Icon,
    PageEmpty,
    PageHeader,
    PeriodStepper,
    Select,
    TableSkeleton,
    createDataTable,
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
  import { booksMoneyColumn } from '$lib/finance/books/columns';
  import { booksPeriod } from '$lib/finance/books/period';
  import {
    DAY_BOOK_DOC_TYPES,
    accountLabel,
    docTypeLabel,
    documentHref,
    narrationText,
  } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import type { PageProps } from './$types';

  /**
   * RX-30 Day book (UI-4c List): every journal entry in a period, in
   * posting order, one currency, optionally one document type, 50 at a
   * time ("Show more" pages on the server's cursor). Each entry is a row
   * that opens its document, with its lines under it (debits first, credits
   * indented). Debits and credits are the server's; nothing is added up.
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
  const cur = $derived(books.currency ?? 'INR');
  const exportCsv = $derived(
    filters && p ? () => exportDayBookCsv(books.client, p.businessId, filters) : null,
  );
  const exportName = $derived(
    filters ? `day-book-${filters.currency}-${filters.from}-to-${filters.to}.csv` : 'day-book.csv',
  );
  const period = $derived(
    range && p ? booksPeriod(() => page.url, range, books.today, p.fyStartMonth) : null,
  );

  // One row per entry, then one per line (flat: no expand buttons to tap).
  type Line = JournalEntry['lines'][number];
  type Row = { key: string; entry: JournalEntry; line: Line | null };
  const rows = $derived<Row[]>(
    entries.flatMap((e) => [
      { key: e.id, entry: e, line: null },
      ...e.lines.map((l, i) => ({ key: `${e.id}-${i}`, entry: e, line: l })),
    ]),
  );
  const columns: ColumnDef<Row>[] = [
    {
      id: 'particulars',
      header: m.finance_books_col_particulars(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_books_col_particulars() },
      cell: ({ row }) => renderSnippet(particulars, row.original),
    },
    booksMoneyColumn<Row>({
      id: 'debit',
      header: m.finance_books_col_debit(),
      amount: (r) => r.line?.debit ?? null,
      currency: () => cur,
      blank: (r) => !r.line,
      def: { size: 150 },
    }),
    booksMoneyColumn<Row>({
      id: 'credit',
      header: m.finance_books_col_credit(),
      amount: (r) => r.line?.credit ?? null,
      currency: () => cur,
      blank: (r) => !r.line,
      def: { size: 150 },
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

{#snippet particulars(r: Row)}
  {#if !r.line}
    {@const href = p ? documentHref(p.tenant, r.entry.document) : null}
    <div class="flex min-w-0 flex-col gap-0.5 pt-2" data-entry={r.entry.sourceType}>
      <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {#if href}
          <a
            {href}
            class="-my-2 inline-flex min-h-10 items-center py-2 text-sm font-medium whitespace-normal text-foreground underline-offset-4 hover:underline"
            >{narrationText(r.entry.narration)}</a
          >
        {:else}
          <span class="text-sm font-medium whitespace-normal text-foreground"
            >{narrationText(r.entry.narration)}</span
          >
        {/if}
        {#if r.entry.kind === 'reversal'}
          <Badge tone="warning" class="h-5 px-2">{m.finance_books_reversal()}</Badge>
        {/if}
      </span>
      <span class="text-xs text-muted-foreground tabular-nums"
        >{formatDateKey(r.entry.entryDate)} · {docTypeLabel(r.entry.sourceType)}{r.entry
          .documentDate !== r.entry.entryDate
          ? ` · ${m.finance_books_document_dated({ date: formatDateKey(r.entry.documentDate) })}`
          : ''}</span
      >
    </div>
  {:else}
    <span
      class={[
        'block text-sm whitespace-normal text-foreground',
        r.line.credit > 0 ? 'pl-8' : 'pl-3',
      ]}
      >{accountLabel({ code: r.line.accountCode, name: r.line.accountName })}{#if r.line.partyType === 'customer'}<span
          class="text-xs text-muted-foreground"
        >
          · {r.line.partyId
            ? m.finance_books_party_customer()
            : m.finance_books_party_walk_in()}</span
        >{/if}</span
    >
  {/if}
{/snippet}

<svelte:head
  ><title
    >{m.finance_books_tab_day_book()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && books.access}
  <div class="flex flex-col gap-6 pb-24 sm:pb-8">
    <PageHeader title={m.finance_books_tab_day_book()} description={m.finance_ui_books_day_lead()}>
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
      {#snippet tabs()}
        {#if books.access?.read}<BooksTabs
            page={p}
            access={books.access}
            current="day-book"
          />{/if}
      {/snippet}
    </PageHeader>

    {#if !books.access.read}
      <BooksGate page={p} access={books.access} />
    {:else}
      <BooksBody overview={books.overview} current="day-book">
        <div class="flex flex-wrap items-center gap-3">
          {#if period}<PeriodStepper {...period} />{/if}
          <Select
            aria-label={m.finance_books_document_type_value({
              value: sourceType ? docTypeLabel(sourceType) : m.finance_books_every_document(),
            })}
            value={sourceType ?? ''}
            options={typeOptions}
            onValueChange={(v) => setQuery(page.url, { type: v || null })}
            class="w-full sm:w-52"
          />
        </div>

        {#if first.isError && !first.data}
          <ErrorState
            title={m.finance_books_error()}
            message={toPresentedError(first.error).message}
            onRetry={() => first.refetch()}
            class="items-start text-left"
          />
        {:else if first.isPending}
          <TableSkeleton
            label={m.finance_books_loading()}
            columns={[
              { label: m.finance_books_col_particulars() },
              { label: m.finance_books_col_debit(), numeric: true },
              { label: m.finance_books_col_credit(), numeric: true },
            ]}
            rows={8}
          />
        {:else if entries.length === 0}
          <div data-books-empty>
            {#if sourceType}
              <PageEmpty
                kind="filtered"
                level={2}
                title={m.finance_books_day_book_none_type()}
                onClear={() => setQuery(page.url, { type: null })}
              />
            {:else}
              <PageEmpty kind="filtered" level={2} title={m.finance_books_day_book_none()} />
            {/if}
          </div>
        {:else}
          <div data-day-book class={first.isFetching ? 'opacity-70' : ''}>
            <DataTable
              {model}
              label={m.finance_books_day_book_caption()}
              density="compact"
              stickyFirstColumn
              exportFilename={null}
            />
          </div>
          {#if next || moreError}
            <div class="flex flex-wrap items-center gap-3">
              {#if next}
                <Button variant="outline" onclick={loadMore} disabled={loadingMore}>
                  <Icon name="chevron-down" size={16} />{loadingMore
                    ? m.finance_books_loading_more()
                    : m.finance_books_show_more()}
                </Button>
              {/if}
              {#if moreError}<span class="text-sm text-destructive" role="alert">{moreError}</span
                >{/if}
            </div>
          {/if}
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}

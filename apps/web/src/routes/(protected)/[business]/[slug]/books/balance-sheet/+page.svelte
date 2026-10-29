<script lang="ts">
  import {
    booksAsOfFromParams,
    booksKeys,
    exportBalanceSheetCsv,
    fetchBalanceSheet,
    formatDateKey,
    isDateKey,
    toPresentedError,
    type BalanceSheetLine,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    DateStepper,
    ErrorState,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageHeader,
    Section,
    TableSkeleton,
    createDataTable,
    deltaText,
    moneyText,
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
   * RX-45 Balance sheet (UI-4c Report): what the business owns (the lead)
   * and how it is funded (liabilities and equity as its bar), then each
   * side as a statement at the end of a day (business calendar), one
   * currency, with an optional comparison date. A group with one account
   * of the same name is shown once (UI-0: every head was printed twice).
   * Each head opens its ledger; the checks compare Stock in hand with the
   * stock ledger and Debtors / Creditors with Receivables / Payables.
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
  const money = (n: number | null | undefined) =>
    n == null ? '' : (moneyText(n, cur, { compactFrom: Infinity, minor: true })?.short ?? '');
  const short = (n: number) => moneyText(n, cur)?.short ?? '';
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
  const vs = $derived(
    s?.compareAsOf ? m.finance_ui_books_vs({ period: formatDateKey(s.compareAsOf) }) : null,
  );
  const delta = (cur: number, prev: number | undefined, higherIsBetter = true) =>
    vs && prev !== undefined ? deltaText(cur, prev, { vs, higherIsBetter }) : null;

  const funding = $derived.by(() => {
    if (!s) return [];
    const t = s.totals;
    return [
      {
        id: 'liabilities',
        label: bsSectionLabel('liabilities'),
        value: Math.max(0, t.liabilities),
        display: short(t.liabilities),
        tone: 3 as const,
        hatched: true,
      },
      {
        id: 'equity',
        label: bsSectionLabel('equity'),
        value: Math.max(0, t.equity),
        display: short(t.equity),
        tone: 1 as const,
      },
    ].filter((x) => x.value > 0);
  });

  type BsSection = NonNullable<typeof s>['sections'][number];
  type Row = {
    key: string;
    kind: 'group' | 'line' | 'total';
    label: string;
    href: string | null;
    amount: number | null;
    comparison: number | null;
  };
  function rowsOf(sec: BsSection): Row[] {
    const out: Row[] = [];
    for (const g of sec.groups) {
      const single = g.lines.length === 1 ? g.lines[0]! : null;
      const sameName = single && lineName(single) === groupLabel(g.group);
      if (!sameName)
        out.push({
          key: `g-${g.group}`,
          kind: 'group',
          label: groupLabel(g.group),
          href: null,
          amount: g.lines.length > 1 ? g.total : null,
          comparison: g.lines.length > 1 ? g.comparison : null,
        });
      for (const l of g.lines)
        out.push({
          key: l.account?.id ?? `${g.group}-${l.kind}`,
          kind: 'line',
          label: lineName(l),
          href: statementHref(l),
          amount: l.amount,
          comparison: l.comparison,
        });
    }
    out.push({
      key: 'total',
      kind: 'total',
      label: m.finance_books_bs_total({ section: bsSectionLabel(sec.section) }),
      href: null,
      amount: sec.total,
      comparison: sec.comparison,
    });
    return out;
  }
  const signed = (v: number | null) =>
    v === null ? null : v < 0 ? `−${booksMoney(-v, cur)}` : booksMoney(v, cur);
  const columns: ColumnDef<Row>[] = [
    {
      id: 'account',
      header: m.finance_books_col_account(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_books_col_account() },
      cell: ({ row }) => renderSnippet(labelCell, row.original),
    },
    booksMoneyColumn<Row>({
      id: 'amount',
      header: '',
      amount: (x) => x.amount,
      currency: () => cur,
      blank: (x) => x.amount === null,
      text: (x) => signed(x.amount),
      strong: (x) => x.kind === 'total',
      def: { size: 180, header: () => (s ? formatDateKey(s.asOf) : '') },
    }),
    booksMoneyColumn<Row>({
      id: 'comparison',
      header: '',
      amount: (x) => x.comparison,
      currency: () => cur,
      blank: (x) => x.amount === null,
      text: (x) => signed(x.comparison),
      def: { size: 180, header: () => (s?.compareAsOf ? formatDateKey(s.compareAsOf) : '') },
    }),
  ];
  const tableFor = (sec: () => BsSection | undefined) =>
    createDataTable<Row>({
      get data() {
        const x = sec();
        return x ? rowsOf(x) : [];
      },
      columns,
      getRowId: (x) => x.key,
      state: {
        get columnVisibility() {
          return { comparison: !!s?.compareAsOf };
        },
      },
    });
  const models = {
    assets: tableFor(() => s?.sections.find((x) => x.section === 'assets')),
    liabilities: tableFor(() => s?.sections.find((x) => x.section === 'liabilities')),
    equity: tableFor(() => s?.sections.find((x) => x.section === 'equity')),
  };
</script>

{#snippet labelCell(x: Row)}
  {#if x.kind === 'group'}
    <span class="block pt-3 text-[0.8125rem] font-semibold text-muted-foreground">{x.label}</span>
  {:else if x.kind === 'total'}
    <span class="block text-sm font-semibold text-foreground">{x.label}</span>
  {:else if x.href}
    <a
      href={x.href}
      class="-my-2 inline-flex min-h-10 items-center py-2 pl-3 text-sm whitespace-normal text-foreground underline-offset-4 hover:underline"
      >{x.label}</a
    >
  {:else}
    <span class="block pl-3 text-sm text-foreground">{x.label}</span>
  {/if}
{/snippet}

<svelte:head
  ><title
    >{m.finance_books_tab_balance_sheet()} · {m.finance_books_title()}{p
      ? ` · ${p.businessName}`
      : ''}</title
  ></svelte:head
>

{#if p && books.access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.finance_books_tab_balance_sheet()} description={m.finance_books_bs_lead()}>
      {#snippet actions()}
        {#if books.access?.read}
          <BooksActions
            access={books.access}
            overview={books.overview.data}
            currency={books.currency}
            {exportCsv}
            exportName={`balance-sheet-${cur}-${asOf}.csv`}
          />
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if books.access?.read}<BooksTabs
            page={p}
            access={books.access}
            current="balance-sheet"
          />{/if}
      {/snippet}
    </PageHeader>

    {#if !books.access.read}
      <BooksGate page={p} access={books.access} />
    {:else}
      <BooksBody overview={books.overview} current="balance-sheet">
        {#if asOf}
          <div class="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div class="flex items-center gap-2" role="group" aria-labelledby="bs-as-of">
              <span id="bs-as-of" class="text-sm text-muted-foreground"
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
            <Button
              variant={compareAsOf ? 'secondary' : 'outline'}
              aria-pressed={!!compareAsOf}
              onclick={() => setQuery(page.url, { compare: compareAsOf ? null : lastYearEnd })}
              >{compareAsOf
                ? m.finance_books_bs_compare_off({ date: formatDateKey(compareAsOf) })
                : m.finance_books_bs_compare_last_year()}</Button
            >
          </div>
        {/if}

        {#if bs.isError && !bs.data}
          <ErrorState
            title={m.finance_books_error()}
            message={toPresentedError(bs.error).message}
            onRetry={() => bs.refetch()}
            class="items-start text-left"
          />
        {:else if bs.isPending}
          <div class="flex flex-col gap-10">
            <KpiGrid label={m.finance_ui_books_bs_summary()} loading>
              {#snippet lead()}
                <Kpi emphasis="lead" label={bsSectionLabel('assets')} value="" loading />
              {/snippet}
              <Kpi label={bsSectionLabel('liabilities')} value="" loading />
              <Kpi label={bsSectionLabel('equity')} value="" loading />
            </KpiGrid>
            <TableSkeleton
              label={m.finance_books_loading()}
              columns={[
                { label: m.finance_books_col_account() },
                { label: m.finance_books_col_balance(), numeric: true },
              ]}
              rows={8}
            />
          </div>
        {:else if s}
          {@const t = s.totals}
          {@const c = s.comparisonTotals}
          <div class={['flex flex-col gap-10', bs.isFetching && 'opacity-70']}>
            <KpiGrid label={m.finance_ui_books_bs_summary()}>
              {#snippet lead()}
                <Kpi
                  emphasis="lead"
                  label={m.finance_ui_books_bs_owns()}
                  amount={t.assets}
                  currency={cur}
                  sub={m.finance_ui_books_bs_on({ date: formatDateKey(s.asOf) })}
                  delta={delta(t.assets, c?.assets)}
                >
                  {#if funding.length}<MiniBar
                      label={m.finance_ui_books_bs_funded()}
                      segments={funding}
                    />{/if}
                </Kpi>
              {/snippet}
              <Kpi
                label={bsSectionLabel('liabilities')}
                amount={t.liabilities}
                currency={cur}
                delta={delta(t.liabilities, c?.liabilities, false)}
              />
              <Kpi
                label={bsSectionLabel('equity')}
                amount={t.equity}
                currency={cur}
                tone={t.equity < 0 ? 'destructive' : 'default'}
                delta={delta(t.equity, c?.equity)}
              />
            </KpiGrid>

            <div class="flex flex-col gap-2" data-balanced={t.balanced ? 'yes' : 'no'}>
              <p
                class={[
                  'inline-flex items-center gap-1.5 text-sm font-medium',
                  t.balanced ? 'text-success' : 'text-destructive',
                ]}
              >
                <Icon name={t.balanced ? 'check-circle' : 'x-circle'} size={16} />{t.balanced
                  ? m.finance_books_bs_balanced()
                  : m.finance_books_bs_not_balanced()}
              </p>
              <p class="text-sm text-muted-foreground tabular-nums">
                {m.finance_books_bs_identity({
                  assets: money(t.assets),
                  le: money(t.liabilitiesAndEquity),
                  date: formatDateKey(s.asOf),
                })}{s.pending > 0 ? ` ${m.finance_books_bs_pending({ count: s.pending })}` : ''}
              </p>
            </div>

            {#each s.sections as sec (sec.section)}
              <Section title={bsSectionLabel(sec.section)}>
                <div data-bs-section={sec.section}>
                  <DataTable
                    model={models[sec.section]}
                    label={bsSectionLabel(sec.section)}
                    stickyFirstColumn
                    exportFilename={null}
                  />
                </div>
              </Section>
            {/each}

            {#if s.checks.length}
              <Section title={m.finance_books_bs_checks()}>
                <ul class="divide-y border-y" data-bs-checks>
                  {#each s.checks as ck (ck.key)}
                    <li
                      class="flex min-h-14 flex-wrap items-center justify-between gap-2 py-3 text-sm"
                    >
                      <span class="text-foreground">{balanceCheckLabel(ck.key)}</span>
                      <span
                        class={[
                          'inline-flex items-center gap-1.5 tabular-nums',
                          ck.matches ? 'text-success' : 'text-warning-ink',
                        ]}
                        data-check={ck.key}
                        data-matches={ck.matches ? 'yes' : 'no'}
                        ><Icon
                          name={ck.matches ? 'check-circle' : 'warning'}
                          size={16}
                        />{ck.matches
                          ? m.finance_books_bs_check_ok({ amount: money(ck.books) })
                          : m.finance_books_bs_check_off({
                              books: money(ck.books),
                              source: money(ck.source),
                            })}</span
                      >
                    </li>
                  {/each}
                </ul>
                {#snippet footnote()}<p>{m.finance_books_bs_checks_note()}</p>{/snippet}
              </Section>
            {/if}
          </div>
        {/if}
      </BooksBody>
    {/if}
  </div>
{/if}

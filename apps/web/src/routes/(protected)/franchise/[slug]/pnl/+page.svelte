<script lang="ts">
  import {
    PNL_COMPARE_MODES,
    exportHqProfitAndLossCsv,
    fetchHqProfitAndLoss,
    formatDateKey,
    hqKeys,
    isBrandOwner,
    isDateKey,
    periodLabel,
    pnlCompareFrom,
    signedMoney,
    toPresentedError,
    toSectionState,
    type HqPnl,
    type HqPnlCurrency,
    type HqPnlOutlet,
    type HqPnlTotals,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Badge,
    Button,
    EmptyState,
    Icon,
    SegmentedControl,
    StatStrip,
    Table,
    cn,
    toast,
    type Stat,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { saveFile } from '$lib/files/save';
  import BooksRange from '$lib/finance/books/BooksRange.svelte';
  import { accountLabel } from '$lib/finance/books/labels';
  import {
    PNL_SECTION_ORDER,
    headlineMoney,
    isCostSection,
    marginText,
    pnlChange,
    pnlCompareLabel,
    pnlSectionLabel,
    pnlSectionTotalLabel,
    type PnlSection,
  } from '$lib/finance/books/pnl';
  import { setQuery } from '$lib/finance/expenses/url';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqTableSkeleton from '$lib/hq/HqTableSkeleton.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import { outletHref } from '$lib/hq/oversight';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Profit and loss (RX-44 `hq/profit-and-loss`): each outlet's P&L
   * from its own books (exactly its Books › Profit and loss for the days HQ
   * may read: from the first whole day after it joined), and the brand
   * total per currency, never added across currencies, with stock moved
   * between the outlets of the report taken out. Optionally beside the
   * previous period or the same dates last year. Closed periods are marked;
   * outlets not on Enterprise and franchisees sharing only the console are
   * named, never read. Money only for roles that see it.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();
  /** Brand books have no financial year of their own: April, as Indian outlets. */
  const FY_START_MONTH = 4;

  const params = $derived(page.url.searchParams);
  const q = $derived.by(() => {
    const from = params.get('from');
    const to = params.get('to');
    const range = from && to && isDateKey(from) && isDateKey(to) && from <= to;
    return {
      from: range ? from : null,
      to: range ? to : null,
      compare: pnlCompareFrom(params.get('compare')),
    };
  });

  const query = createQuery(() => ({
    queryKey: hqKeys.profitAndLoss(brand?.id ?? '', q),
    queryFn: () => fetchHqProfitAndLoss(client, brand!.id, q),
    enabled: !!brand,
    gcTime: 60_000,
  }));
  const section = $derived(
    toSectionState(query, {
      isEmpty: (d) =>
        d.outlets.length === 0 && d.notCovered.length === 0 && d.consoleOnly.length === 0,
    }),
  );
  const skeletonLabels = $derived([
    m.finance_books_pl_revenue(),
    m.finance_books_pl_gross_profit(),
    m.finance_books_pl_gross_margin(),
    m.finance_books_pl_net_profit(),
  ]);
  const compareOptions = $derived([
    { value: 'none', label: pnlCompareLabel(null) },
    ...PNL_COMPARE_MODES.map((c) => ({ value: c, label: pnlCompareLabel(c) })),
  ]);

  const periodText = (d: HqPnl, x: { from: string; to: string }) => periodLabel(x, d.today);
  const totalOf = (s: PnlSection, t: HqPnlTotals): string =>
    s === 'revenue'
      ? t.revenue
      : s === 'cost_of_sales'
        ? t.costOfSales
        : s === 'other_income'
          ? t.otherIncome
          : t.expenses;
  const n = (v: string | number | null | undefined) => Number(v ?? 0);

  function stats(c: HqPnlCurrency, multi: boolean): Stat[] {
    const t = c.consolidated;
    const p = c.comparison;
    const label = (one: string) =>
      multi ? m.hq_pl_stat_in({ label: one, currency: c.currency }) : one;
    return [
      {
        id: `revenue-${c.currency}`,
        label: label(m.finance_books_pl_revenue()),
        value: headlineMoney(t.revenue, c.currency),
        delta: p ? pnlChange(t.revenue, p.revenue) : null,
      },
      {
        id: `gross-${c.currency}`,
        label: label(m.finance_books_pl_gross_profit()),
        value: headlineMoney(t.grossProfit, c.currency),
        delta: p ? pnlChange(t.grossProfit, p.grossProfit) : null,
      },
      {
        id: `margin-${c.currency}`,
        label: label(m.finance_books_pl_gross_margin()),
        value: marginText(t.grossMarginPct),
      },
      {
        id: `net-${c.currency}`,
        label: label(
          n(t.netProfit) < 0 ? m.finance_books_pl_net_loss() : m.finance_books_pl_net_profit(),
        ),
        value: headlineMoney(t.netProfit, c.currency),
        delta: p ? pnlChange(t.netProfit, p.netProfit) : null,
      },
    ];
  }

  /** The columns, index-aligned with each row's `amounts` (`outletIds` order). */
  function outletsOf(d: HqPnl, c: HqPnlCurrency): HqPnlOutlet[] {
    const by = new Map(d.outlets.map((o) => [o.businessId, o]));
    return c.outletIds.map(
      (id) =>
        by.get(id) ?? {
          businessId: id,
          name: '—',
          kind: 'store',
          currency: c.currency,
          coverage: 'covered',
          graceUntil: null,
          link: null,
          from: null,
          comparisonFrom: null,
          lockedThrough: null,
          locked: false,
          booksOn: false,
          totals: null,
          comparison: null,
        },
    );
  }

  const booksHref = (d: HqPnl, o: HqPnlOutlet) =>
    outletHref(
      o.link,
      `/books/profit-and-loss?${new URLSearchParams({
        from: o.from ?? d.from,
        to: d.to,
        ...(d.compare ? { compare: d.compare } : {}),
      }).toString()}`,
    );

  /** Outlets whose figures start later than the period, or none at all, or are closed. */
  const notes = (d: HqPnl) =>
    d.outlets.filter((o) => o.from !== d.from || o.lockedThrough !== null || !o.booksOn);

  let exporting = $state(false);
  async function download(d: HqPnl) {
    if (!brand || exporting) return;
    exporting = true;
    const name = `hq-profit-and-loss-${d.from}-to-${d.to}.csv`;
    try {
      const blob = await exportHqProfitAndLossCsv(client, brand.id, {
        from: d.from,
        to: d.to,
        compare: d.compare,
      });
      await saveFile(blob, name);
      toast.success(m.finance_books_export_ready(), { description: name });
    } catch (e) {
      toast.error(m.finance_books_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }

  const stickyHead = 'sticky left-0 z-10 bg-background shadow-[inset_-1px_0_0_var(--border)]';
</script>

<svelte:head
  ><title
    >{brand
      ? m.hq_head({ page: m.hq_nav_pnl(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_pnl()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_pl_title()} lead={m.hq_pl_lead()} />
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <div class="flex flex-wrap items-center gap-2 pt-2">
    {#if query.data}
      <BooksRange
        from={query.data.from}
        to={query.data.to}
        today={query.data.today}
        fyStartMonth={FY_START_MONTH}
      />
    {/if}
    <div class="flex max-w-full flex-wrap items-center gap-2">
      <span id="hq-pl-compare" class="text-sm text-muted-foreground"
        >{m.finance_books_pl_compare_label()}</span
      >
      <SegmentedControl
        value={q.compare ?? 'none'}
        options={compareOptions}
        onValueChange={(v) => setQuery(page.url, { compare: v === 'none' ? null : v })}
        aria-labelledby="hq-pl-compare"
      />
    </div>
    {#if query.data?.money && query.data.currencies.length > 0}
      <Button
        variant="outline"
        class="sm:ml-auto"
        disabled={exporting}
        onclick={() => query.data && download(query.data)}
        ><Icon name="download" />{exporting
          ? m.finance_books_exporting()
          : m.finance_export_csv()}</Button
      >
    {/if}
  </div>

  <SectionView
    state={section}
    noun={m.hq_pl_noun()}
    onRetry={() => query.refetch()}
    retrying={query.isFetching}
  >
    {#snippet loading()}<HqTableSkeleton labels={skeletonLabels} columns={4} rows={8} />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="books" title={m.hq_no_outlets_title()} />
    {/snippet}
    {#snippet data(d)}
      <div
        class={cn('flex flex-col gap-10', query.isFetching && 'opacity-70')}
        data-testid="hq-pnl"
      >
        {#if !d.money}
          <Alert tone="info" title={m.hq_pl_no_money_title()}>{m.hq_pl_no_money_body()}</Alert>
          <ul class="flex flex-col divide-y border-y">
            {#each d.outlets as o (o.businessId)}
              <li class="flex min-h-11 items-center py-2 text-sm text-foreground">{o.name}</li>
            {/each}
          </ul>
        {:else if d.currencies.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.hq_pl_none()}
          </p>
        {/if}

        {#each d.currencies as c (c.currency)}
          {@const cols = outletsOf(d, c)}
          {@const cmp = c.comparison}
          {@const multi = d.currencies.length > 1}
          <section
            aria-labelledby={`hq-pl-${c.currency}`}
            class="flex flex-col gap-6"
            data-currency={c.currency}
          >
            <h2 id={`hq-pl-${c.currency}`} class="text-[0.9375rem] font-semibold text-foreground">
              {multi ? m.hq_pl_block_title_in({ currency: c.currency }) : m.hq_pl_block_title()}
              <span class="font-normal text-muted-foreground"
                >· {periodText(d, d)}{cmp && d.comparisonFrom && d.comparisonTo
                  ? ` · ${m.hq_pl_vs({ period: periodText(d, { from: d.comparisonFrom, to: d.comparisonTo }) })}`
                  : ''}</span
              >
            </h2>
            <StatStrip stats={stats(c, multi)} />

            <Table.Root
              label={multi ? m.hq_pl_table_in({ currency: c.currency }) : m.hq_pl_table()}
            >
              <Table.Header>
                <Table.Row>
                  <Table.Head class={stickyHead}>{m.finance_books_col_account()}</Table.Head>
                  {#each cols as o (o.businessId)}
                    {@const href = booksHref(d, o)}
                    <Table.Head
                      numeric
                      class="min-w-28 whitespace-normal"
                      data-outlet-col={o.businessId}
                    >
                      {#if href}
                        <Button
                          variant="link"
                          {href}
                          title={m.hq_pl_open_books({ name: o.name })}
                          class="h-auto min-h-11 justify-end p-0 text-right whitespace-normal"
                          >{o.name}</Button
                        >
                      {:else}
                        {o.name}
                      {/if}
                      {#if o.locked}<span class="block text-xs font-normal text-muted-foreground"
                          >{m.hq_pl_closed()}</span
                        >{/if}
                    </Table.Head>
                  {/each}
                  <Table.Head numeric class="min-w-28">{m.hq_pl_col_eliminated()}</Table.Head>
                  <Table.Head numeric class="min-w-28">{m.hq_pl_col_brand()}</Table.Head>
                  {#if cmp}<Table.Head numeric class="min-w-28">{m.hq_pl_col_compare()}</Table.Head
                    >{/if}
                </Table.Row>
              </Table.Header>
              {#each PNL_SECTION_ORDER as s (s)}
                {@const rows = c.rows.filter((r) => r.section === s)}
                {#if rows.length > 0}
                  <!-- One body per section: its rowgroup header covers only its rows. -->
                  <Table.Body class="[&>tr:last-child]:border-b">
                    <Table.Row data-section={s}>
                      <Table.Head
                        scope="rowgroup"
                        class={cn(
                          stickyHead,
                          'h-11 pt-5 text-[0.9375rem] font-semibold text-foreground',
                        )}>{pnlSectionLabel(s)}</Table.Head
                      >
                      <Table.Cell colspan={cols.length + (cmp ? 3 : 2)}></Table.Cell>
                    </Table.Row>
                    {#each rows as r (r.key)}
                      <Table.Row data-row={r.key}>
                        <Table.Head
                          scope="row"
                          class={cn(
                            stickyHead,
                            'max-w-36 text-sm font-normal whitespace-normal text-foreground sm:max-w-48 lg:max-w-64',
                          )}>{accountLabel(r)}</Table.Head
                        >
                        {#each r.amounts as a, i (cols[i]?.businessId ?? i)}
                          <Table.Cell numeric
                            >{n(a) === 0 ? '' : signedMoney(a, c.currency)}</Table.Cell
                          >
                        {/each}
                        <Table.Cell numeric class="text-muted-foreground"
                          >{n(r.eliminated) === 0
                            ? ''
                            : signedMoney(r.eliminated, c.currency)}</Table.Cell
                        >
                        <Table.Cell numeric class="font-medium" data-consolidated
                          >{signedMoney(r.consolidated, c.currency)}</Table.Cell
                        >
                        {#if cmp}
                          {@const ch = pnlChange(r.consolidated, r.comparison, isCostSection(s))}
                          <Table.Cell numeric class="text-muted-foreground">
                            <span class="block">{signedMoney(r.comparison ?? 0, c.currency)}</span>
                            {#if ch}<span
                                class={cn(
                                  'block text-xs',
                                  ch.tone === 'success' && 'text-success',
                                  ch.tone === 'destructive' && 'text-destructive',
                                )}>{ch.text}</span
                              >{/if}
                          </Table.Cell>
                        {/if}
                      </Table.Row>
                    {/each}
                    <Table.Row data-total={s}>
                      <Table.Head
                        scope="row"
                        class={cn(stickyHead, 'font-medium whitespace-normal text-foreground')}
                        >{pnlSectionTotalLabel(s)}</Table.Head
                      >
                      {#each cols as o (o.businessId)}
                        <Table.Cell numeric class="font-medium"
                          >{o.totals
                            ? signedMoney(totalOf(s, o.totals), c.currency)
                            : '—'}</Table.Cell
                        >
                      {/each}
                      <Table.Cell numeric class="text-muted-foreground"
                        >{signedMoney(totalOf(s, c.eliminations), c.currency)}</Table.Cell
                      >
                      <Table.Cell numeric class="font-semibold"
                        >{signedMoney(totalOf(s, c.consolidated), c.currency)}</Table.Cell
                      >
                      {#if cmp}<Table.Cell numeric class="text-muted-foreground"
                          >{signedMoney(totalOf(s, cmp), c.currency)}</Table.Cell
                        >{/if}
                    </Table.Row>
                  </Table.Body>
                {/if}
                {#if s === 'cost_of_sales'}
                  <Table.Body>
                    <Table.Row class="border-t-2 border-foreground/80" data-gross-profit>
                      <Table.Head
                        scope="row"
                        class={cn(stickyHead, 'font-semibold text-foreground')}
                        >{m.finance_books_pl_gross_profit()}</Table.Head
                      >
                      {#each cols as o (o.businessId)}
                        <Table.Cell numeric class="font-semibold">
                          <span class="block"
                            >{o.totals ? signedMoney(o.totals.grossProfit, c.currency) : '—'}</span
                          >
                          <span class="block text-xs font-normal text-muted-foreground"
                            >{marginText(o.totals?.grossMarginPct)}</span
                          >
                        </Table.Cell>
                      {/each}
                      <Table.Cell numeric class="text-muted-foreground"
                        >{signedMoney(c.eliminations.grossProfit, c.currency)}</Table.Cell
                      >
                      <Table.Cell numeric class="font-semibold" data-brand-gross>
                        <span class="block"
                          >{signedMoney(c.consolidated.grossProfit, c.currency)}</span
                        >
                        <span class="block text-xs font-normal text-muted-foreground"
                          >{marginText(c.consolidated.grossMarginPct)}</span
                        >
                      </Table.Cell>
                      {#if cmp}
                        <Table.Cell numeric class="text-muted-foreground">
                          <span class="block">{signedMoney(cmp.grossProfit, c.currency)}</span>
                          <span class="block text-xs">{marginText(cmp.grossMarginPct)}</span>
                        </Table.Cell>
                      {/if}
                    </Table.Row>
                  </Table.Body>
                {/if}
              {/each}
              <tfoot>
                <tr class="border-t-2 border-foreground/80" data-net-profit>
                  <th
                    scope="row"
                    class={cn(
                      stickyHead,
                      'h-14 pr-3 text-left text-base font-semibold text-foreground',
                    )}
                    >{n(c.consolidated.netProfit) < 0
                      ? m.finance_books_pl_net_loss()
                      : m.finance_books_pl_net_profit()}</th
                  >
                  {#each cols as o (o.businessId)}
                    <td class="px-3 text-right font-semibold whitespace-nowrap tabular-nums"
                      >{o.totals ? signedMoney(o.totals.netProfit, c.currency) : '—'}</td
                    >
                  {/each}
                  <td class="px-3 text-right whitespace-nowrap text-muted-foreground tabular-nums"
                    >{signedMoney(c.eliminations.netProfit, c.currency)}</td
                  >
                  <td
                    class="px-3 text-right text-lg font-semibold whitespace-nowrap tabular-nums last:pr-0"
                    data-brand-net>{signedMoney(c.consolidated.netProfit, c.currency)}</td
                  >
                  {#if cmp}<td
                      class="pl-3 text-right whitespace-nowrap text-muted-foreground tabular-nums"
                      >{signedMoney(cmp.netProfit, c.currency)}</td
                    >{/if}
                </tr>
              </tfoot>
            </Table.Root>
          </section>
        {/each}

        {#if d.money && d.currencies.length > 0}
          <p class="max-w-3xl text-[0.8125rem] text-muted-foreground">{m.hq_pl_note()}</p>
        {/if}

        {#if notes(d).length > 0}
          <section
            aria-labelledby="hq-pl-notes"
            class="flex flex-col gap-2"
            data-testid="hq-pl-notes"
          >
            <h2 id="hq-pl-notes" class="text-sm font-medium text-foreground">
              {m.hq_pl_notes_title()}
            </h2>
            <ul class="flex flex-col divide-y border-y">
              {#each notes(d) as o (o.businessId)}
                <li
                  class="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm"
                >
                  <span class="truncate text-foreground">{o.name}</span>
                  <span class="flex flex-wrap items-center gap-2 text-muted-foreground">
                    {#if o.from === null}
                      <span>{m.hq_pl_joined_after()}</span>
                    {:else if o.from !== d.from}
                      <span>{m.hq_pl_from({ date: formatDateKey(o.from) })}</span>
                    {/if}
                    {#if o.lockedThrough}
                      <Badge
                        >{m.hq_pl_closed_through({ date: formatDateKey(o.lockedThrough) })}</Badge
                      >
                    {/if}
                    {#if !o.booksOn}
                      <span data-books-off>{m.hq_books_off_at_outlet()}</span>
                    {/if}
                  </span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if d.consoleOnly.length > 0}
          <section
            aria-labelledby="hq-pl-console"
            class="flex flex-col gap-2"
            data-testid="hq-console-only"
          >
            <h2 id="hq-pl-console" class="text-sm font-medium text-foreground">
              {m.hq_pl_console_title()}
            </h2>
            <p class="text-sm text-muted-foreground">{m.hq_pl_console_body()}</p>
            <ul class="flex flex-col divide-y border-y">
              {#each d.consoleOnly as o (o.businessId)}
                <li class="flex min-h-11 items-center justify-between gap-3 py-2 text-sm">
                  <span class="truncate text-muted-foreground">{o.name}</span>
                  <Badge>{m.hq_pu_console_badge()}</Badge>
                </li>
              {/each}
            </ul>
          </section>
        {/if}
        <NotCoveredList outlets={d.notCovered} />
      </div>
    {/snippet}
  </SectionView>
{/if}

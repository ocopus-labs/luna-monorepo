<script lang="ts">
  import {
    exportHqBalanceSheetCsv,
    fetchHqBalanceSheet,
    formatDateKey,
    formatMoney,
    hqKeys,
    isBrandOwner,
    isDateKey,
    toPresentedError,
    toSectionState,
    type HqBalanceSheet,
    type HqBalanceSheetCurrency,
    type HqBalanceSheetOutlet,
    type HqBalanceSheetRow,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    Alert,
    Badge,
    Button,
    DateStepper,
    EmptyState,
    Icon,
    Table,
    cn,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import { publicEnv } from '$lib/env';
  import { saveFile } from '$lib/files/save';
  import { accountLabel, bsLineLabel, bsSectionLabel, groupLabel } from '$lib/finance/books/labels';
  import { setQuery } from '$lib/finance/expenses/url';
  import CoverageHeader from '$lib/hq/CoverageHeader.svelte';
  import HqTableSkeleton from '$lib/hq/HqTableSkeleton.svelte';
  import NotCoveredList from '$lib/hq/NotCoveredList.svelte';
  import { outletHref } from '$lib/hq/oversight';
  import SectionView from '$lib/section/SectionView.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * HQ › Balance sheet (RX-45 `hq/balance-sheet`): each outlet's balance
   * sheet from its own books as at a date (exactly its Books › Balance
   * sheet), and the brand per currency, never added across currencies. The
   * branch accounts between the outlets shown are merged into one row: they
   * cancel, and what is left is goods still on the road. Outlets not on
   * Enterprise and franchisees sharing only the console are named, never
   * read; an outlet that joined after the date is left out. Money only for
   * roles that see it.
   */
  let { data }: PageProps = $props();
  const brand = $derived(data.outcome === 'ok' ? data.brand : null);
  const coverage = $derived(data.outcome === 'ok' ? data.coverage : null);
  const client = browserStaffClient();
  const env = publicEnv();
  const asOfParam = $derived.by(() => {
    const a = page.url.searchParams.get('asOf');
    return a && isDateKey(a) ? a : null;
  });

  const query = createQuery(() => ({
    queryKey: hqKeys.balanceSheet(brand?.id ?? '', asOfParam),
    queryFn: () => fetchHqBalanceSheet(client, brand!.id, asOfParam),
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
    m.finance_books_bs_assets(),
    m.finance_books_bs_liabilities(),
    m.finance_books_bs_equity(),
  ]);

  function outletsOf(d: HqBalanceSheet, c: HqBalanceSheetCurrency): HqBalanceSheetOutlet[] {
    const by = new Map(d.outlets.map((o) => [o.businessId, o]));
    return c.outletIds.flatMap((id) => {
      const o = by.get(id);
      return o ? [o] : [];
    });
  }
  const money = (v: string | number, currency: string) => formatMoney(Number(v), currency);
  const rowName = (r: HqBalanceSheetRow) =>
    r.kind === 'account' ? accountLabel({ code: r.code, name: r.name }) : bsLineLabel(r.kind);
  const sections = ['assets', 'liabilities', 'equity'] as const;
  const totalFor = (c: HqBalanceSheetCurrency, s: (typeof sections)[number]) =>
    s === 'assets'
      ? c.consolidated.assets
      : s === 'liabilities'
        ? c.consolidated.liabilities
        : c.consolidated.equity;
  const booksHref = (d: HqBalanceSheet, o: HqBalanceSheetOutlet) =>
    outletHref(o.link, `/books/balance-sheet?${new URLSearchParams({ asOf: d.asOf }).toString()}`);

  let exporting = $state(false);
  async function download(d: HqBalanceSheet) {
    if (!brand || exporting) return;
    exporting = true;
    const name = `hq-balance-sheet-${d.asOf}.csv`;
    try {
      await saveFile(await exportHqBalanceSheetCsv(client, brand.id, d.asOf), name);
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
      ? m.hq_head({ page: m.hq_nav_bs(), brand: brand.name, app: env.PUBLIC_APP_NAME })
      : m.hq_nav_bs()}</title
  ></svelte:head
>

{#if brand}
  <PageHeader class="pb-0 sm:pb-0" title={m.hq_bs_title()} lead={m.hq_bs_lead()} />
  {#if coverage}<CoverageHeader {coverage} owner={isBrandOwner(brand.role)} />{/if}

  <div class="flex flex-wrap items-center gap-2 pt-2">
    {#if query.data}
      <div class="flex items-center gap-2" role="group" aria-labelledby="hq-bs-as-of">
        <span id="hq-bs-as-of" class="text-sm text-muted-foreground">{m.finance_books_as_of()}</span
        >
        <DateStepper
          value={query.data.asOf}
          today={query.data.today}
          max={query.data.today}
          format={(k) => formatDateKey(k)}
          onchange={(k) => setQuery(page.url, { asOf: k === query.data?.today ? null : k })}
        />
      </div>
    {/if}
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
    noun={m.hq_bs_noun()}
    onRetry={() => query.refetch()}
    retrying={query.isFetching}
  >
    {#snippet loading()}<HqTableSkeleton labels={skeletonLabels} columns={4} rows={8} />{/snippet}
    {#snippet empty()}
      <EmptyState align="start" icon="books" title={m.hq_no_outlets_title()} />
    {/snippet}
    {#snippet data(d)}
      <div class={cn('flex flex-col gap-10', query.isFetching && 'opacity-70')} data-testid="hq-bs">
        {#if !d.money}
          <Alert tone="info" title={m.hq_pl_no_money_title()}>{m.hq_pl_no_money_body()}</Alert>
          <ul class="flex flex-col divide-y border-y">
            {#each d.outlets as o (o.businessId)}
              <li class="flex min-h-11 items-center py-2 text-sm text-foreground">{o.name}</li>
            {/each}
          </ul>
        {:else if d.currencies.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">{m.hq_bs_none()}</p>
        {/if}

        {#each d.currencies as c (c.currency)}
          {@const cols = outletsOf(d, c)}
          {@const multi = d.currencies.length > 1}
          <section
            aria-labelledby={`hq-bs-${c.currency}`}
            class="flex flex-col gap-4"
            data-currency={c.currency}
          >
            <h2 id={`hq-bs-${c.currency}`} class="text-[0.9375rem] font-semibold text-foreground">
              {multi ? m.hq_bs_block_title_in({ currency: c.currency }) : m.hq_bs_block_title()}
              <span class="font-normal text-muted-foreground">· {formatDateKey(d.asOf)}</span>
            </h2>
            <Alert tone={c.consolidated.balanced ? 'success' : 'destructive'}>
              <span class="tabular-nums" data-brand-identity
                >{m.finance_books_bs_identity({
                  assets: money(c.consolidated.assets, c.currency),
                  le: money(c.consolidated.liabilitiesAndEquity, c.currency),
                  date: formatDateKey(d.asOf),
                })}</span
              >
            </Alert>
            <Table.Root
              label={multi ? m.hq_bs_table_in({ currency: c.currency }) : m.hq_bs_table()}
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
                    </Table.Head>
                  {/each}
                  <Table.Head numeric class="min-w-28">{m.hq_bs_col_brand()}</Table.Head>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {#each sections as s (s)}
                  <Table.Row>
                    <Table.Head
                      scope="rowgroup"
                      class={cn(stickyHead, 'pt-5 font-semibold text-foreground')}
                      >{bsSectionLabel(s)}</Table.Head
                    >
                    <Table.Cell colspan={cols.length + 1}></Table.Cell>
                  </Table.Row>
                  {#each c.rows.filter((r) => r.section === s) as r (r.key)}
                    <Table.Row data-row={r.key}>
                      <Table.Head
                        scope="row"
                        class={cn(stickyHead, 'pl-4 font-normal whitespace-normal')}
                      >
                        <span class="flex flex-col">
                          <span class="text-foreground">{rowName(r)}</span>
                          <span class="text-xs text-muted-foreground">{groupLabel(r.group)}</span>
                        </span>
                      </Table.Head>
                      {#each r.amounts as a, i (i)}
                        <Table.Cell numeric>{money(a, c.currency)}</Table.Cell>
                      {/each}
                      <Table.Cell numeric class="font-medium"
                        >{money(r.outletTotal, c.currency)}</Table.Cell
                      >
                    </Table.Row>
                  {/each}
                  <Table.Row>
                    <Table.Head scope="row" class={cn(stickyHead, 'font-semibold text-foreground')}
                      >{m.finance_books_bs_total({ section: bsSectionLabel(s) })}</Table.Head
                    >
                    {#each cols as o (o.businessId)}
                      <Table.Cell numeric class="text-muted-foreground"
                        >{o.totals
                          ? money(
                              s === 'assets'
                                ? o.totals.assets
                                : s === 'liabilities'
                                  ? o.totals.liabilities
                                  : o.totals.equity,
                              c.currency,
                            )
                          : ''}</Table.Cell
                      >
                    {/each}
                    <Table.Cell numeric class="font-semibold"
                      >{money(totalFor(c, s), c.currency)}</Table.Cell
                    >
                  </Table.Row>
                {/each}
              </Table.Body>
            </Table.Root>
            <p class="text-sm text-muted-foreground" data-eliminated>
              {m.hq_bs_eliminated({
                eliminated: money(c.eliminated, c.currency),
                difference: money(c.interBranchDifference, c.currency),
              })}
            </p>
          </section>
        {/each}

        {#if d.outlets.some((o) => !o.included || !o.booksOn || o.lockedThrough)}
          <section aria-labelledby="hq-bs-notes" class="flex flex-col gap-2">
            <h2 id="hq-bs-notes" class="text-sm font-medium text-foreground">
              {m.hq_pl_notes_title()}
            </h2>
            <ul class="flex flex-col divide-y border-y">
              {#each d.outlets.filter((o) => !o.included || !o.booksOn || o.lockedThrough) as o (o.businessId)}
                <li
                  class="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm"
                >
                  <span class="truncate text-foreground">{o.name}</span>
                  <span class="flex flex-wrap items-center gap-2 text-muted-foreground">
                    {#if !o.included}<span>{m.hq_bs_joined_after()}</span>{/if}
                    {#if !o.booksOn}<span>{m.hq_books_off_at_outlet()}</span>{/if}
                    {#if o.lockedThrough}
                      <Badge
                        >{m.hq_pl_closed_through({ date: formatDateKey(o.lockedThrough) })}</Badge
                      >
                    {/if}
                  </span>
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        {#if d.consoleOnly.length > 0}
          <section aria-labelledby="hq-bs-console" class="flex flex-col gap-2">
            <h2 id="hq-bs-console" class="text-sm font-medium text-foreground">
              {m.hq_pl_console_title()}
            </h2>
            <ul class="flex flex-col divide-y border-y">
              {#each d.consoleOnly as o (o.businessId)}
                <li class="flex min-h-11 items-center py-2 text-sm text-foreground">{o.name}</li>
              {/each}
            </ul>
          </section>
        {/if}
        {#if d.notCovered.length > 0}<NotCoveredList outlets={d.notCovered} />{/if}
        <p class="max-w-3xl text-sm leading-6 text-muted-foreground">{m.hq_bs_rule()}</p>
      </div>
    {/snippet}
  </SectionView>
{/if}

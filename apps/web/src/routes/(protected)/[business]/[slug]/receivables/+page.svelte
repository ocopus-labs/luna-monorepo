<script lang="ts">
  import {
    fetchReceivables,
    formatDateKey,
    formatMoney,
    receivableKeys,
    toSectionState,
    type CustomerReceivable,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    EmptyState,
    Field,
    Icon,
    Input,
    Select,
    Skeleton,
    StatStrip,
    Table,
    cn,
    type Stat,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import {
    AGEING_BUCKETS,
    absMoney,
    ageingBucketLabel,
    isNegative,
    isZero,
  } from '$lib/inventory/payables';
  import { RECEIVABLE_FILTERS, type ReceivableFilterId } from '$lib/receivables/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Finance › Receivables (RX-31): what customers owe on account, most
   * overdue first, with the ageing by days past the due date (business
   * calendar). Credits (advances, bills returned after they were paid) are
   * their own column, so the ageing less credits is the balance. MANAGER+
   * and the accountant; STAFF never (money). Search and filter live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.receivables);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const filter = $derived<ReceivableFilterId>(
    RECEIVABLE_FILTERS.find((f) => f.id === params.get('filter'))?.id ?? 'all',
  );
  const q = $derived(params.get('q') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived({
    filter,
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const list = createQuery(() => ({
    queryKey: receivableKeys.list(p?.businessId ?? '', filters),
    queryFn: () => fetchReceivables(client, p!.businessId, filters),
    enabled: !!p && !!access?.read,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchReceivables>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const filtered = $derived(filter !== 'all' || !!q);
  const section = $derived(
    toSectionState(list, { isEmpty: (d) => d.customers.length === 0 && !filtered }),
  );
  const filterOptions = $derived(
    RECEIVABLE_FILTERS.map((f) => ({ value: f.id, label: f.label() })),
  );
  const totals = $derived(list.data?.totals[0] ?? null);
  const money = (v: string | null | undefined) =>
    v == null || !p ? '—' : formatMoney(v, totals?.currency ?? p.currency);
  /** Below zero the business owes the customer (a credit). */
  const balanceText = (v: string) =>
    isNegative(v) ? m.finance_recv_credit_of({ amount: money(absMoney(v)) }) : money(v);
  const stats = $derived<Stat[]>(
    totals
      ? [
          { id: 'balance', label: m.finance_recv_total_owed(), value: balanceText(totals.balance) },
          { id: 'overdue', label: m.finance_recv_overdue(), value: money(totals.overdue) },
          { id: 'credit', label: m.finance_recv_credits(), value: money(totals.credit) },
          { id: 'customers', label: m.finance_recv_customers(), value: String(totals.customers) },
        ]
      : [],
  );

  function setParam(key: string, value: string) {
    const url = new URL(page.url);
    if (value && !(key === 'filter' && value === 'all')) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  let search = $derived(q);
  let timer: ReturnType<typeof setTimeout> | undefined;
  function onSearch(v: string) {
    search = v;
    clearTimeout(timer);
    timer = setTimeout(() => setParam('q', v.trim()), 300);
  }
  $effect(() => () => clearTimeout(timer));

  const detail = (r: CustomerReceivable) => `${p!.tenant}/receivables/${r.customerId}`;
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(list.data?.total ?? 0);
</script>

<svelte:head><title>{m.finance_recv_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_recv_title()}
    body={m.finance_recv_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          {m.finance_recv_title()}
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">{m.finance_recv_lead()}</p>
      </div>
      <!-- RX-31b: Finance › Receivables › Receipts -->
      <Button variant="outline" href={`${p.tenant}/receivables/receipts`} data-receipts-link
        ><Icon name="receipts" size={16} />{m.finance_recv_receipts_title()}</Button
      >
    </header>

    {#if totals}
      <section class="flex flex-col gap-4" aria-labelledby="recv-totals">
        <h2 id="recv-totals" class="sr-only">{m.finance_recv_total_owed()}</h2>
        <StatStrip {stats} />
        <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-5">
          {#each AGEING_BUCKETS as b (b)}
            <div class="flex flex-col gap-0.5 border-b pb-2">
              <dt class="text-xs text-muted-foreground">{ageingBucketLabel(b)}</dt>
              <dd
                class={cn(
                  'tabular-nums',
                  b === 'd90_plus' && !isZero(totals.ageing[b]) && 'font-medium text-destructive',
                )}
              >
                {money(totals.ageing[b])}
              </dd>
            </div>
          {/each}
        </dl>
        <p class="text-xs text-muted-foreground">
          {m.finance_recv_as_of({ date: formatDateKey(list.data?.asOf ?? '') })}
        </p>
      </section>
    {/if}

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">{m.finance_recv_search()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.finance_recv_search()}
        />
      </Field.Root>
      <Select
        aria-label={`${m.finance_recv_filter()}: ${filterOptions.find((o) => o.value === filter)?.label ?? ''}`}
        value={filter}
        options={filterOptions}
        onValueChange={(v) => setParam('filter', v)}
        class="w-full sm:w-48"
      />
    </div>

    <SectionView
      state={section}
      noun={m.finance_recv_noun()}
      featureLabel={m.finance_recv_title()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24 max-md:hidden" /><Skeleton
                class="ml-auto h-4 w-20"
              />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="receipts"
          align="start"
          title={m.finance_recv_empty_title()}
          description={m.finance_recv_empty_desc()}
        />
      {/snippet}
      {#snippet data(d)}
        {#if d.customers.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.finance_recv_no_match()}
          </p>
        {:else}
          <Table.Root
            caption={m.finance_recv_caption()}
            rowNavigation
            class={cn('max-md:hidden', list.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.finance_recv_col_customer()}</Table.Head>
                <Table.Head numeric>{m.finance_recv_col_balance()}</Table.Head>
                <Table.Head numeric>{m.finance_recv_overdue()}</Table.Head>
                {#each AGEING_BUCKETS as b (b)}
                  <Table.Head numeric class="max-xl:hidden">{ageingBucketLabel(b)}</Table.Head>
                {/each}
                <Table.Head numeric class="max-lg:hidden">{m.finance_recv_col_limit()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.customers as r (r.customerId)}
                <Table.Row>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={detail(r)}
                      data-row-primary
                      class="h-auto min-h-11 p-0 font-medium text-foreground">{r.name}</Button
                    >
                    {#if r.oldestDue}
                      <span class="block text-xs text-muted-foreground tabular-nums"
                        >{m.finance_recv_oldest_due({ date: formatDateKey(r.oldestDue) })}</span
                      >
                    {/if}
                  </Table.Cell>
                  <Table.Cell numeric class="font-medium">{balanceText(r.balance)}</Table.Cell>
                  <Table.Cell
                    numeric
                    class={cn(!isZero(r.overdue) && 'font-medium text-destructive')}
                    >{money(r.overdue)}</Table.Cell
                  >
                  {#each AGEING_BUCKETS as b (b)}
                    <Table.Cell numeric class="text-muted-foreground max-xl:hidden"
                      >{isZero(r.ageing[b]) ? '—' : money(r.ageing[b])}</Table.Cell
                    >
                  {/each}
                  <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                    >{r.creditLimit === null
                      ? m.finance_recv_no_credit()
                      : money(r.creditLimit)}</Table.Cell
                  >
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul
            class={cn('divide-y border-y md:hidden', list.isFetching && 'opacity-70')}
            aria-label={m.finance_recv_title()}
          >
            {#each d.customers as r (r.customerId)}
              <li>
                <Button
                  variant="ghost"
                  href={detail(r)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{r.name}</span
                    >
                    {#if !isZero(r.overdue)}
                      <span class="truncate text-xs text-destructive tabular-nums"
                        >{m.finance_recv_overdue()} · {money(r.overdue)}</span
                      >
                    {/if}
                  </span>
                  <span class="shrink-0 text-sm text-foreground tabular-nums"
                    >{balanceText(r.balance)}</span
                  >
                </Button>
              </li>
            {/each}
          </ul>
          {#if total > PAGE_SIZE}
            <nav class="flex items-center justify-end gap-2" aria-label={m.inv_pages()}>
              <Button variant="outline" size="sm" disabled={pageNo <= 1} href={pageHref(pageNo - 1)}
                ><Icon name="chevron-left" size={16} />{m.inv_previous()}</Button
              >
              <Button
                variant="outline"
                size="sm"
                disabled={pageNo * PAGE_SIZE >= total}
                href={pageHref(pageNo + 1)}
                >{m.inv_next()}<Icon name="chevron-right" size={16} /></Button
              >
            </nav>
          {/if}
        {/if}
      {/snippet}
    </SectionView>
  </div>
{/if}

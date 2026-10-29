<script lang="ts">
  import {
    fetchPayables,
    formatDateKey,
    formatMoney,
    purchasingKeys,
    toSectionState,
    type SupplierPayable,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    cn,
    EmptyState,
    Field,
    Icon,
    Input,
    PageHeader,
    Select,
    Skeleton,
    StatStrip,
    Table,
    type Stat,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import {
    AGEING_BUCKETS,
    PAYABLE_FILTERS,
    absMoney,
    ageingBucketLabel,
    isNegative,
    isZero,
    type PayableFilterId,
  } from '$lib/inventory/payables';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import PlanLockedNotice from '$lib/billing/PlanLockedNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Payables (RX-07): what the business owes each supplier, most overdue
   * first, with the ageing by days past the due date (business calendar).
   * Credits (advances, debit notes without a bill) are their own column, so
   * the ageing less credits is the balance. Search and filter live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const filter = $derived<PayableFilterId>(
    PAYABLE_FILTERS.find((f) => f.id === params.get('filter'))?.id ?? 'all',
  );
  const q = $derived(params.get('q') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived({
    filter,
    ...(q ? { q } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const payables = createQuery(() => ({
    queryKey: purchasingKeys.payables(p?.businessId ?? '', filters),
    queryFn: () => fetchPayables(client, p!.businessId, filters),
    enabled: !!p && !!access?.payables,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchPayables>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const filtered = $derived(filter !== 'all' || !!q);
  const section = $derived(
    toSectionState(payables, { isEmpty: (d) => d.suppliers.length === 0 && !filtered }),
  );
  const featureHref = $derived(
    p && access?.canEnableFeature ? `${p.tenant}/settings/features` : null,
  );
  const filterOptions = $derived(PAYABLE_FILTERS.map((f) => ({ value: f.id, label: f.label() })));
  const totals = $derived(payables.data?.totals[0] ?? null);
  const money = (v: string | null | undefined) =>
    v == null || !p ? '—' : formatMoney(v, totals?.currency ?? p.currency);
  /** A balance below zero is what the supplier owes back (a credit). */
  const balanceText = (v: string) =>
    isNegative(v) ? m.inv_pay_credit_of({ amount: money(absMoney(v)) }) : money(v);
  const stats = $derived<Stat[]>(
    totals
      ? [
          { id: 'balance', label: m.inv_pay_total_owed(), value: balanceText(totals.balance) },
          { id: 'overdue', label: m.inv_pay_overdue(), value: money(totals.overdue) },
          { id: 'credit', label: m.inv_pay_credits(), value: money(totals.credit) },
          {
            id: 'suppliers',
            label: m.inv_pay_suppliers(),
            value: String(totals.suppliers),
          },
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

  const detail = (r: SupplierPayable) => `${p!.tenant}/inventory/payables/${r.supplier.id}`;
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(payables.data?.total ?? 0);
  const payHref = $derived(p ? `${p.tenant}/inventory/payables/pay` : '');
  const paymentsHref = $derived(p ? `${p.tenant}/inventory/payables/payments` : '');
</script>

<svelte:head
  ><title>{m.inv_tab_payables()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.payables}
  <PageHeader title={m.inv_tab_payables()} description={m.inv_pay_lead()}>
    {#snippet tabs()}<InventoryTabs page={p} {access} current="payables" />{/snippet}
  </PageHeader>
  {#if access.reason === 'plan'}
    <PlanLockedNotice feature="purchasing" tenant={p.tenant} owner={access.canEnableFeature} />
  {:else}
    <StateNotice
      icon={access.reason === 'feature_disabled' ? 'lock' : 'forbidden'}
      title={access.reason === 'feature_disabled' ? m.inv_off_title() : m.inv_po_forbidden_title()}
      body={access.reason === 'feature_disabled'
        ? m.inv_po_off_body()
        : m.inv_pay_forbidden({ business: p.businessName })}
      href={featureHref}
      action={m.inv_open_features()}
    />
  {/if}
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_payables()} description={m.inv_pay_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="payables" />{/snippet}
      {#snippet actions()}
        {#if access.vendorPayments}
          <Button variant="outline" href={paymentsHref} class="max-sm:hidden"
            >{m.inv_pay_payments()}</Button
          >
        {/if}
        {#if access.recordPayment}
          <Button href={payHref} class="max-sm:hidden"
            ><Icon name="plus" size={16} />{m.inv_pay_record()}</Button
          >
        {/if}
      {/snippet}
    </PageHeader>

    {#if totals}
      <section class="flex flex-col gap-4" aria-labelledby="pay-totals">
        <h2 id="pay-totals" class="sr-only">{m.inv_pay_totals_heading()}</h2>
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
          {m.inv_pay_as_of({ date: formatDateKey(payables.data?.asOf ?? '') })}
        </p>
      </section>
    {/if}

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-64">
        <Field.Label class="sr-only">{m.inv_pay_search()}</Field.Label>
        <Input
          type="search"
          value={search}
          oninput={(e) => onSearch(e.currentTarget.value)}
          placeholder={m.inv_pay_search_placeholder()}
        />
      </Field.Root>
      <Select
        aria-label={m.inv_pay_filter()}
        value={filter}
        options={filterOptions}
        onValueChange={(v) => setParam('filter', v)}
        class="w-full sm:w-48"
      />
    </div>

    <SectionView
      state={section}
      noun={m.inv_pay_noun()}
      featureLabel={m.inv_title()}
      {featureHref}
      onRetry={() => payables.refetch()}
      retrying={payables.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-40" /><Skeleton class="h-4 w-24 max-md:hidden" /><Skeleton
                class="h-4 w-24 max-md:hidden"
              /><Skeleton class="ml-auto h-4 w-20" />
            </div>
          {/each}
        </div>
      {/snippet}
      {#snippet empty()}
        <EmptyState
          icon="receipts"
          align="start"
          title={m.inv_pay_empty_title()}
          description={m.inv_pay_empty_desc()}
        />
      {/snippet}
      {#snippet data(d)}
        {#if d.suppliers.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.inv_pay_no_match()}
            <Button variant="link" class="px-1" href={`${p.tenant}/inventory/payables`}
              >{m.inv_show_all()}</Button
            >
          </p>
        {:else}
          <Table.Root
            caption={m.inv_pay_caption()}
            rowNavigation
            class={cn('max-md:hidden', payables.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.inv_supplier()}</Table.Head>
                <Table.Head numeric>{m.inv_pay_col_balance()}</Table.Head>
                <Table.Head numeric>{m.inv_pay_overdue()}</Table.Head>
                {#each AGEING_BUCKETS as b (b)}
                  <Table.Head numeric class="max-xl:hidden">{ageingBucketLabel(b)}</Table.Head>
                {/each}
                <Table.Head numeric class="max-lg:hidden">{m.inv_pay_credits()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.suppliers as r (r.supplier.id)}
                <Table.Row>
                  <Table.Cell>
                    <Button
                      variant="link"
                      href={detail(r)}
                      data-row-primary
                      class="h-auto min-h-11 p-0 font-medium text-foreground"
                      >{r.supplier.name}</Button
                    >
                    {#if r.oldestDue}
                      <span class="block text-xs text-muted-foreground tabular-nums"
                        >{m.inv_pay_oldest_due({ date: formatDateKey(r.oldestDue) })}</span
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
                    >{isZero(r.credit) ? '—' : money(r.credit)}</Table.Cell
                  >
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul
            class={cn('divide-y border-y md:hidden', payables.isFetching && 'opacity-70')}
            aria-label={m.inv_tab_payables()}
          >
            {#each d.suppliers as r (r.supplier.id)}
              <li>
                <Button
                  variant="ghost"
                  href={detail(r)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="truncate text-[0.9375rem] font-medium text-foreground"
                      >{r.supplier.name}</span
                    >
                    <span class="truncate text-xs text-muted-foreground tabular-nums">
                      {isZero(r.overdue)
                        ? m.inv_pay_nothing_overdue()
                        : m.inv_pay_overdue_amount({ amount: money(r.overdue) })}
                    </span>
                  </span>
                  <span class="shrink-0 text-sm text-foreground tabular-nums"
                    >{balanceText(r.balance)}</span
                  >
                </Button>
              </li>
            {/each}
          </ul>
          {#if total > PAGE_SIZE}
            <nav
              class="flex items-center justify-between gap-3 text-[0.8125rem] text-muted-foreground"
              aria-label={m.inv_pages()}
            >
              <span class="tabular-nums" role="status"
                >{m.inv_range_of({
                  first: (pageNo - 1) * PAGE_SIZE + 1,
                  last: Math.min(total, pageNo * PAGE_SIZE),
                  total,
                })}</span
              >
              <span class="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo <= 1}
                  href={pageHref(pageNo - 1)}
                  ><Icon name="chevron-left" size={16} />{m.inv_previous()}</Button
                >
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pageNo * PAGE_SIZE >= total}
                  href={pageHref(pageNo + 1)}
                  >{m.inv_next()}<Icon name="chevron-right" size={16} /></Button
                >
              </span>
            </nav>
          {/if}
        {/if}
      {/snippet}
    </SectionView>
  </div>

  {#if access.recordPayment || access.vendorPayments}
    <div
      class="fixed inset-x-0 bottom-16 z-20 flex gap-2 border-t bg-background px-4 py-3 sm:hidden"
    >
      {#if access.vendorPayments}
        <Button
          variant="outline"
          size="touch"
          href={paymentsHref}
          class={cn(!access.recordPayment && 'flex-1')}>{m.inv_pay_payments()}</Button
        >
      {/if}
      {#if access.recordPayment}
        <Button class="flex-1" size="touch" href={payHref}
          ><Icon name="plus" size={16} />{m.inv_pay_record()}</Button
        >
      {/if}
    </div>
  {/if}
{/if}

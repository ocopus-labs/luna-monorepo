<script lang="ts">
  import {
    fetchCustomerReceipts,
    formatDateKey,
    formatMoney,
    receivableKeys,
    toSectionState,
    type CustomerReceipt,
    type CustomerReceiptFilters,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { CUSTOMER_RECEIPT_METHODS, type CustomerReceiptMethod } from '@ocopus/domain/browser';
  import {
    Badge,
    Button,
    EmptyState,
    Field,
    Icon,
    Input,
    Select,
    Skeleton,
    Table,
    cn,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { isZero } from '$lib/inventory/payables';
  import { receiptMethodLabel, receiptMethodOptions } from '$lib/receivables/format';
  import SectionView from '$lib/section/SectionView.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Finance › Receivables › Receipts (RX-31b): every customer receipt, newest
   * first, filtered by date, customer, method and status (voided ones
   * included on request). A row opens the receipt (allocations, print/PDF,
   * void). MANAGER+ and the accountant; STAFF never (money). Filters live in
   * the URL, so a link from a customer's account lands filtered.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.receivables);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  type StatusFilter = 'all' | 'active' | 'voided' | 'advance';
  const STATUS_FILTERS: ReadonlyArray<{ value: StatusFilter; label: () => string }> = [
    { value: 'all', label: () => m.finance_recv_status_all() },
    { value: 'active', label: () => m.finance_recv_status_active() },
    { value: 'advance', label: () => m.finance_recv_status_advance() },
    { value: 'voided', label: () => m.finance_recv_status_voided() },
  ];

  const from = $derived(DATE.test(params.get('from') ?? '') ? params.get('from')! : '');
  const to = $derived(DATE.test(params.get('to') ?? '') ? params.get('to')! : '');
  const method = $derived<CustomerReceiptMethod | ''>(
    (CUSTOMER_RECEIPT_METHODS as readonly string[]).includes(params.get('method') ?? '')
      ? (params.get('method') as CustomerReceiptMethod)
      : '',
  );
  const status = $derived<StatusFilter>(
    STATUS_FILTERS.find((s) => s.value === params.get('status'))?.value ?? 'all',
  );
  const customer = $derived(params.get('customer') ?? '');
  const pageNo = $derived(Math.max(1, Number(params.get('page')) || 1));
  const filters = $derived<CustomerReceiptFilters>({
    ...(customer ? { customerId: customer } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(method ? { method } : {}),
    ...(status === 'active' || status === 'voided' ? { status } : {}),
    ...(status === 'advance' ? { advance: true } : {}),
    limit: PAGE_SIZE,
    offset: (pageNo - 1) * PAGE_SIZE,
  });

  const list = createQuery(() => ({
    queryKey: receivableKeys.receipts(p?.businessId ?? '', filters),
    queryFn: () => fetchCustomerReceipts(client, p!.businessId, filters),
    enabled: !!p && !!access?.receipts,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchCustomerReceipts>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const filtered = $derived(!!(from || to || method || customer) || status !== 'all');
  const section = $derived(
    toSectionState(list, { isEmpty: (d) => d.receipts.length === 0 && !filtered }),
  );
  const methodOptions = $derived([
    { value: 'all', label: m.finance_recv_method_all() },
    ...receiptMethodOptions(),
  ]);
  const statusOptions = $derived(STATUS_FILTERS.map((s) => ({ value: s.value, label: s.label() })));
  const customerName = $derived(list.data?.receipts[0]?.customerName ?? null);
  const money = (r: CustomerReceipt, v: string) => formatMoney(v, r.currency);

  function setParam(key: string, value: string) {
    const url = new URL(page.url);
    if (value && !(key === 'status' && value === 'all')) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  const detail = (r: CustomerReceipt) => `${p!.tenant}/receivables/receipts/${r.id}`;
  const pageHref = (n: number) => {
    const url = new URL(page.url);
    url.searchParams.set('page', String(n));
    return `${url.pathname}${url.search}`;
  };
  const total = $derived(list.data?.total ?? 0);
  const backHref = $derived(p ? `${p.tenant}/receivables` : '');
</script>

<svelte:head
  ><title>{m.finance_recv_receipts_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.receipts}
  <StateNotice
    icon="forbidden"
    title={m.finance_recv_receipts_title()}
    body={m.finance_recv_forbidden({ business: p.businessName })}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-col gap-1">
      <Button variant="link" href={backHref} class="h-auto self-start p-0 text-sm"
        ><Icon name="arrow-left" size={16} />{m.finance_recv_title()}</Button
      >
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.finance_recv_receipts_title()}
      </h1>
      <p class="text-[0.875rem] leading-6 text-muted-foreground">
        {m.finance_recv_receipts_lead()}
      </p>
    </header>

    <div class="flex flex-wrap items-end gap-3">
      <Field.Root class="w-full sm:w-44">
        <Field.Label>{m.finance_recv_from()}</Field.Label>
        <Input
          type="date"
          value={from}
          max={to || undefined}
          onchange={(e) => setParam('from', e.currentTarget.value)}
          class="h-11"
        />
      </Field.Root>
      <Field.Root class="w-full sm:w-44">
        <Field.Label>{m.finance_recv_to()}</Field.Label>
        <Input
          type="date"
          value={to}
          min={from || undefined}
          onchange={(e) => setParam('to', e.currentTarget.value)}
          class="h-11"
        />
      </Field.Root>
      <Field.Root class="w-full sm:w-44">
        <Field.Label>{m.finance_recv_method()}</Field.Label>
        <Select
          aria-label={`${m.finance_recv_method()}: ${methodOptions.find((o) => o.value === (method || 'all'))?.label ?? ''}`}
          value={method || 'all'}
          options={methodOptions}
          onValueChange={(v) => setParam('method', v === 'all' ? '' : v)}
        />
      </Field.Root>
      <Field.Root class="w-full sm:w-44">
        <Field.Label>{m.finance_recv_status()}</Field.Label>
        <Select
          aria-label={`${m.finance_recv_status()}: ${statusOptions.find((o) => o.value === status)?.label ?? ''}`}
          value={status}
          options={statusOptions}
          onValueChange={(v) => setParam('status', v)}
        />
      </Field.Root>
      {#if customer}
        <Button
          variant="outline"
          size="touch"
          onclick={() => setParam('customer', '')}
          aria-label={m.finance_recv_customer_clear({
            name: customerName ?? m.finance_recv_customer_one(),
          })}
          data-customer-filter
          >{customerName ?? m.finance_recv_customer_one()}<Icon name="close" size={16} /></Button
        >
      {/if}
    </div>

    <SectionView
      state={section}
      noun={m.finance_recv_receipts_noun()}
      featureLabel={m.finance_recv_title()}
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    >
      {#snippet loading()}
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4] as i (i)}
            <div class="flex items-center gap-4 py-4">
              <Skeleton class="h-4 w-20" /><Skeleton class="h-4 w-40" /><Skeleton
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
          title={m.finance_recv_receipts_empty_title()}
          description={m.finance_recv_receipts_empty_desc()}
        />
      {/snippet}
      {#snippet data(d)}
        {#if d.receipts.length === 0}
          <p class="border-y py-10 text-center text-sm text-muted-foreground">
            {m.finance_recv_receipts_no_match()}
          </p>
        {:else}
          <Table.Root
            caption={m.finance_recv_receipts_title()}
            rowNavigation
            class={cn('max-md:hidden', list.isFetching && 'opacity-70')}
          >
            <Table.Header>
              <Table.Row>
                <Table.Head>{m.finance_recv_col_receipt()}</Table.Head>
                <Table.Head>{m.finance_recv_col_date()}</Table.Head>
                <Table.Head>{m.finance_recv_col_customer()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.finance_recv_method()}</Table.Head>
                <Table.Head numeric class="max-lg:hidden">{m.finance_recv_col_left()}</Table.Head>
                <Table.Head numeric>{m.finance_recv_amount()}</Table.Head>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {#each d.receipts as r (r.id)}
                {@const voided = r.status === 'voided'}
                <Table.Row>
                  <Table.Cell>
                    <span class="flex flex-wrap items-center gap-2">
                      <Button
                        variant="link"
                        href={detail(r)}
                        data-row-primary
                        class="h-auto min-h-11 p-0 font-medium text-foreground tabular-nums"
                        >{r.receiptNumber}</Button
                      >
                      {#if voided}<Badge tone="destructive">{m.finance_recv_voided()}</Badge>{/if}
                    </span>
                  </Table.Cell>
                  <Table.Cell class="tabular-nums">{formatDateKey(r.receivedOn)}</Table.Cell>
                  <Table.Cell>{r.customerName}</Table.Cell>
                  <Table.Cell class="text-muted-foreground max-lg:hidden"
                    >{receiptMethodLabel(r.method)}</Table.Cell
                  >
                  <Table.Cell numeric class="text-muted-foreground max-lg:hidden"
                    >{isZero(r.unallocatedAmount) ? '—' : money(r, r.unallocatedAmount)}</Table.Cell
                  >
                  <Table.Cell
                    numeric
                    class={cn('font-medium', voided && 'text-muted-foreground line-through')}
                    >{money(r, r.amount)}</Table.Cell
                  >
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <ul
            class={cn('divide-y border-y md:hidden', list.isFetching && 'opacity-70')}
            aria-label={m.finance_recv_receipts_title()}
          >
            {#each d.receipts as r (r.id)}
              {@const voided = r.status === 'voided'}
              <li>
                <Button
                  variant="ghost"
                  href={detail(r)}
                  class="h-auto w-full justify-between gap-3 rounded-none px-1 py-3 text-left font-normal"
                >
                  <span class="flex min-w-0 flex-col gap-1">
                    <span class="flex items-center gap-2">
                      <span class="text-[0.9375rem] font-medium text-foreground tabular-nums"
                        >{r.receiptNumber}</span
                      >
                      {#if voided}<Badge tone="destructive">{m.finance_recv_voided()}</Badge>{/if}
                    </span>
                    <span class="truncate text-xs text-muted-foreground"
                      >{formatDateKey(r.receivedOn)} · {r.customerName} · {receiptMethodLabel(
                        r.method,
                      )}</span
                    >
                  </span>
                  <span
                    class={cn(
                      'shrink-0 text-sm tabular-nums',
                      voided ? 'text-muted-foreground line-through' : 'text-foreground',
                    )}>{money(r, r.amount)}</span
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

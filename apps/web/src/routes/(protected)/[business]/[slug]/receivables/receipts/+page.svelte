<script lang="ts">
  import {
    fetchCustomerReceipts,
    formatDateKey,
    receivableKeys,
    toSectionState,
    type CustomerReceipt,
    type CustomerReceiptFilters,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { CUSTOMER_RECEIPT_METHODS, type CustomerReceiptMethod } from '@ocopus/domain/browser';
  import {
    Button,
    DataTable,
    Icon,
    Input,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    cellMoneyText,
    createDataTable,
    moneyColumn,
    moneyText,
    searchParamsToTableState,
    tableStateToSearchParams,
    textColumn,
    type ColumnDef,
    type TableUrlOptions,
  } from '@ocopus/ui';
  import { DonutChart } from '@ocopus/ui/charts';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { financePage } from '$lib/finance/access';
  import { isZero, sumPaise } from '$lib/inventory/payables';
  import { receiptMethodLabel, receiptMethodOptions } from '$lib/receivables/format';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Finance › Receivables › Receipts (RX-31b; UI-4c List): every customer
   * receipt, newest first, filtered by date, customer, method and status
   * (voided ones on request). Above the list, "How customers paid": the
   * matching receipts that stand, by method, as a donut (server totals per
   * currency, `byMethod`; never summed across currencies). A row opens the
   * receipt. MANAGER+ and the accountant; STAFF never (money). Filters live
   * in the URL, so a link from a customer's account lands filtered.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.receivables);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE: TableUrlOptions = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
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
  const filters = $derived<CustomerReceiptFilters>({
    ...(customer ? { customerId: customer } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(method ? { method } : {}),
    ...(status === 'active' || status === 'voided' ? { status } : {}),
    ...(status === 'advance' ? { advance: true } : {}),
    limit: PAGE_SIZE,
    offset: view.pagination.pageIndex * PAGE_SIZE,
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
  const cur = $derived(p?.currency ?? 'INR');
  const cell = (v: string, c: string) => cellMoneyText(v, c)?.short ?? '';

  // ── How customers paid (the business currency; another one is said, not summed) ──
  const mix = $derived((list.data?.byMethod ?? []).filter((g) => g.currency === cur));
  const otherCurrencies = $derived(
    [...new Set((list.data?.byMethod ?? []).map((g) => g.currency))].filter((c) => c !== cur),
  );
  // Paise-exact, one currency (the business's): display only.
  const mixTotal = $derived(sumPaise(mix.map((g) => g.amount)));
  const mixCount = $derived(mix.reduce((a, g) => a + g.count, 0));
  const donut = $derived(
    mix.map((g) => ({
      id: g.method,
      label: receiptMethodLabel(g.method),
      value: Number(g.amount),
      display: `${cell(g.amount, g.currency)} · ${m.finance_ui_recv_receipt_count({ count: g.count })}`,
    })),
  );
  const periodText = $derived(
    from && to
      ? m.finance_ui_recv_period_range({ from: formatDateKey(from), to: formatDateKey(to) })
      : from
        ? m.finance_ui_recv_period_from({ from: formatDateKey(from) })
        : to
          ? m.finance_ui_recv_period_to({ to: formatDateKey(to) })
          : m.finance_ui_recv_period_all(),
  );

  function setParam(key: string, value: string) {
    const url = new URL(page.url);
    if (value && !(key === 'status' && value === 'all') && !(key === 'method' && value === 'all'))
      url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    url.searchParams.delete('page');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  function clearFilters() {
    const url = new URL(page.url);
    for (const k of ['from', 'to', 'method', 'status', 'customer', 'page'])
      url.searchParams.delete(k);
    void goto(`${url.pathname}${url.search}`, { keepFocus: true, noScroll: true });
  }
  const detail = (r: CustomerReceipt) => `${p!.tenant}/receivables/receipts/${r.id}`;

  const columns: ColumnDef<CustomerReceipt>[] = [
    textColumn<CustomerReceipt>({
      id: 'receipt',
      header: m.finance_recv_col_receipt(),
      value: (r) => r.receiptNumber,
      sub: (r) => formatDateKey(r.receivedOn),
      tag: (r) => (r.status === 'voided' ? m.finance_recv_voided() : null),
      primary: true,
      def: { enableSorting: false, size: 180 },
    }),
    textColumn<CustomerReceipt>({
      id: 'customer',
      header: m.finance_recv_col_customer(),
      value: (r) => r.customerName,
      sub: (r) => receiptMethodLabel(r.method),
      def: { enableSorting: false },
    }),
    moneyColumn<CustomerReceipt>({
      id: 'left',
      header: m.finance_ui_recv_col_advance(),
      amount: (r) => (r.status === 'voided' ? null : r.unallocatedAmount),
      currency: (r) => r.currency,
      def: { enableSorting: false, meta: { hideOnMobile: true } },
    }),
    moneyColumn<CustomerReceipt>({
      id: 'amount',
      header: m.finance_recv_amount(),
      amount: (r) => r.amount,
      currency: (r) => r.currency,
      sub: (r) => (r.status === 'voided' ? m.finance_ui_recv_not_counted() : null),
      def: { enableSorting: false },
    }),
  ];
  const model = createDataTable<CustomerReceipt>({
    get data() {
      return list.data?.receipts ?? [];
    },
    get rowCount() {
      return list.data?.total ?? 0;
    },
    columns,
    getRowId: (r) => r.id,
    mode: 'server',
    features: { pagination: { pageSizes: [PAGE_SIZE] } },
    state: {
      get pagination() {
        return view.pagination;
      },
      // No dead column: "Advance left" only when some receipt on the page has one.
      get columnVisibility() {
        return {
          left: (list.data?.receipts ?? []).some(
            (r) => r.status !== 'voided' && !isZero(r.unallocatedAmount),
          ),
        };
      },
    },
    onStateChange: (next) => {
      const qs = tableStateToSearchParams(next, URL_STATE, page.url.searchParams);
      void goto(`?${qs}`, { keepFocus: true, noScroll: true });
    },
  });
  const status_ = $derived(
    section.status === 'loading' ? 'loading' : section.status === 'error' ? 'error' : 'data',
  );
  const backHref = $derived(p ? `${p.tenant}/receivables` : '');
</script>

<svelte:head
  ><title>{m.finance_recv_receipts_title()}{p ? ` · ${p.businessName}` : ''}</title></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.receipts}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.finance_recv_receipts_title()}
      back={{ href: backHref, label: m.finance_recv_title() }}
    />
    <PageEmpty
      kind="restricted"
      title={m.finance_ui_recv_restricted_title()}
      description={m.finance_recv_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_recv_receipts_title()}
      description={m.finance_ui_recv_receipts_lead()}
      back={{ href: backHref, label: m.finance_recv_title() }}
    />

    {#if section.status === 'empty'}
      <PageEmpty
        kind="first-run"
        icon="receipts"
        title={m.finance_recv_receipts_empty_title()}
        description={m.finance_recv_receipts_empty_desc()}
        action={{ label: m.finance_ui_recv_open_receivables(), href: backHref, icon: 'arrow-left' }}
      />
    {:else}
      {#if mixCount > 0 && donut.length > 0}
        <Section
          title={m.finance_ui_recv_how_paid()}
          description={m.finance_ui_recv_how_paid_lead({ period: periodText })}
          id="receipts-mix"
        >
          <DonutChart
            label={m.finance_ui_recv_how_paid()}
            description={m.finance_ui_recv_how_paid_lead({ period: periodText })}
            data={donut}
            scale={{ kind: 'money', currency: cur }}
            centerLabel={m.finance_ui_recv_collected()}
            centerValue={moneyText(mixTotal, cur)?.short ?? ''}
            itemLabel={m.finance_recv_method()}
            valueLabel={m.finance_recv_amount()}
            class="max-w-3xl"
          />
          {#snippet footnote()}
            {[
              m.finance_ui_recv_mix_note({ count: mixCount }),
              otherCurrencies.length
                ? m.finance_ui_recv_mix_other_currency({ currencies: otherCurrencies.join(', ') })
                : null,
            ]
              .filter(Boolean)
              .join(' ')}
          {/snippet}
        </Section>
      {/if}

      <Section title={m.finance_ui_recv_list_title()} count={list.data?.total ?? null}>
        {#snippet actions()}
          <div class="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              value={from}
              max={to || undefined}
              aria-label={m.finance_recv_from()}
              onchange={(e) => setParam('from', e.currentTarget.value)}
              class="h-11 w-40"
            />
            <Input
              type="date"
              value={to}
              min={from || undefined}
              aria-label={m.finance_recv_to()}
              onchange={(e) => setParam('to', e.currentTarget.value)}
              class="h-11 w-40"
            />
            <Select
              value={method || 'all'}
              options={methodOptions}
              aria-label={m.finance_recv_method()}
              onValueChange={(v) => setParam('method', v)}
              class="w-40"
            />
            <Select
              value={status}
              options={statusOptions}
              aria-label={m.finance_recv_status()}
              onValueChange={(v) => setParam('status', v)}
              class="w-40"
            />
            {#if customer}
              <Button
                variant="outline"
                size="touch"
                onclick={() => setParam('customer', '')}
                aria-label={m.finance_recv_customer_clear({
                  name: customerName ?? m.finance_recv_customer_one(),
                })}
                data-customer-filter
                >{customerName ?? m.finance_recv_customer_one()}<Icon
                  name="close"
                  size={16}
                /></Button
              >
            {/if}
          </div>
        {/snippet}
        <DataTable
          {model}
          label={m.finance_recv_receipts_title()}
          status={status_}
          errorMessage={m.finance_ui_recv_receipts_error()}
          onRetry={() => list.refetch()}
          retrying={list.isFetching}
          rowHref={detail}
          rowLabel={(r) => r.receiptNumber}
          stickyFirstColumn
          skeletonRows={6}
        >
          {#snippet empty()}
            <PageEmpty
              kind="filtered"
              title={m.finance_recv_receipts_no_match()}
              onClear={clearFilters}
            />
          {/snippet}
        </DataTable>
        {#snippet footnote()}
          {#if (list.data?.receipts ?? []).some((r) => r.status !== 'voided' && !isZero(r.unallocatedAmount))}
            {m.finance_ui_recv_advance_note()}
          {/if}
        {/snippet}
      </Section>
    {/if}
  </div>
{/if}

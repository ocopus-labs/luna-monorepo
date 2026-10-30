<script lang="ts">
  import {
    fetchSuppliers,
    fetchVendorPayments,
    formatDateKey,
    purchasingKeys,
    toSectionState,
    type VendorPayment,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    SegmentedControl,
    Select,
    createDataTable,
    moneyColumn,
    searchParamsToTableState,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { VENDOR_PAYMENT_METHODS, type VendorPaymentMethod } from '@ocopus/domain/browser';
  import { inventoryPage } from '$lib/inventory/access';
  import { clearListParams, setListParam, tableUrlSync } from '$lib/inventory/list-url';
  import {
    isZero,
    paymentMethodLabel,
    paymentMethodOptions,
    paymentSourceLabel,
  } from '$lib/inventory/payables';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Payments to suppliers (RX-07; UI-4c List): newest first on the shared
   * `DataTable`: who was paid, how and from which money account, and what
   * is still an advance. Supplier, method, search and "advance left" /
   * "voided" (RX-07b) live in the URL. A row opens the payment.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const supplierId = $derived(params.get('supplier') ?? '');
  const method = $derived<VendorPaymentMethod | ''>(
    VENDOR_PAYMENT_METHODS.find((x) => x === params.get('method')) ?? '',
  );
  const advance = $derived(params.get('advance') === '1');
  const voidedOnly = $derived(!advance && params.get('status') === 'voided');
  const q = $derived(view.globalFilter);
  const filters = $derived({
    ...(supplierId ? { supplierId } : {}),
    ...(method ? { method } : {}),
    ...(q ? { q } : {}),
    ...(advance ? { advance: true } : {}),
    ...(voidedOnly ? { status: 'voided' as const } : {}),
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const payments = createQuery(() => ({
    queryKey: purchasingKeys.vendorPayments(p?.businessId ?? '', filters),
    queryFn: () => fetchVendorPayments(client, p!.businessId, filters),
    enabled: !!p && !!access?.vendorPayments,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchVendorPayments>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!supplierId || !!method || !!q || advance || voidedOnly);
  const section = $derived(
    toSectionState(payments, { isEmpty: (d) => d.payments.length === 0 && !filtered }),
  );
  const firstRun = $derived(payments.isSuccess && payments.data.total === 0 && !filtered);
  const supplierOptions = $derived([
    { value: '', label: m.inv_every_supplier() },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name })),
  ]);
  const methodOptions = $derived([
    { value: '', label: m.inv_pay_every_method() },
    ...paymentMethodOptions(),
  ]);
  const showOptions = $derived([
    { value: '', label: m.common_all() },
    { value: '1', label: m.inv_pay_show_advances() },
    { value: 'voided', label: m.inv_pay_show_voided() },
  ]);
  /** "Show": advances only (`advance=1`) or voided only (`status=voided`). */
  function setShow(v: string) {
    const url = new URL(page.url);
    url.searchParams.delete('advance');
    url.searchParams.delete('status');
    url.searchParams.delete('page');
    if (v === '1') url.searchParams.set('advance', '1');
    if (v === 'voided') url.searchParams.set('status', 'voided');
    void goto(`${url.pathname}${url.search}`, {
      replaceState: true,
      keepFocus: true,
      noScroll: true,
    });
  }
  const paymentHref = (r: VendorPayment) => `${p!.tenant}/inventory/payables/payments/${r.id}`;
  const backHref = $derived(p ? `${p.tenant}/inventory/payables` : '');
  const payHref = $derived(p ? `${p.tenant}/inventory/payables/pay` : '');
  const rows = $derived(payments.data?.payments ?? []);
  const anyAdvance = $derived(rows.some((r) => !isZero(r.unallocatedAmount)));

  const columns: ColumnDef<VendorPayment>[] = [
    textColumn<VendorPayment>({
      id: 'payment',
      header: m.inv_pay_col_payment(),
      primary: true,
      value: (r) => r.paymentNumber,
      sub: (r) => formatDateKey(r.paidOn),
      tag: (r) => (r.status === 'voided' ? m.inv_pay_voided() : null),
      def: { size: 180, enableSorting: false },
    }),
    textColumn<VendorPayment>({
      id: 'supplier',
      header: m.inv_supplier(),
      value: (r) => r.supplier.name,
      def: { enableSorting: false },
    }),
    textColumn<VendorPayment>({
      id: 'method',
      header: m.inv_pay_method(),
      value: (r) => paymentMethodLabel(r.method),
      sub: (r) =>
        r.reference
          ? m.inv_u4_paym_from_ref({ from: paymentSourceLabel(r.paidFrom), reference: r.reference })
          : paymentSourceLabel(r.paidFrom),
      def: { enableSorting: false },
    }),
    moneyColumn<VendorPayment>({
      id: 'amount',
      header: m.inv_pay_col_amount(),
      amount: (r) => r.amount,
      currency: (r) => r.currency,
      def: { enableSorting: false },
    }),
    moneyColumn<VendorPayment>({
      id: 'left',
      header: m.inv_pay_col_left(),
      amount: (r) => (r.status === 'voided' ? null : r.unallocatedAmount),
      currency: (r) => r.currency,
      def: { enableSorting: false },
    }),
  ];
  const model = createDataTable<VendorPayment>({
    get data() {
      return rows;
    },
    get rowCount() {
      return payments.data?.total ?? 0;
    },
    columns,
    getRowId: (r) => r.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.inv_u4_paym_search() },
      pagination: { pageSizes: [25, 50, 100] },
    },
    state: {
      get globalFilter() {
        return view.globalFilter;
      },
      get pagination() {
        return view.pagination;
      },
      get columnVisibility() {
        return { left: anyAdvance };
      },
    },
    onStateChange: tableUrlSync(URL_STATE),
  });
  const tableStatus = $derived(
    section.status === 'loading'
      ? 'loading'
      : section.status === 'error'
        ? 'error'
        : section.status === 'empty'
          ? 'empty'
          : 'data',
  );
</script>

<svelte:head
  ><title>{m.inv_pay_payments()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.vendorPayments}
  <div class="flex flex-col gap-8">
    <PageHeader
      title={m.inv_pay_payments()}
      back={{ href: backHref, label: m.inv_tab_payables() }}
    />
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_pay_forbidden_title()}
      forbiddenBody={m.inv_pay_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={m.inv_pay_payments()}
      description={m.inv_pay_payments_lead()}
      back={{ href: backHref, label: m.inv_tab_payables() }}
    >
      {#snippet actions()}
        {#if access.recordPayment && !firstRun}
          <Button href={payHref}><Icon name="plus" size={16} />{m.inv_pay_record()}</Button>
        {/if}
      {/snippet}
    </PageHeader>

    <DataTable
      {model}
      label={m.inv_pay_payments()}
      status={tableStatus}
      errorMessage={m.inv_u4_paym_error()}
      onRetry={() => payments.refetch()}
      retrying={payments.isFetching}
      rowHref={paymentHref}
      rowLabel={(r) => r.paymentNumber}
      stickyFirstColumn
      skeletonRows={6}
    >
      {#snippet toolbarEnd()}
        {#if access.suppliers}
          <Select
            aria-label={m.inv_supplier()}
            value={supplierId}
            options={supplierOptions}
            onValueChange={(v) => setListParam('supplier', v)}
            class="w-44"
          />
        {/if}
        <Select
          aria-label={m.inv_pay_method()}
          value={method}
          options={methodOptions}
          onValueChange={(v) => setListParam('method', v)}
          class="w-40"
        />
        <SegmentedControl
          size="touch"
          aria-label={m.inv_pay_show()}
          value={advance ? '1' : voidedOnly ? 'voided' : ''}
          onValueChange={setShow}
          options={showOptions}
        />
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="receipts"
          title={m.inv_pay_payments_empty_title()}
          description={m.inv_pay_payments_empty_desc()}
          action={access.recordPayment
            ? { label: m.inv_pay_record(), href: payHref, icon: 'plus' }
            : null}
        />
      {/snippet}
      {#snippet noResults()}
        <PageEmpty
          kind="filtered"
          title={q ? m.inv_u4_paym_no_match_q({ q }) : m.inv_u4_paym_no_match()}
          onClear={() => clearListParams(['supplier', 'method', 'advance', 'status'])}
        />
      {/snippet}
    </DataTable>
  </div>
{/if}

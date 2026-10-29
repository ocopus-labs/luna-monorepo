<script lang="ts">
  import {
    fetchPurchaseReturns,
    fetchSuppliers,
    formatDateKey,
    purchasingKeys,
    toSectionState,
    type PurchaseReturn,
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
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { clearListParams, setListParam, tableUrlSync } from '$lib/inventory/list-url';
  import { RETURN_KIND_OPTIONS, returnReasonLabel } from '$lib/inventory/returns';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Purchase returns (RX-06; UI-4c List): goods sent back to suppliers, each
   * with its debit note, newest first, on the shared `DataTable`: against a
   * posted bill or from stock without one, the reason and the value. Kind,
   * supplier and search live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const kind = $derived<'' | 'bill' | 'stock'>(
    (['bill', 'stock'] as const).find((k) => k === params.get('kind')) ?? '',
  );
  const supplierId = $derived(params.get('supplier') ?? '');
  const q = $derived(view.globalFilter);
  const filters = $derived({
    ...(kind ? { kind } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(q ? { q } : {}),
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const returns = createQuery(() => ({
    queryKey: purchasingKeys.returns(p?.businessId ?? '', filters),
    queryFn: () => fetchPurchaseReturns(client, p!.businessId, filters),
    enabled: !!p && !!access?.purchaseReturns,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchPurchaseReturns>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!kind || !!supplierId || !!q);
  const section = $derived(
    toSectionState(returns, { isEmpty: (d) => d.returns.length === 0 && !filtered }),
  );
  const firstRun = $derived(returns.isSuccess && returns.data.total === 0 && !filtered);
  const kindOptions = $derived(
    RETURN_KIND_OPTIONS.map((t) => ({ value: t.id, label: t.id ? t.label() : m.common_all() })),
  );
  const supplierOptions = $derived([
    { value: '', label: m.inv_every_supplier() },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({
      value: s.id,
      label: s.status === 'inactive' ? m.inv_name_archived({ name: s.name }) : s.name,
    })),
  ]);
  const detail = (r: PurchaseReturn) => `${p!.tenant}/inventory/purchase-returns/${r.id}`;
  const newHref = $derived(p ? `${p.tenant}/inventory/purchase-returns/new` : '');
  const cur = $derived(p?.currency ?? 'INR');

  const columns: ColumnDef<PurchaseReturn>[] = [
    textColumn<PurchaseReturn>({
      id: 'note',
      header: m.inv_u4_ret_col_note(),
      primary: true,
      value: (r) => r.debitNoteNumber,
      sub: (r) => formatDateKey(r.debitNoteDate),
      def: { size: 220, enableSorting: false },
    }),
    textColumn<PurchaseReturn>({
      id: 'supplier',
      header: m.inv_supplier(),
      value: (r) => r.supplier.name,
      sub: (r) =>
        r.bill
          ? m.inv_u4_ret_against({ bill: r.bill.billNumber, invoice: r.againstInvoiceNo ?? '' })
          : m.inv_u4_ret_from_stock(),
      def: { enableSorting: false },
    }),
    textColumn<PurchaseReturn>({
      id: 'reason',
      header: m.inv_ret_col_reason(),
      value: (r) => returnReasonLabel(r.reasonCode),
      sub: (r) => r.note,
      def: { enableSorting: false },
    }),
    moneyColumn<PurchaseReturn>({
      id: 'total',
      header: m.inv_ret_col_total(),
      amount: (r) => r.totalAmount,
      currency: () => cur,
      def: { enableSorting: false },
    }),
  ];
  const model = createDataTable<PurchaseReturn>({
    get data() {
      return returns.data?.returns ?? [];
    },
    get rowCount() {
      return returns.data?.total ?? 0;
    },
    columns,
    getRowId: (r) => r.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.inv_ret_search_placeholder() },
      pagination: { pageSizes: [25, 50, 100] },
    },
    state: {
      get globalFilter() {
        return view.globalFilter;
      },
      get pagination() {
        return view.pagination;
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
  ><title>{m.inv_tab_returns()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseReturns}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_returns()} description={m.inv_ret_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="returns" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_ret_forbidden_title()}
      forbiddenBody={m.inv_ret_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_returns()} description={m.inv_ret_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="returns" />{/snippet}
      {#snippet actions()}
        {#if access.enterReturn && !firstRun}
          <Button href={newHref}><Icon name="plus" size={16} />{m.inv_ret_new()}</Button>
        {/if}
      {/snippet}
    </PageHeader>

    <DataTable
      {model}
      label={m.inv_ret_caption()}
      status={tableStatus}
      errorMessage={m.inv_u4_ret_error()}
      onRetry={() => returns.refetch()}
      retrying={returns.isFetching}
      rowHref={detail}
      rowLabel={(r) => r.debitNoteNumber}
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
            class="w-48"
          />
        {/if}
        <SegmentedControl
          size="touch"
          aria-label={m.inv_ret_col_kind()}
          value={kind}
          onValueChange={(v) => setListParam('kind', v)}
          options={kindOptions}
        />
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="inventory"
          title={m.inv_ret_empty_title()}
          description={m.inv_ret_empty_desc()}
          action={access.enterReturn
            ? { label: m.inv_ret_new(), href: newHref, icon: 'plus' }
            : null}
        />
      {/snippet}
      {#snippet noResults()}
        <PageEmpty
          kind="filtered"
          title={q ? m.inv_u4_ret_no_match_q({ q }) : m.inv_u4_ret_no_match()}
          onClear={() => clearListParams(['kind', 'supplier'])}
        />
      {/snippet}
    </DataTable>
  </div>
{/if}

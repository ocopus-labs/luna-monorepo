<script lang="ts">
  import {
    fetchGoodsReceipts,
    fetchSuppliers,
    formatDateKey,
    formatDateTime,
    purchasingKeys,
    toSectionState,
    type GoodsReceipt,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    Cell,
    DataTable,
    Icon,
    PageEmpty,
    PageHeader,
    SegmentedControl,
    Select,
    createDataTable,
    moneyColumn,
    moneyText,
    renderSnippet,
    searchParamsToTableState,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { clearListParams, setListParam, tableUrlSync } from '$lib/inventory/list-url';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Goods received (RX-04; UI-4c List): every goods receipt, against a PO or
   * direct from a supplier, newest first, on the shared `DataTable`. The
   * row says what of it is still to bill (the server's `billing`; the
   * amount for cost roles only), so a DC that received goods and entered no
   * bills sees it here. Kind, supplier and search live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const kind = $derived<'' | 'po' | 'direct'>(
    params.get('kind') === 'po' || params.get('kind') === 'direct'
      ? (params.get('kind') as 'po' | 'direct')
      : '',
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

  const receipts = createQuery(() => ({
    queryKey: purchasingKeys.receipts(p?.businessId ?? '', filters),
    queryFn: () => fetchGoodsReceipts(client, p!.businessId, filters),
    enabled: !!p && !!access?.goodsReceipts,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchGoodsReceipts>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!kind || !!supplierId || !!q);
  const section = $derived(
    toSectionState(receipts, { isEmpty: (d) => d.receipts.length === 0 && !filtered }),
  );
  const firstRun = $derived(receipts.isSuccess && receipts.data.total === 0 && !filtered);
  const kindOptions = $derived([
    { value: '', label: m.common_all() },
    { value: 'po', label: m.inv_grn_kind_po() },
    { value: 'direct', label: m.inv_grn_kind_direct() },
  ]);
  const supplierOptions = $derived([
    { value: '', label: m.inv_every_supplier() },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({
      value: s.id,
      label: s.status === 'inactive' ? m.inv_name_archived({ name: s.name }) : s.name,
    })),
  ]);
  const when = (iso: string) => formatDateTime(iso, { timeZone: p?.timezone });
  const detail = (r: GoodsReceipt) => `${p!.tenant}/inventory/goods-received/${r.id}`;
  const newHref = $derived(p ? `${p.tenant}/inventory/goods-received/new` : '');
  const cur = $derived(p?.currency ?? 'INR');
  const seeCost = $derived(!!access?.seeCost);
  const invoiceOf = (r: GoodsReceipt) =>
    r.supplierInvoiceNo
      ? r.supplierInvoiceDate
        ? m.inv_grn_invoice_dated({
            number: r.supplierInvoiceNo,
            date: formatDateKey(r.supplierInvoiceDate),
          })
        : r.supplierInvoiceNo
      : null;

  const columns = $derived<ColumnDef<GoodsReceipt>[]>([
    textColumn<GoodsReceipt>({
      id: 'grn',
      header: m.inv_grn_col_number(),
      primary: true,
      value: (r) => r.grnNumber,
      sub: (r) => when(r.receivedAt),
      def: { size: 200, enableSorting: false },
    }),
    textColumn<GoodsReceipt>({
      id: 'supplier',
      header: m.inv_supplier(),
      value: (r) => r.supplier?.name ?? m.inv_no_supplier(),
      sub: (r) =>
        r.kind === 'direct'
          ? m.inv_u4_grn_no_po()
          : m.inv_u4_grn_against({ po: r.orderNumber ?? '' }),
      def: { enableSorting: false },
    }),
    textColumn<GoodsReceipt>({
      id: 'invoice',
      header: m.inv_grn_col_invoice(),
      value: (r) => invoiceOf(r),
      def: { enableSorting: false },
    }),
    {
      id: 'billing',
      header: () => m.inv_u4_grn_col_billing(),
      enableSorting: false,
      meta: { label: m.inv_u4_grn_col_billing() },
      cell: ({ row }) => renderSnippet(billingCell, row.original),
    },
    ...(seeCost
      ? [
          moneyColumn<GoodsReceipt>({
            id: 'landed',
            header: m.inv_grn_col_landed_value(),
            amount: (r) => r.landedValue,
            currency: () => cur,
            def: { enableSorting: false },
          }),
        ]
      : []),
  ]);
  const model = createDataTable<GoodsReceipt>({
    get data() {
      return receipts.data?.receipts ?? [];
    },
    get rowCount() {
      return receipts.data?.total ?? 0;
    },
    get columns() {
      return columns;
    },
    getRowId: (r) => r.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.inv_grn_search_placeholder() },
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

{#snippet billingCell(r: GoodsReceipt)}
  {#if r.billing !== 'billed'}
    <Cell
      value={r.billing === 'none' ? m.inv_u4_grn_not_billed() : m.inv_u4_grn_part_billed()}
      sub={r.unbilledValue
        ? m.inv_u4_grn_to_bill({
            amount: moneyText(r.unbilledValue, cur, { compactFrom: Infinity })?.short ?? '',
          })
        : null}
      tone="warning"
    />
  {/if}
{/snippet}

<svelte:head
  ><title>{m.inv_tab_goods_received()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.goodsReceipts}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_goods_received()} description={m.inv_grn_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="goods-received" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_grn_forbidden_title()}
      forbiddenBody={m.inv_po_forbidden_body({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_goods_received()} description={m.inv_grn_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="goods-received" />{/snippet}
      {#snippet actions()}
        {#if access.directReceipt && !firstRun}
          <Button href={newHref}><Icon name="plus" size={16} />{m.inv_grn_new()}</Button>
        {/if}
      {/snippet}
    </PageHeader>

    <DataTable
      {model}
      label={m.inv_grn_caption()}
      status={tableStatus}
      errorMessage={m.inv_u4_grn_error()}
      onRetry={() => receipts.refetch()}
      retrying={receipts.isFetching}
      rowHref={detail}
      rowLabel={(r) => r.grnNumber}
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
          aria-label={m.inv_grn_kind()}
          value={kind}
          onValueChange={(v) => setListParam('kind', v)}
          options={kindOptions}
        />
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="inventory"
          title={m.inv_grn_empty_title()}
          description={m.inv_grn_empty_desc()}
          action={access.directReceipt
            ? { label: m.inv_grn_new(), href: newHref, icon: 'plus' }
            : null}
        />
      {/snippet}
      {#snippet noResults()}
        <PageEmpty
          kind="filtered"
          title={q ? m.inv_u4_grn_no_match_q({ q }) : m.inv_u4_grn_no_match()}
          onClear={() => clearListParams(['kind', 'supplier'])}
        />
      {/snippet}
    </DataTable>
  </div>
{/if}

<script lang="ts">
  import {
    dateKey,
    fetchPurchaseOrders,
    fetchSuppliers,
    formatDateKey,
    purchasingKeys,
    toSectionState,
    type PurchaseOrder,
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
    StatusBadge,
    createDataTable,
    moneyColumn,
    renderSnippet,
    searchParamsToTableState,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { clearListParams, setListParam, tableUrlSync } from '$lib/inventory/list-url';
  import {
    PO_STATUS_TONE,
    PO_TABS,
    poStatusLabel,
    receivedProgress,
    type PoTab,
  } from '$lib/inventory/purchasing';
  import { daysAgo } from '$lib/inventory/purchasing-figures';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Purchase orders (PRD 09 INV-FR-24; UI-4c List): open orders by default,
   * with how many each view holds so "Open" never hides the rest without
   * saying so. Each row: the order, its supplier, where it stands and how
   * much has arrived, when it is expected (late in words), and the total
   * for cost roles. Status, supplier and search live in the URL.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const tab = $derived<PoTab>(
    (PO_TABS.find((t) => t.id === params.get('status'))?.id ?? 'open') as PoTab,
  );
  const supplierId = $derived(params.get('supplier') ?? '');
  const q = $derived(view.globalFilter);
  const filters = $derived({
    ...(tab !== 'all' ? { status: tab } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(q ? { q } : {}),
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const orders = createQuery(() => ({
    queryKey: purchasingKeys.orders(p?.businessId ?? '', filters),
    queryFn: () => fetchPurchaseOrders(client, p!.businessId, filters),
    enabled: !!p && !!access?.purchaseOrders,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchPurchaseOrders>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  // How many each view holds (one row each; the list endpoint counts).
  const COUNTED = ['open', 'pending_approval', 'draft', 'all'] as const;
  const countOf = (status: (typeof COUNTED)[number]) =>
    createQuery(() => {
      const f = { ...(status !== 'all' ? { status } : {}), limit: 1, offset: 0 };
      return {
        queryKey: purchasingKeys.orders(p?.businessId ?? '', f),
        queryFn: () => fetchPurchaseOrders(client, p!.businessId, f),
        enabled: !!p && !!access?.purchaseOrders,
      };
    });
  const counts = {
    open: countOf('open'),
    pending_approval: countOf('pending_approval'),
    draft: countOf('draft'),
    all: countOf('all'),
  };
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const anyAtAll = $derived(counts.all.data?.total ?? null);
  const filtered = $derived(tab !== 'open' || !!supplierId || !!q);
  const section = $derived(toSectionState(orders, { isEmpty: () => anyAtAll === 0 }));
  const firstRun = $derived(anyAtAll === 0);
  const tabOptions = $derived([
    ...COUNTED.map((id) => ({
      value: id,
      label:
        id === 'pending_approval'
          ? m.inv_u4_po_tab_approve()
          : PO_TABS.find((t) => t.id === id)!.label(),
      count: counts[id].data?.total ?? undefined,
    })),
    // A status opened from elsewhere (?status=sent) keeps its own option.
    ...((COUNTED as readonly string[]).includes(tab)
      ? []
      : [
          {
            value: tab,
            label: PO_TABS.find((t) => t.id === tab)!.label(),
            count: orders.data?.total,
          },
        ]),
  ]);
  const supplierOptions = $derived([
    { value: '', label: m.inv_every_supplier() },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({
      value: s.id,
      label: s.status === 'inactive' ? m.inv_name_archived({ name: s.name }) : s.name,
    })),
  ]);
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const newHref = $derived(p ? `${p.tenant}/inventory/purchase-orders/new` : '');
  const detail = (po: PurchaseOrder) => `${p!.tenant}/inventory/purchase-orders/${po.id}`;
  const cur = $derived(p?.currency ?? 'INR');
  const badgeTone = (s: string) => {
    const t = PO_STATUS_TONE[s] ?? 'neutral';
    return t === 'outline' ? 'neutral' : t;
  };
  const late = (po: PurchaseOrder) =>
    (po.status === 'sent' || po.status === 'partially_received') &&
    !!po.expectedDate &&
    po.expectedDate < today;

  const columns = $derived<ColumnDef<PurchaseOrder>[]>([
    textColumn<PurchaseOrder>({
      id: 'order',
      header: m.inv_po(),
      primary: true,
      value: (po) => po.orderNumber,
      sub: (po) =>
        po.source === 'auto_reorder'
          ? m.inv_u4_po_ordered_auto({ date: formatDateKey(po.orderDate) })
          : m.inv_u4_po_ordered({ date: formatDateKey(po.orderDate) }),
      def: { size: 200, enableSorting: false },
    }),
    textColumn<PurchaseOrder>({
      id: 'supplier',
      header: m.inv_supplier(),
      value: (po) =>
        po.supplier
          ? po.supplier.status === 'inactive'
            ? m.inv_name_archived({ name: po.supplier.name })
            : po.supplier.name
          : m.inv_no_supplier(),
      def: { enableSorting: false },
    }),
    {
      id: 'status',
      header: () => m.inv_status(),
      enableSorting: false,
      meta: { label: m.inv_status() },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    {
      id: 'expected',
      header: () => m.inv_expected(),
      enableSorting: false,
      meta: { label: m.inv_expected() },
      cell: ({ row }) => renderSnippet(expectedCell, row.original),
    },
    ...(access?.seeCost
      ? [
          moneyColumn<PurchaseOrder>({
            id: 'total',
            header: m.inv_total(),
            amount: (po) => po.totalAmount,
            currency: () => cur,
            def: { enableSorting: false },
          }),
        ]
      : []),
  ]);
  const model = createDataTable<PurchaseOrder>({
    get data() {
      return orders.data?.orders ?? [];
    },
    get rowCount() {
      return orders.data?.total ?? 0;
    },
    get columns() {
      return columns;
    },
    getRowId: (po) => po.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.inv_po_search_placeholder() },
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
  const noMatchTitle = $derived(
    q
      ? m.inv_u4_po_no_match_q({ q })
      : tab === 'open'
        ? m.inv_u4_po_none_open()
        : m.inv_u4_po_no_match(),
  );
</script>

{#snippet statusCell(po: PurchaseOrder)}
  <span class="flex flex-col items-start gap-1">
    <StatusBadge tone={badgeTone(po.status)} label={poStatusLabel(po.status)} />
    {#if po.status === 'sent' || po.status === 'partially_received' || po.status === 'received'}
      <span class="text-xs text-muted-foreground tabular-nums">{receivedProgress(po)}</span>
    {/if}
  </span>
{/snippet}

{#snippet expectedCell(po: PurchaseOrder)}
  {#if po.expectedDate && po.status !== 'received' && po.status !== 'cancelled'}
    <Cell
      value={formatDateKey(po.expectedDate)}
      sub={late(po)
        ? m.inv_u4_po_days_late({ days: String(daysAgo(today, po.expectedDate)) })
        : null}
      tone={late(po) ? 'warning' : 'default'}
    />
  {/if}
{/snippet}

<svelte:head
  ><title>{m.inv_tab_purchase_orders()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseOrders}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_purchase_orders()} description={m.inv_po_lead_short()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="purchase-orders" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_po_forbidden_title()}
      forbiddenBody={m.inv_po_forbidden_body({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_purchase_orders()} description={m.inv_po_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="purchase-orders" />{/snippet}
      {#snippet actions()}
        {#if access.managePurchasing && !firstRun}
          <Button href={newHref}><Icon name="plus" size={16} />{m.inv_new_po()}</Button>
        {/if}
      {/snippet}
    </PageHeader>

    <DataTable
      {model}
      label={m.inv_po_caption()}
      status={tableStatus}
      errorMessage={m.inv_u4_po_error()}
      onRetry={() => orders.refetch()}
      retrying={orders.isFetching}
      rowHref={detail}
      rowLabel={(po) => po.orderNumber}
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
          aria-label={m.inv_status()}
          value={tab}
          onValueChange={(v) => setListParam('status', v, 'open')}
          options={tabOptions}
        />
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="cart"
          title={m.inv_po_empty_title()}
          description={m.inv_po_empty_desc()}
          action={access.managePurchasing
            ? { label: m.inv_new_po(), href: newHref, icon: 'plus' }
            : null}
        />
      {/snippet}
      {#snippet noResults()}
        <PageEmpty
          kind="filtered"
          title={noMatchTitle}
          onClear={() =>
            filtered
              ? clearListParams(['status', 'supplier'])
              : setListParam('status', 'all', 'open')}
        />
      {/snippet}
    </DataTable>
  </div>
{/if}

<script lang="ts">
  import {
    dateKey,
    exportPurchaseRegisterCsv,
    fetchPayables,
    fetchPurchaseBills,
    fetchSuppliers,
    formatDateKey,
    purchasingKeys,
    toPresentedError,
    toSectionState,
    type PurchaseBill,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    ActionList,
    Button,
    Cell,
    DataTable,
    Dialog,
    Field,
    Icon,
    Input,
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
    toast,
    type ColumnDef,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { inventoryPage } from '$lib/inventory/access';
  import { BILL_TABS, billStatusLabel } from '$lib/inventory/bills';
  import { isNegative, isZero } from '$lib/inventory/payables';
  import { clearListParams, setListParam, tableUrlSync } from '$lib/inventory/list-url';
  import { daysAgo } from '$lib/inventory/purchasing-figures';
  import InventoryGate from '$lib/inventory/InventoryGate.svelte';
  import InventoryTabs from '$lib/inventory/InventoryTabs.svelte';
  import { saveFile } from '$lib/files/save';
  import { browserStaffClient } from '$lib/session/staff';
  import type { PageProps } from './$types';

  /**
   * Purchase bills (RX-05; UI-4c List): suppliers' invoices entered against
   * goods receipts, newest first, on the shared `DataTable`. Each row says
   * when it falls due and what it still owes (the server's figure: total −
   * debit notes − payments); held and cancelled bills carry a tag. Goods
   * received but not billed yet are said once above the list with the one
   * next step. Status, supplier and search live in the URL; the purchase
   * register downloads as CSV.
   */
  let { data }: PageProps = $props();
  const p = $derived(inventoryPage(data));
  const access = $derived(data.inventory);
  const client = browserStaffClient();
  const params = $derived(page.url.searchParams);
  const PAGE_SIZE = 25;
  const URL_STATE = { defaultPageSize: PAGE_SIZE };
  const view = $derived(searchParamsToTableState(params, URL_STATE));
  const status = $derived<'' | 'held' | 'posted' | 'cancelled'>(
    (['held', 'posted', 'cancelled'] as const).find((s) => s === params.get('status')) ?? '',
  );
  const supplierId = $derived(params.get('supplier') ?? '');
  const q = $derived(view.globalFilter);
  const filters = $derived({
    ...(status ? { status } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(q ? { q } : {}),
    limit: view.pagination.pageSize,
    offset: view.pagination.pageIndex * view.pagination.pageSize,
  });

  const bills = createQuery(() => ({
    queryKey: purchasingKeys.bills(p?.businessId ?? '', filters),
    queryFn: () => fetchPurchaseBills(client, p!.businessId, filters),
    enabled: !!p && !!access?.purchaseBills,
    placeholderData: (prev: Awaited<ReturnType<typeof fetchPurchaseBills>> | undefined) => prev,
    refetchOnWindowFocus: true,
  }));
  // Goods received but not billed yet: the Payables summary's figure.
  const SUMMARY = { filter: 'all' as const, limit: 1, offset: 0 };
  const owed = createQuery(() => ({
    queryKey: purchasingKeys.payables(p?.businessId ?? '', SUMMARY),
    queryFn: () => fetchPayables(client, p!.businessId, SUMMARY),
    enabled: !!p && !!access?.payables,
  }));
  const suppliers = createQuery(() => ({
    queryKey: purchasingKeys.suppliers(p?.businessId ?? '', { limit: 100 }),
    queryFn: () => fetchSuppliers(client, p!.businessId, { limit: 100 }),
    enabled: !!p && !!access?.suppliers,
  }));
  const filtered = $derived(!!status || !!supplierId || !!q);
  const section = $derived(
    toSectionState(bills, { isEmpty: (d) => d.bills.length === 0 && !filtered }),
  );
  const firstRun = $derived(bills.isSuccess && bills.data.total === 0 && !filtered);
  const newHref = $derived(p ? `${p.tenant}/inventory/bills/new` : '');
  const detail = (b: PurchaseBill) => `${p!.tenant}/inventory/bills/${b.id}`;
  const cur = $derived(p?.currency ?? 'INR');

  const toBill = $derived(owed.data?.toBill ?? null);
  const toBillShort = $derived(
    toBill ? (moneyText(toBill.value, toBill.currency)?.short ?? '') : '',
  );
  const waiting = $derived(
    toBill && access?.enterBill
      ? [
          {
            id: 'to-bill',
            icon: 'receipts' as const,
            tone: daysAgo(owed.data?.asOf, toBill.oldest) > 30 ? ('attention' as const) : undefined,
            title: m.inv_u4_bill_waiting({ count: toBill.receipts, amount: toBillShort }),
            detail: m.inv_u4_bill_waiting_detail({
              date: toBill.oldest ? formatDateKey(toBill.oldest) : '',
            }),
            href: newHref,
          },
        ]
      : [],
  );

  const statusOptions = $derived(BILL_TABS.map((t) => ({ value: t.id, label: t.label() })));
  const supplierOptions = $derived([
    { value: '', label: m.inv_every_supplier() },
    ...(suppliers.data?.suppliers ?? []).map((s) => ({
      value: s.id,
      label: s.status === 'inactive' ? m.inv_name_archived({ name: s.name }) : s.name,
    })),
  ]);
  const owes = (b: PurchaseBill) =>
    b.status === 'posted' &&
    !!b.outstanding &&
    !isZero(b.outstanding) &&
    !isNegative(b.outstanding);
  const late = (b: PurchaseBill) => owes(b) && b.dueDate < today;

  const columns: ColumnDef<PurchaseBill>[] = [
    textColumn<PurchaseBill>({
      id: 'bill',
      header: m.inv_bill_col_number(),
      primary: true,
      value: (b) => b.billNumber,
      sub: (b) =>
        m.inv_grn_invoice_dated({
          number: b.supplierInvoiceNo,
          date: formatDateKey(b.supplierInvoiceDate),
        }),
      tag: (b) => (b.status === 'posted' ? null : billStatusLabel(b.status)),
      def: { size: 240, enableSorting: false },
    }),
    textColumn<PurchaseBill>({
      id: 'supplier',
      header: m.inv_supplier(),
      value: (b) => b.supplier.name,
      def: { enableSorting: false },
    }),
    {
      id: 'due',
      header: () => m.inv_bill_col_due(),
      enableSorting: false,
      meta: { label: m.inv_bill_col_due() },
      cell: ({ row }) => renderSnippet(dueCell, row.original),
    },
    moneyColumn<PurchaseBill>({
      id: 'owed',
      header: m.inv_pay_col_outstanding(),
      amount: (b) => (owes(b) ? b.outstanding : null),
      currency: () => cur,
      tone: (b) => (late(b) ? 'warning' : 'default'),
      def: { enableSorting: false },
    }),
    moneyColumn<PurchaseBill>({
      id: 'total',
      header: m.inv_bill_col_total(),
      amount: (b) => b.totalAmount,
      currency: () => cur,
      def: { enableSorting: false },
    }),
  ];
  const model = createDataTable<PurchaseBill>({
    get data() {
      return bills.data?.bills ?? [];
    },
    get rowCount() {
      return bills.data?.total ?? 0;
    },
    columns,
    getRowId: (b) => b.id,
    mode: 'server',
    features: {
      globalFilter: { placeholder: m.inv_bill_search_placeholder() },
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

  // Purchase register: supplier invoice dates from..to, as CSV.
  let registerOpen = $state(false);
  let from = $state('');
  let to = $state('');
  let registerStatus = $state<'posted' | 'all'>('posted');
  let exporting = $state(false);
  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  function openRegister() {
    to = today;
    from = `${today.slice(0, 8)}01`;
    registerOpen = true;
  }
  const rangeError = $derived(
    !from || !to || from > to ? m.err_purchase_bill_range_invalid() : null,
  );
  async function downloadRegister(event: SubmitEvent) {
    event.preventDefault();
    if (!p || exporting || rangeError) return;
    exporting = true;
    try {
      const blob = await exportPurchaseRegisterCsv(client, p.businessId, {
        from,
        to,
        status: registerStatus,
      });
      const name = `purchase-register-${from}-to-${to}.csv`;
      await saveFile(blob, name);
      toast.success(m.inv_export_ready(), { description: name });
      registerOpen = false;
    } catch (e) {
      toast.error(m.inv_bill_register_error(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }
</script>

{#snippet dueCell(b: PurchaseBill)}
  {#if b.status === 'posted'}
    <Cell
      value={formatDateKey(b.dueDate)}
      sub={!owes(b)
        ? m.inv_u4_bill_paid()
        : late(b)
          ? m.inv_u4_bill_days_late({ days: String(daysAgo(today, b.dueDate)) })
          : null}
      tone={late(b) ? 'warning' : 'default'}
    />
  {/if}
{/snippet}

<svelte:head
  ><title>{m.inv_tab_bills()} · {m.inv_title()}{p ? ` · ${p.businessName}` : ''}</title
  ></svelte:head
>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.purchaseBills}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.inv_tab_bills()} description={m.inv_bill_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="bills" />{/snippet}
    </PageHeader>
    <InventoryGate
      page={p}
      reason={access.reason}
      feature="purchasing"
      owner={access.canEnableFeature}
      forbiddenTitle={m.inv_u4_bill_forbidden_title()}
      forbiddenBody={m.inv_bill_forbidden({ business: p.businessName })}
    />
  </div>
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.inv_tab_bills()} description={m.inv_bill_lead()}>
      {#snippet tabs()}<InventoryTabs page={p} {access} current="bills" />{/snippet}
      {#snippet actions()}
        {#if access.purchaseRegister && !firstRun}
          <Button variant="outline" onclick={openRegister}
            ><Icon name="download" size={16} />{m.inv_bill_register()}</Button
          >
        {/if}
        {#if access.enterBill && !firstRun}
          <Button href={newHref}><Icon name="plus" size={16} />{m.inv_bill_new()}</Button>
        {/if}
      {/snippet}
    </PageHeader>

    {#if waiting.length && !firstRun}
      <ActionList label={m.inv_u4_pay_to_bill()} items={waiting} />
    {/if}

    <DataTable
      {model}
      label={m.inv_bill_caption()}
      status={tableStatus}
      errorMessage={m.inv_u4_bill_error()}
      onRetry={() => bills.refetch()}
      retrying={bills.isFetching}
      rowHref={detail}
      rowLabel={(b) => b.billNumber}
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
          aria-label={m.inv_bill_col_status()}
          value={status}
          onValueChange={(v) => setListParam('status', v)}
          options={statusOptions}
        />
      {/snippet}
      {#snippet empty()}
        <PageEmpty
          kind="first-run"
          icon="receipts"
          title={m.inv_bill_empty_title()}
          description={toBill
            ? m.inv_u4_bill_first_run_waiting({ count: toBill.receipts, amount: toBillShort })
            : m.inv_bill_empty_desc()}
          action={access.enterBill
            ? { label: m.inv_bill_new(), href: newHref, icon: 'plus' }
            : null}
        />
      {/snippet}
      {#snippet noResults()}
        <PageEmpty
          kind="filtered"
          title={q ? m.inv_u4_bill_no_match_q({ q }) : m.inv_u4_bill_no_match()}
          onClear={() => clearListParams(['status', 'supplier'])}
        />
      {/snippet}
    </DataTable>
  </div>

  <Dialog.Root bind:open={registerOpen}>
    <Dialog.Content class="max-w-md">
      <form class="flex flex-col gap-5" onsubmit={downloadRegister} novalidate>
        <Dialog.Header>
          <Dialog.Title>{m.inv_bill_register()}</Dialog.Title>
          <Dialog.Description>{m.inv_bill_register_desc()}</Dialog.Description>
        </Dialog.Header>
        <div class="grid grid-cols-2 gap-3">
          <Field.Root invalid={!!rangeError}>
            <Field.Label>{m.inv_bill_register_from()}</Field.Label>
            <Input type="date" bind:value={from} max={today} class="h-12" />
          </Field.Root>
          <Field.Root invalid={!!rangeError}>
            <Field.Label>{m.inv_bill_register_to()}</Field.Label>
            <Input type="date" bind:value={to} max={today} class="h-12" />
            <Field.Error message={rangeError ?? undefined} />
          </Field.Root>
        </div>
        <Field.Root>
          <Field.Label>{m.inv_bill_register_which()}</Field.Label>
          <Select
            bind:value={registerStatus}
            options={[
              { value: 'posted', label: m.inv_bill_register_posted() },
              { value: 'all', label: m.inv_bill_register_all() },
            ]}
          />
        </Field.Root>
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={() => (registerOpen = false)}
            >{m.common_cancel()}</Button
          >
          <Button type="submit" size="touch" loading={exporting} disabled={!!rangeError}
            >{#if !exporting}<Icon
                name="download"
                size={16}
              />{/if}{m.inv_bill_register_download()}</Button
          >
        </Dialog.Footer>
      </form>
    </Dialog.Content>
  </Dialog.Root>
{/if}

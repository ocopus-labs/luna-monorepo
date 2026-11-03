<script lang="ts">
  import {
    adminInvoiceKeys,
    downloadAdminInvoicePdf,
    fetchAdminInvoices,
    formatDate,
    fromMinorUnits,
    invoiceFilename,
    invoiceKindLabel,
    toPresentedError,
    type AdminInvoiceQuery,
    type AdminPlatformInvoice,
    type AdminPlatformInvoicePage,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    PageEmpty,
    PageHeader,
    Select,
    actionsColumn,
    createDataTable,
    moneyColumn,
    textColumn,
    toast,
  } from '@ocopus/ui';
  import AdminFilters from '$lib/admin/list/AdminFilters.svelte';
  import { listFreshness, listMeta, updatedWords } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { tableStatus } from '$lib/admin/list/table-status';
  import { saveBlob } from '$lib/billing/download';
  import { paise } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Platform invoices (Razorpay brief §8, BE-INV-09; UI-4g List): every GST
   * tax invoice and credit note we issued to the businesses we bill, newest
   * issued first. The server sorts (date, total, number), filters (kind,
   * e-invoice status, supply type, registered buyer or not, issued on IST
   * days, search over number or business) and pages by cursor ("Load
   * more"). The totals are over the whole filter, net of credit notes, on
   * the header's meta line. The list has no buyer name or GSTIN; the PDF
   * does, and each download is audited.
   */
  type Row = AdminPlatformInvoice;
  const env = publicEnv();
  const client = browserStaffClient();

  const list = new AdminList({
    facets: {
      kind: ['invoice', 'credit_note'],
      einvoiceStatus: ['not_required', 'pending', 'registered', 'failed', 'cancelled'],
      supplyType: ['intra', 'inter'],
      b2b: ['true', 'false'],
      businessId: null,
    },
    sortKeys: ['issuedAt', 'totalPaise', 'number'],
    defaultSort: 'issuedAt',
    dates: true,
    search: true,
  });
  const query = $derived(list.filterParams as Omit<AdminInvoiceQuery, 'cursor'>);

  const result = createQuery(() => ({
    queryKey: adminInvoiceKeys.list(query),
    queryFn: () => fetchAdminInvoices(client, query),
    ...listFreshness,
    placeholderData: (previous: AdminPlatformInvoicePage | undefined) => previous,
  }));
  const section = sectionState(
    () => result,
    () => ({ isEmpty: (r) => r.invoices.length === 0 }),
  );

  // "Load more" pages by cursor; a fresh first page starts the list again.
  let more = $state<AdminPlatformInvoice[]>([]);
  let cursor = $state<string | null | undefined>(undefined);
  let loadingMore = $state(false);
  let moreError = $state<string | null>(null);
  $effect(() => {
    void result.dataUpdatedAt;
    more = [];
    cursor = undefined;
    moreError = null;
  });
  const next = $derived(cursor === undefined ? (result.data?.nextCursor ?? null) : cursor);

  async function loadMore() {
    if (!next) return;
    loadingMore = true;
    moreError = null;
    try {
      const pageData = await fetchAdminInvoices(client, { ...query, cursor: next });
      more = [...more, ...pageData.invoices];
      cursor = pageData.nextCursor;
    } catch (error) {
      moreError = toPresentedError(error).message;
    } finally {
      loadingMore = false;
    }
  }

  async function download(row: AdminPlatformInvoice) {
    try {
      saveBlob(await downloadAdminInvoicePdf(client, row.id), invoiceFilename(row.number));
    } catch (error) {
      toast.error('Couldn’t download the PDF', { description: toPresentedError(error).message });
    }
  }

  const ALL = '';
  const kindOptions = [
    { value: ALL, label: 'Any kind' },
    { value: 'invoice', label: 'Tax invoices' },
    { value: 'credit_note', label: 'Credit notes' },
  ];
  const einvoiceOptions = [
    { value: ALL, label: 'Any e-invoice state' },
    { value: 'not_required', label: 'E-invoice not needed' },
    { value: 'pending', label: 'E-invoice pending' },
    { value: 'registered', label: 'E-invoice registered' },
    { value: 'failed', label: 'E-invoice failed' },
    { value: 'cancelled', label: 'E-invoice cancelled' },
  ];
  const supplyOptions = [
    { value: ALL, label: 'Any state' },
    { value: 'intra', label: 'Within our state' },
    { value: 'inter', label: 'Other states' },
  ];
  const buyerOptions = [
    { value: ALL, label: 'Any buyer' },
    { value: 'true', label: 'Has a GSTIN' },
    { value: 'false', label: 'No GSTIN' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;
  const filtered = $derived(list.view.activeFilters > 0);
  /** Nothing issued yet: the empty state stands alone, without filters to try. */
  const firstRun = $derived(!filtered && result.data?.totals.count === 0);

  const updated = updatedWords(() => result.dataUpdatedAt);
  /** The totals in words: no wall of ₹0 tiles when there's nothing to total. */
  const metaLine = $derived.by(() => {
    const t = result.data?.totals;
    const totals =
      t && t.count > 0
        ? `${paise(t.taxablePaise)} taxable · ${paise(t.cgstPaise + t.sgstPaise + t.igstPaise)} GST · ${paise(t.totalPaise)} in all, net of credit notes`
        : null;
    return listMeta({
      total: t?.count,
      noun: ['document', 'documents'],
      filtered,
      updated: updated.words,
      extra: totals,
    });
  });

  const rows = $derived([...(result.data?.invoices ?? []), ...more]);
  /** Major units, negative for a credit note. */
  const signed = (row: Row, minor: number) => {
    const v = fromMinorUnits(BigInt(Math.round(minor)), row.currency);
    return row.kind === 'credit_note' && minor !== 0 ? `-${v}` : v;
  };
  const sortable = (id: string) => ({
    enableSorting: list.sortable(id),
    sortDescFirst: id !== 'number',
  });

  const model = createDataTable<Row>({
    get data() {
      return rows;
    },
    get rowCount() {
      return rows.length;
    },
    getRowId: (r) => r.id,
    mode: 'server',
    features: { sorting: true },
    // Cursor-paged ("Load more"): the table has no pager; only the sort is bound.
    ...list.table(50),
    columns: [
      textColumn<Row>({
        id: 'number',
        header: 'Number',
        value: (r) => r.number,
        sub: (r) =>
          r.originalNumber
            ? `${invoiceKindLabel(r.kind)} against ${r.originalNumber}`
            : invoiceKindLabel(r.kind),
        primary: true,
        def: { ...sortable('number'), size: 200 },
      }),
      textColumn<Row>({
        id: 'business',
        header: 'Business',
        value: (r) => r.businessName,
        def: { enableSorting: false, size: 200 },
      }),
      textColumn<Row>({
        id: 'issuedAt',
        header: 'Issued',
        value: (r) => formatDate(r.issuedAt),
        def: { ...sortable('issuedAt'), size: 120 },
      }),
      textColumn<Row>({
        id: 'place',
        header: 'Place of supply',
        value: (r) => r.placeOfSupplyName,
        sub: (r) =>
          `${r.supplyType === 'inter' ? 'IGST' : 'CGST + SGST'} · ${r.b2b ? 'Has a GSTIN' : 'No GSTIN'}`,
        def: { enableSorting: false, size: 170 },
      }),
      moneyColumn<Row>({
        id: 'totalPaise',
        header: 'Total',
        amount: (r) => signed(r, r.totalPaise),
        currency: (r) => r.currency,
        sub: (r) => `${paise(r.cgstPaise + r.sgstPaise + r.igstPaise, r.currency)} GST`,
        def: { ...sortable('totalPaise'), size: 140 },
      }),
      actionsColumn<Row>({
        label: (r) => `${invoiceKindLabel(r.kind)} ${r.number}`,
        actions: (r) => [
          { label: 'Download PDF', icon: 'download', onSelect: () => void download(r) },
          { label: 'Open business', href: `/admin/businesses/${r.businessId}` },
        ],
      }),
    ],
  });
</script>

<svelte:head><title>Invoices · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

<div class="flex flex-col gap-6">
  <PageHeader
    title="Invoices"
    description="Every GST tax invoice and credit note we issued to the businesses we bill. Buyer names and GSTINs are on the PDF; each download is audited."
  >
    {#snippet meta()}{metaLine}{/snippet}
  </PageHeader>

  <div class="flex flex-col gap-4">
    {#if !firstRun}
      <AdminFilters
        {list}
        label="Search invoices"
        searchPlaceholder="Number (OC/26-27/…) or business"
        dateLabel="Issued"
        fetching={result.isFetching}
        onRefresh={() => result.refetch()}
      >
        {#snippet filters()}
          <Select
            class="w-36"
            aria-label="Kind"
            options={kindOptions}
            value={facet('kind')}
            onValueChange={(v) => list.set({ kind: v || null })}
          />
          <Select
            class="w-52"
            aria-label="E-invoice"
            options={einvoiceOptions}
            value={facet('einvoiceStatus')}
            onValueChange={(v) => list.set({ einvoiceStatus: v || null })}
          />
          <Select
            class="w-40"
            aria-label="Place of supply"
            options={supplyOptions}
            value={facet('supplyType')}
            onValueChange={(v) => list.set({ supplyType: v || null })}
          />
          <Select
            class="w-36"
            aria-label="Buyer"
            options={buyerOptions}
            value={facet('b2b')}
            onValueChange={(v) => list.set({ b2b: v || null })}
          />
        {/snippet}
      </AdminFilters>
    {/if}

    <DataTable
      {model}
      label="Platform invoices and credit notes"
      status={tableStatus(section.current.status)}
      errorMessage="Couldn’t load the invoices. Nothing was changed, and businesses still get theirs by email."
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
      rowLabel={(r) => r.number}
      stickyFirstColumn
      skeletonRows={8}
      class={result.isFetching && !result.isPending ? 'opacity-70 transition-opacity' : ''}
    >
      {#snippet empty()}
        {#if filtered}
          <PageEmpty
            kind="filtered"
            title="No invoices match these filters"
            description="Widen the dates or change a filter."
            onClear={() => list.reset()}
          />
        {:else}
          <PageEmpty
            kind="first-run"
            icon="receipts"
            title="No invoices yet"
            description="Invoices appear here once a business pays through a gateway we invoice for. A payment provider that sells as merchant of record issues its own invoice instead."
          />
        {/if}
      {/snippet}
    </DataTable>

    {#if moreError}<p class="text-sm text-destructive" role="alert">{moreError}</p>{/if}
    {#if next && section.current.status !== 'error'}
      <div>
        <Button variant="outline" loading={loadingMore} onclick={loadMore}
          >{moreError ? 'Try again' : 'Load more'}</Button
        >
      </div>
    {/if}
  </div>
</div>

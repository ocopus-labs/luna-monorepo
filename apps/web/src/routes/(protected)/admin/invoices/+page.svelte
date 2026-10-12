<script lang="ts">
  import {
    adminInvoiceKeys,
    downloadAdminInvoicePdf,
    fetchAdminInvoices,
    formatDate,
    invoiceFilename,
    invoiceKindLabel,
    toPresentedError,
    type AdminInvoiceQuery,
    type AdminPlatformInvoice,
  } from '@ocopus/client-core';
  import { createQuery, sectionState } from '@ocopus/client-core/svelte';
  import {
    Button,
    ErrorState,
    Field,
    Icon,
    SegmentedControl,
    Select,
    StatStrip,
    Table,
    toast,
  } from '@ocopus/ui';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import ListEmpty from '$lib/admin/list/ListEmpty.svelte';
  import ListToolbar from '$lib/admin/list/ListToolbar.svelte';
  import SortHead from '$lib/admin/list/SortHead.svelte';
  import { listFreshness } from '$lib/admin/list/freshness.svelte';
  import { AdminList } from '$lib/admin/list/list-state.svelte';
  import { saveBlob } from '$lib/billing/download';
  import { paise } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Platform invoices (Razorpay brief §8, BE-INV-09): every GST tax invoice
   * and credit note Ocopus Labs issued to the businesses it bills, newest issued
   * first. The server sorts (date, total, number), filters (kind, e-invoice
   * status, supply type, B2B/B2C, issued on IST days, search over number or
   * business) and pages by cursor. The figures are over the whole filter,
   * net of credit notes. The list has no buyer name or GSTIN; the PDF does,
   * and each download is audited.
   */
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
    placeholderData: (previous) => previous,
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

  let downloading = $state<string | null>(null);
  async function download(row: AdminPlatformInvoice) {
    downloading = row.id;
    try {
      saveBlob(await downloadAdminInvoicePdf(client, row.id), invoiceFilename(row.number));
    } catch (error) {
      toast.error('Couldn’t download the PDF', { description: toPresentedError(error).message });
    } finally {
      downloading = null;
    }
  }

  const ALL = '';
  const kindOptions = [
    { value: 'all', label: 'All' },
    { value: 'invoice', label: 'Invoices' },
    { value: 'credit_note', label: 'Credit notes' },
  ];
  const einvoiceOptions = [
    { value: ALL, label: 'Any e-invoice state' },
    { value: 'not_required', label: 'Not required' },
    { value: 'pending', label: 'Pending' },
    { value: 'registered', label: 'Registered (IRN)' },
    { value: 'failed', label: 'Failed' },
    { value: 'cancelled', label: 'Cancelled' },
  ];
  const supplyOptions = [
    { value: ALL, label: 'Intra or inter' },
    { value: 'intra', label: 'Intra-state' },
    { value: 'inter', label: 'Inter-state' },
  ];
  const buyerOptions = [
    { value: ALL, label: 'B2B or B2C' },
    { value: 'true', label: 'B2B (GSTIN)' },
    { value: 'false', label: 'B2C' },
  ];
  const facet = (k: string) => list.view.facets[k] ?? ALL;
  const filtered = $derived(list.view.activeFilters > 0);

  const stats = $derived.by(() => {
    const t = result.data?.totals;
    const money = (v: number | undefined) => (t ? paise(v ?? 0) : null);
    return [
      { id: 'count', label: 'Documents', value: t ? String(t.count) : null },
      { id: 'taxable', label: 'Taxable value', value: money(t?.taxablePaise) },
      {
        id: 'gst',
        label: 'GST (CGST + SGST + IGST)',
        value: t ? paise(t.cgstPaise + t.sgstPaise + t.igstPaise) : null,
      },
      { id: 'total', label: 'Total incl. GST', value: money(t?.totalPaise) },
    ];
  });

  const signed = (row: AdminPlatformInvoice, value: number) =>
    row.kind === 'credit_note' ? `−${paise(value, row.currency)}` : paise(value, row.currency);
</script>

<svelte:head><title>Invoices · Admin · {env.PUBLIC_APP_NAME}</title></svelte:head>

{#snippet rows(items: readonly AdminPlatformInvoice[])}
  {#each items as row (row.id)}
    <Table.Row>
      <Table.Cell class="h-14 py-2">
        <div class="flex min-w-0 flex-col items-start">
          <span class="font-medium text-foreground tabular-nums">{row.number}</span>
          <span class="text-xs text-muted-foreground">
            {invoiceKindLabel(row.kind)}{row.originalNumber ? ` against ${row.originalNumber}` : ''}
          </span>
        </div>
      </Table.Cell>
      <Table.Cell class="text-sm whitespace-nowrap text-muted-foreground tabular-nums"
        >{formatDate(row.issuedAt)}</Table.Cell
      >
      <Table.Cell class="text-sm">
        <a
          href="/admin/businesses/{row.businessId}"
          class="font-medium text-foreground underline-offset-4 hover:underline"
          >{row.businessName}</a
        >
      </Table.Cell>
      <Table.Cell class="text-sm">
        <div class="flex flex-col">
          <span>{row.placeOfSupplyName}</span>
          <span class="text-xs text-muted-foreground"
            >{row.supplyType === 'inter' ? 'IGST' : 'CGST + SGST'} · {row.b2b ? 'B2B' : 'B2C'}</span
          >
        </div>
      </Table.Cell>
      <Table.Cell numeric class="text-sm tabular-nums">{signed(row, row.taxablePaise)}</Table.Cell>
      <Table.Cell numeric class="text-sm tabular-nums"
        >{signed(row, row.cgstPaise + row.sgstPaise + row.igstPaise)}</Table.Cell
      >
      <Table.Cell numeric class="text-sm font-medium tabular-nums"
        >{signed(row, row.totalPaise)}</Table.Cell
      >
      <Table.Cell class="text-right">
        <Button
          variant="ghost"
          size="sm"
          loading={downloading === row.id}
          onclick={() => download(row)}
          aria-label="Download {invoiceKindLabel(row.kind).toLowerCase()} {row.number} as a PDF"
        >
          <Icon name="download" size={16} /> PDF
        </Button>
      </Table.Cell>
    </Table.Row>
  {/each}
{/snippet}

<div class="flex flex-col">
  <PageHeader
    title="Invoices"
    lead="Every GST tax invoice and credit note we issued to the businesses we bill. Buyer names and GSTINs are on the PDF; each download is audited."
  />

  <ListToolbar
    {list}
    label="Filter platform invoices"
    searchPlaceholder="Number (OC/26-27/…) or business"
    dateLabel="Issued"
    total={result.data?.totals.count}
    noun={['document', 'documents']}
    updatedAt={result.dataUpdatedAt}
    fetching={result.isFetching}
    onRefresh={() => result.refetch()}
  >
    {#snippet filters()}
      <Field.Root>
        <Field.Label>Kind</Field.Label>
        <SegmentedControl
          options={kindOptions}
          value={list.view.facets.kind ?? 'all'}
          onValueChange={(v) => list.set({ kind: v === 'all' ? null : v })}
        />
      </Field.Root>
      <Field.Root class="w-44">
        <Field.Label>E-invoice</Field.Label>
        <Select
          options={einvoiceOptions}
          value={facet('einvoiceStatus')}
          onValueChange={(v) => list.set({ einvoiceStatus: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-36">
        <Field.Label>Supply</Field.Label>
        <Select
          options={supplyOptions}
          value={facet('supplyType')}
          onValueChange={(v) => list.set({ supplyType: v || null })}
        />
      </Field.Root>
      <Field.Root class="w-36">
        <Field.Label>Buyer</Field.Label>
        <Select
          options={buyerOptions}
          value={facet('b2b')}
          onValueChange={(v) => list.set({ b2b: v || null })}
        />
      </Field.Root>
    {/snippet}
  </ListToolbar>

  {#if section.current.status !== 'error'}
    <StatStrip {stats} class="border-b py-5" />
    <p class="pt-2 pb-6 text-xs text-muted-foreground">
      Over {filtered ? 'this filter' : 'all documents'}, net of credit notes. Amounts in INR.
    </p>
  {/if}

  {#if section.current.status === 'loading'}
    <TableSkeleton
      label="Loading invoices"
      headers={['Number', 'Date', 'Business', 'Place of supply', 'Taxable', 'GST', 'Total', '']}
    />
  {:else if section.current.status === 'error'}
    <ErrorState
      level={2}
      title="Couldn’t load the invoices"
      message={section.current.error.message}
      onRetry={() => result.refetch()}
      retrying={result.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <ListEmpty
      {list}
      icon="receipts"
      title="No invoices yet"
      description="Invoices appear here once a business pays through a gateway we invoice for. Charges Dodo Payments collected as merchant of record carry Dodo’s invoice instead."
    />
  {:else if result.data}
    <Table.Root
      label="Platform invoices and credit notes"
      class={result.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <SortHead {list} key="number" label="Number" />
          <SortHead {list} key="issuedAt" label="Date" />
          <Table.Head>Business</Table.Head>
          <Table.Head>Place of supply</Table.Head>
          <Table.Head numeric>Taxable</Table.Head>
          <Table.Head numeric>GST</Table.Head>
          <SortHead {list} key="totalPaise" label="Total" numeric />
          <Table.Head><span class="sr-only">PDF</span></Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {@render rows(result.data.invoices)}
        {@render rows(more)}
      </Table.Body>
    </Table.Root>
    {#if moreError}<p class="pt-3 text-sm text-destructive" role="alert">{moreError}</p>{/if}
    {#if next}
      <div class="pt-4">
        <Button variant="outline" loading={loadingMore} onclick={loadMore}
          >{moreError ? 'Try again' : 'Load more'}</Button
        >
      </div>
    {/if}
  {/if}
</div>

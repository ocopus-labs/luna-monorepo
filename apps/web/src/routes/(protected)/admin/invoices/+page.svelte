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
    EmptyState,
    ErrorState,
    Field,
    Icon,
    Input,
    SegmentedControl,
    Select,
    StatStrip,
    Table,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import PageHeader from '$lib/account/PageHeader.svelte';
  import TableSkeleton from '$lib/admin/TableSkeleton.svelte';
  import { istMonth, monthLabel, shiftMonth } from '$lib/admin/months';
  import { setUrlParams } from '$lib/admin/url';
  import { saveBlob } from '$lib/billing/download';
  import { paise } from '$lib/billing/copy';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';

  /**
   * Platform invoices (Razorpay brief §8, BE-INV-09): every GST tax invoice
   * and credit note ocopus issued to the businesses it bills, newest first.
   * Filter by kind, IST month and number. The figures are over the whole
   * filter, net of credit notes. The list has no buyer name or GSTIN; the
   * PDF does, and each download is audited.
   */
  const env = publicEnv();
  const client = browserStaffClient();

  const p = $derived(page.url.searchParams);
  const kind = $derived.by(() => {
    const k = p.get('kind');
    return k === 'invoice' || k === 'credit_note' ? k : undefined;
  });
  const month = $derived(/^\d{4}-\d{2}$/.test(p.get('month') ?? '') ? p.get('month')! : null);
  const number = $derived(p.get('number') ?? '');

  /** `[1st 00:00 IST, next 1st 00:00 IST)` as instants. */
  const istStart = (key: string) => `${key}-01T00:00:00+05:30`;
  const query = $derived.by((): Omit<AdminInvoiceQuery, 'cursor'> => ({
    ...(kind ? { kind } : {}),
    ...(number ? { number } : {}),
    ...(month ? { from: istStart(month), to: istStart(shiftMonth(month, 1)) } : {}),
  }));

  const list = createQuery(() => ({
    queryKey: adminInvoiceKeys.list(query),
    queryFn: () => fetchAdminInvoices(client, query),
    staleTime: 0,
    placeholderData: (previous) => previous,
  }));
  const section = sectionState(
    () => list,
    () => ({ isEmpty: (r) => r.invoices.length === 0 }),
  );

  let more = $state<AdminPlatformInvoice[]>([]);
  let cursor = $state<string | null | undefined>(undefined);
  let loadingMore = $state(false);
  let moreError = $state<string | null>(null);
  $effect(() => {
    void list.dataUpdatedAt;
    more = [];
    cursor = undefined;
    moreError = null;
  });
  const next = $derived(cursor === undefined ? (list.data?.nextCursor ?? null) : cursor);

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

  const set = (nextParams: Record<string, string | null>) => setUrlParams(page.url, nextParams);
  let numberText = $state(page.url.searchParams.get('number') ?? '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Follow back/forward and other URL changes; drop a pending debounce on leave.
  $effect(() => {
    const fromUrl = number;
    if (fromUrl !== numberText.trim().toUpperCase()) numberText = fromUrl;
  });
  $effect(() => () => clearTimeout(timer));
  function onNumber(v: string) {
    numberText = v;
    clearTimeout(timer);
    timer = setTimeout(() => set({ number: v.trim().toUpperCase() || null }), 300);
  }

  const kindOptions = [
    { value: 'all', label: 'All' },
    { value: 'invoice', label: 'Invoices' },
    { value: 'credit_note', label: 'Credit notes' },
  ];
  const thisMonth = istMonth();
  const monthOptions = [
    { value: 'all', label: 'Any month' },
    ...Array.from({ length: 13 }, (_, i) => {
      const key = shiftMonth(thisMonth, -i);
      return { value: key, label: monthLabel(key) };
    }),
  ];
  const filtered = $derived(!!(kind || month || number));

  const stats = $derived.by(() => {
    const t = list.data?.totals;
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

  <div
    class="flex flex-wrap items-end gap-3 pb-5"
    role="search"
    aria-label="Filter platform invoices"
  >
    <Field.Root>
      <Field.Label>Kind</Field.Label>
      <SegmentedControl
        options={kindOptions}
        value={kind ?? 'all'}
        onValueChange={(v) => set({ kind: v === 'all' ? null : v })}
      />
    </Field.Root>
    <Field.Root class="w-48">
      <Field.Label>Issued in</Field.Label>
      <Select
        options={monthOptions}
        value={month ?? 'all'}
        onValueChange={(v) => set({ month: v === 'all' ? null : v })}
      />
    </Field.Root>
    <Field.Root class="w-full max-w-56">
      <Field.Label>Number</Field.Label>
      <Input
        type="search"
        value={numberText}
        placeholder="OC/26-27/"
        maxlength={16}
        class="uppercase tabular-nums"
        oninput={(e) => onNumber((e.currentTarget as HTMLInputElement).value)}
      />
    </Field.Root>
    {#if filtered}
      <Button
        variant="ghost"
        onclick={() => {
          numberText = '';
          set({ kind: null, month: null, number: null });
        }}>Clear filters</Button
      >
    {/if}
  </div>

  {#if section.current.status !== 'error'}
    <StatStrip {stats} class="border-y py-5" />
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
      onRetry={() => list.refetch()}
      retrying={list.isFetching}
    />
  {:else if section.current.status === 'empty'}
    <EmptyState
      align="start"
      level={2}
      icon="receipts"
      title={filtered ? 'No invoices match' : 'No invoices yet'}
      description={filtered
        ? 'Try another kind, month or number.'
        : 'Invoices appear here once a business pays through a gateway we invoice for. Charges Dodo Payments collected as merchant of record carry Dodo’s invoice instead.'}
    />
  {:else if list.data}
    <Table.Root
      label="Platform invoices and credit notes, newest first"
      class={list.isFetching ? 'opacity-70 transition-opacity' : ''}
    >
      <Table.Header>
        <tr class="border-b">
          <Table.Head>Number</Table.Head>
          <Table.Head>Date</Table.Head>
          <Table.Head>Business</Table.Head>
          <Table.Head>Place of supply</Table.Head>
          <Table.Head numeric>Taxable</Table.Head>
          <Table.Head numeric>GST</Table.Head>
          <Table.Head numeric>Total</Table.Head>
          <Table.Head><span class="sr-only">PDF</span></Table.Head>
        </tr>
      </Table.Header>
      <Table.Body>
        {@render rows(list.data.invoices)}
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

<script lang="ts">
  import {
    dateKey,
    einvoiceBulkFileText,
    einvoiceKeys,
    exportEinvoiceBulk,
    fetchEinvoiceCancelList,
    fetchEinvoiceDocuments,
    formatDateKey,
    importEinvoiceResponse,
    monthStart,
    signedMoney,
    taxKeys,
    toPresentedError,
    type EinvoiceDocument,
    type EinvoiceImport,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Badge,
    Button,
    Checkbox,
    EmptyState,
    ErrorState,
    Field,
    FileButton,
    Icon,
    Input,
    Skeleton,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import GstNav from '$lib/finance/gst/GstNav.svelte';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { setQuery } from '$lib/finance/expenses/url';
  import { saveFile } from '$lib/files/save';
  import CancelIrnDialog from '$lib/finance/gst/CancelIrnDialog.svelte';
  import {
    einvoiceImportErrorLabel,
    einvoiceProblemLabel,
    einvoiceStatusLabel,
    einvoiceStatusTone,
  } from '$lib/finance/gst/einvoice-labels';
  import type { PageProps } from './$types';

  /**
   * RX-24: e-invoice by manual bulk upload. Pick a range → the GSTIN's B2B
   * invoices and credit notes (every outlet on it the caller manages) →
   * download the IRP bulk file → upload it on the e-invoice portal → import
   * the portal's response here, which records each IRN and signed QR (the
   * invoice then prints it) and clears the deadline alert. No buyer names or
   * GSTINs on screen: they are only inside the downloaded file.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.gst);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const from = $derived.by(() => {
    const q = page.url.searchParams.get('from');
    return q && DAY.test(q) ? q : today ? monthStart(today) : '';
  });
  const to = $derived.by(() => {
    const q = page.url.searchParams.get('to');
    return q && DAY.test(q) && q >= from ? q : today;
  });
  const ready = $derived(!!p && !!access?.einvoice.read && access.registered && !!from && !!to);

  const docs = createQuery(() => ({
    queryKey: einvoiceKeys.documents(p?.businessId ?? '', from, to),
    queryFn: () => fetchEinvoiceDocuments(client, p!.businessId, from, to),
    enabled: ready,
  }));
  const cancelList = createQuery(() => ({
    queryKey: einvoiceKeys.cancelList(p?.businessId ?? ''),
    queryFn: () => fetchEinvoiceCancelList(client, p!.businessId),
    enabled: ready && !!access?.einvoice.cancel,
  }));

  const view = $derived(docs.data ?? null);
  const cur = $derived(p?.currency ?? 'INR');
  const many = $derived((view?.outlets.length ?? 0) > 1);
  const placeholders = Array.from({ length: 5 }, (_, i) => i);

  let includeExported = $state(false);
  let exporting = $state(false);
  let importing = $state(false);
  let imported = $state<EinvoiceImport | null>(null);
  let cancelling = $state<EinvoiceDocument | null>(null);
  let cancelOpen = $state(false);

  function refresh() {
    if (!p) return;
    void queryClient.invalidateQueries({ queryKey: einvoiceKeys.all(p.businessId) });
    void queryClient.invalidateQueries({ queryKey: taxKeys.einvoiceDeadlines(p.businessId) });
  }

  async function downloadBulk() {
    if (!p || exporting) return;
    exporting = true;
    try {
      const out = await exportEinvoiceBulk(client, p.businessId, { from, to, includeExported });
      await saveFile(
        new Blob([einvoiceBulkFileText(out)], { type: 'application/json' }),
        out.fileName,
      );
      toast.success(m.finance_einvoice_exported({ count: out.documentCount }), {
        description:
          out.remaining > 0
            ? m.finance_einvoice_exported_more({ count: out.remaining })
            : undefined,
      });
      refresh();
    } catch (e) {
      toast.error(m.finance_einvoice_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }

  async function upload(files: File[]) {
    const file = files[0];
    if (!p || !file || importing) return;
    importing = true;
    imported = null;
    try {
      imported = await importEinvoiceResponse(client, p.businessId, file, file.name);
      toast.success(m.finance_einvoice_imported({ count: imported.counts.generated }));
      refresh();
    } catch (e) {
      toast.error(m.finance_einvoice_import_failed(), { description: toPresentedError(e).message });
    } finally {
      importing = false;
    }
  }

  async function downloadCancelList() {
    const list = cancelList.data;
    if (!list || list.file.length === 0) return;
    await saveFile(
      new Blob([JSON.stringify(list.file)], { type: 'application/json' }),
      `einvoice-cancel-${list.gstin}.json`,
    );
  }

  const importErrors = $derived(imported?.results.filter((r) => r.outcome === 'error') ?? []);
  const gstHref = $derived(p ? `${p.tenant}/gst` : null);
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>E-invoice{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.einvoice.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_einvoice_forbidden()}
    body={m.finance_einvoice_forbidden_body()}
    href={gstHref}
    action={m.finance_einvoice_back_to_gst()}
  />
{:else if !access.registered}
  <StateNotice
    icon="tax"
    title={m.finance_gst_unregistered()}
    body={m.finance_gst_unregistered_body()}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-col gap-1">
      {#if gstHref}
        <a
          href={gstHref}
          class="-my-2 inline-flex min-h-11 w-fit items-center gap-1 py-2 text-sm text-muted-foreground hover:text-foreground"
          ><Icon name="chevron-left" size={16} />{m.finance_einvoice_back_to_gst()}</a
        >
      {/if}
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.finance_einvoice_page_title()}
      </h1>
      <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">
        {m.finance_einvoice_page_lead()}
      </p>
      {#if view}
        <p class="text-sm text-foreground tabular-nums">
          {m.finance_einvoice_gstin({ gstin: view.gstin })}{#if many}
            · {m.finance_einvoice_outlets({ count: view.outlets.length })}{/if}
        </p>
      {/if}
    </header>
    <GstNav tenant={p.tenant} {access} current="einvoice" class="-mt-4" />

    <ol class="grid gap-4 text-sm sm:grid-cols-3">
      <li class="flex flex-col gap-1 border-t pt-3">
        <span class="font-medium text-foreground">{m.finance_einvoice_step1_title()}</span>
        <span class="text-muted-foreground">{m.finance_einvoice_step1_body()}</span>
      </li>
      <li class="flex flex-col gap-1 border-t pt-3">
        <span class="font-medium text-foreground">{m.finance_einvoice_step2_title()}</span>
        <span class="text-muted-foreground">{m.finance_einvoice_step2_body()}</span>
      </li>
      <li class="flex flex-col gap-1 border-t pt-3">
        <span class="font-medium text-foreground">{m.finance_einvoice_step3_title()}</span>
        <span class="text-muted-foreground">{m.finance_einvoice_step3_body()}</span>
      </li>
    </ol>

    <section class="flex flex-col gap-4" aria-labelledby="einvoice-file-h">
      <h2 id="einvoice-file-h" class="text-base font-semibold text-foreground">
        {m.finance_einvoice_file_title()}
      </h2>
      <div class="flex flex-wrap items-end gap-4">
        <Field.Root class="w-44">
          <Field.Label>{m.finance_einvoice_from()}</Field.Label>
          <Input
            type="date"
            value={from}
            max={today}
            onchange={(e) => setQuery(page.url, { from: e.currentTarget.value || null })}
          />
        </Field.Root>
        <Field.Root class="w-44">
          <Field.Label>{m.finance_einvoice_to()}</Field.Label>
          <Input
            type="date"
            value={to}
            min={from}
            max={today}
            onchange={(e) => setQuery(page.url, { to: e.currentTarget.value || null })}
          />
        </Field.Root>
      </div>
      {#if view}
        <dl class="grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-5">
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_einvoice_count_ready()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.ready}</dd>
          </div>
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_einvoice_count_blocked()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.blocked}</dd>
          </div>
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_einvoice_count_exported()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.exported}</dd>
          </div>
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_einvoice_count_generated()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.generated}</dd>
          </div>
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_einvoice_count_failed()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.failed}</dd>
          </div>
        </dl>
      {/if}
      <div class="flex flex-wrap items-center gap-3">
        {#if access.einvoice.export}
          <Button
            onclick={downloadBulk}
            disabled={exporting ||
              !view ||
              view.counts.ready + (includeExported ? view.counts.exported : 0) === 0}
          >
            <Icon name="download" size={16} />{exporting
              ? m.finance_einvoice_exporting()
              : m.finance_einvoice_download()}
          </Button>
        {/if}
        {#if access.einvoice.import}
          <FileButton
            accept=".json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={importing}
            onSelect={upload}
          >
            <Icon name="upload" size={16} />{importing
              ? m.finance_einvoice_importing()
              : m.finance_einvoice_upload()}
          </FileButton>
        {/if}
      </div>
      {#if access.einvoice.export}
        <Field.Root orientation="horizontal" class="w-fit">
          <Checkbox bind:checked={includeExported} />
          <Field.Label>{m.finance_einvoice_include_exported()}</Field.Label>
        </Field.Root>
      {/if}
      {#if imported}
        <Alert tone={importErrors.length ? 'warning' : 'success'}>
          {m.finance_einvoice_import_summary({
            generated: imported.counts.generated,
            unchanged: imported.counts.unchanged,
            cancelled: imported.counts.cancelled,
            failed: imported.counts.failed,
            errors: imported.counts.error,
          })}
        </Alert>
        {#if importErrors.length}
          <ul class="divide-y border-y text-sm">
            {#each importErrors as row (row.row)}
              <li class="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2.5">
                <span class="font-medium text-foreground tabular-nums"
                  >{m.finance_einvoice_import_row({ row: row.row })}{row.docNumber
                    ? ` · ${row.docNumber}`
                    : ''}</span
                >
                <span class="text-destructive">{einvoiceImportErrorLabel(row.error)}</span>
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </section>

    {#if access.einvoice.cancel && cancelList.data && cancelList.data.documents.length > 0}
      <section class="flex flex-col gap-3" aria-labelledby="einvoice-cancel-h">
        <h2 id="einvoice-cancel-h" class="text-base font-semibold text-foreground">
          {m.finance_einvoice_cancel_list_title()}
        </h2>
        <p class="text-sm text-muted-foreground">
          {m.finance_einvoice_cancel_list_lead({ count: cancelList.data.documents.length })}
        </p>
        <Button variant="outline" class="w-fit" onclick={downloadCancelList}
          ><Icon name="download" size={16} />{m.finance_einvoice_cancel_list_download()}</Button
        >
      </section>
    {/if}

    <section class="flex flex-col gap-3" aria-labelledby="einvoice-docs-h">
      <h2 id="einvoice-docs-h" class="text-base font-semibold text-foreground">
        {m.finance_einvoice_documents_title()}
      </h2>
      {#if docs.isError && !docs.data}
        <ErrorState
          title={m.finance_einvoice_load_failed()}
          message={toPresentedError(docs.error).message}
          onRetry={() => docs.refetch()}
          class="items-start text-left"
        />
      {:else if docs.isPending}
        <ul class="divide-y border-y" aria-busy="true">
          {#each placeholders as i (i)}
            <li class="flex items-center justify-between gap-4 py-3.5">
              <div class="flex flex-col gap-1.5">
                <Skeleton class="h-4 w-40" /><Skeleton class="h-3 w-24" />
              </div>
              <Skeleton class="h-6 w-20" />
            </li>
          {/each}
        </ul>
      {:else if view && view.documents.length === 0}
        <EmptyState
          title={m.finance_einvoice_empty()}
          description={m.finance_einvoice_empty_body()}
          class="items-start text-left"
        />
      {:else if view}
        <ul class="divide-y border-y">
          {#each view.documents as doc (`${doc.sourceKind}:${doc.sourceId}`)}
            <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div class="flex min-w-0 flex-col gap-0.5">
                <span class="flex flex-wrap items-center gap-2">
                  <a
                    href={`${p.tenant}/orders/${encodeURIComponent(doc.orderId)}`}
                    class="-my-2 inline-flex min-h-11 items-center py-2 text-sm font-medium text-foreground tabular-nums hover:underline"
                    >{doc.docNumber}</a
                  >
                  <span class="text-xs text-muted-foreground"
                    >{doc.docType === 'CRN'
                      ? m.finance_einvoice_type_credit_note()
                      : doc.docType === 'DBN'
                        ? m.finance_einvoice_type_debit_note()
                        : m.finance_einvoice_type_invoice()}</span
                  >
                </span>
                <span class="text-xs text-muted-foreground tabular-nums">
                  {formatDateKey(doc.docDate)} · {signedMoney(doc.value, cur)}{#if many}
                    · {doc.outletName}{/if}
                </span>
                {#if doc.problems.length && (doc.status === 'pending' || doc.status === 'failed')}
                  <span class="text-xs text-destructive"
                    >{doc.problems.map(einvoiceProblemLabel).join(' · ')}</span
                  >
                {/if}
                {#if doc.status === 'failed' && doc.lastError}
                  <span class="text-xs text-destructive">{doc.lastError}</span>
                {/if}
                {#if doc.ackNo}
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{m.finance_einvoice_ack_no({ ack: doc.ackNo })}</span
                  >
                {/if}
              </div>
              <div class="flex items-center gap-2">
                <Badge tone={einvoiceStatusTone(doc.status)}
                  >{einvoiceStatusLabel(doc.status)}</Badge
                >
                {#if access.einvoice.cancel && doc.status === 'generated' && doc.documentId}
                  <Button
                    variant="ghost"
                    size="sm"
                    onclick={() => {
                      cancelling = doc;
                      cancelOpen = true;
                    }}>{m.finance_einvoice_cancel_action()}</Button
                  >
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>

  <CancelIrnDialog
    bind:open={cancelOpen}
    document={cancelling}
    businessId={p.businessId}
    {client}
    onSaved={refresh}
  />
{/if}

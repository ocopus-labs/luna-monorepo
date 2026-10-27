<script lang="ts">
  import {
    confirmEwayBillCancelled,
    dateKey,
    ewayBillFileText,
    ewayBillKeys,
    exportEwayBillBulk,
    exportEwayBillPartB,
    fetchEwayBillCancelList,
    fetchEwayBillDocuments,
    formatDateKey,
    importEwayBillResponse,
    monthStart,
    signedMoney,
    toPresentedError,
    type EwayBillDocument,
    type EwayBillImport,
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
  import CancelEwayBillDialog from '$lib/finance/gst/CancelEwayBillDialog.svelte';
  import EwayTransportDialog from '$lib/finance/gst/EwayTransportDialog.svelte';
  import {
    ewayImportErrorLabel,
    ewayModeLabel,
    ewayProblemLabel,
    ewayStatusLabel,
    ewayStatusTone,
  } from '$lib/finance/gst/eway-bill-labels';
  import type { PageProps } from './$types';

  /**
   * RX-25: e-way bill by manual bulk upload. Pick a range → the GSTIN's
   * invoices that move goods above the state threshold → add the transport
   * details → download the portal's bulk file → upload it on the e-way bill
   * portal → import the result here, which records each number and validity
   * (the invoice then prints it). A vehicle change goes back through the
   * Part-B file. On e-invoicing, the details ride in the e-invoice file and
   * the number comes back with the IRN. No buyer names, GSTINs or addresses
   * on screen: they are only inside the downloaded file.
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
  let showAll = $state(false);
  const ready = $derived(!!p && !!access?.ewayBill.read && access.registered && !!from && !!to);

  const docs = createQuery(() => ({
    queryKey: ewayBillKeys.documents(p?.businessId ?? '', from, to, showAll),
    queryFn: () => fetchEwayBillDocuments(client, p!.businessId, from, to, showAll),
    enabled: ready,
  }));
  const cancelList = createQuery(() => ({
    queryKey: ewayBillKeys.cancelList(p?.businessId ?? ''),
    queryFn: () => fetchEwayBillCancelList(client, p!.businessId),
    enabled: ready && !!access?.ewayBill.cancel,
  }));

  const view = $derived(docs.data ?? null);
  const cur = $derived(p?.currency ?? 'INR');
  const many = $derived((view?.outlets.length ?? 0) > 1);
  const placeholders = Array.from({ length: 5 }, (_, i) => i);
  const fmtTime = (iso: string | Date | null | undefined) =>
    iso
      ? new Intl.DateTimeFormat('en-IN', {
          timeZone: p?.timezone ?? 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        }).format(new Date(iso))
      : '';

  let includeExported = $state(false);
  let exporting = $state(false);
  let exportingPartB = $state(false);
  let importing = $state(false);
  let imported = $state<EwayBillImport | null>(null);
  let selected = $state<EwayBillDocument | null>(null);
  let transportOpen = $state(false);
  let cancelOpen = $state(false);

  function refresh() {
    if (!p) return;
    void queryClient.invalidateQueries({ queryKey: ewayBillKeys.all(p.businessId) });
  }

  async function downloadBulk() {
    if (!p || exporting) return;
    exporting = true;
    try {
      const out = await exportEwayBillBulk(client, p.businessId, { from, to, includeExported });
      await saveFile(new Blob([ewayBillFileText(out)], { type: 'application/json' }), out.fileName);
      toast.success(m.finance_eway_exported({ count: out.documentCount }), {
        description:
          out.remaining > 0 ? m.finance_eway_exported_more({ count: out.remaining }) : undefined,
      });
      refresh();
    } catch (e) {
      toast.error(m.finance_eway_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exporting = false;
    }
  }

  async function downloadPartB() {
    if (!p || exportingPartB) return;
    exportingPartB = true;
    try {
      const out = await exportEwayBillPartB(client, p.businessId);
      await saveFile(new Blob([ewayBillFileText(out)], { type: 'application/json' }), out.fileName);
      toast.success(m.finance_eway_partb_exported({ count: out.documentCount }));
      refresh();
    } catch (e) {
      toast.error(m.finance_eway_export_failed(), { description: toPresentedError(e).message });
    } finally {
      exportingPartB = false;
    }
  }

  async function upload(files: File[]) {
    const file = files[0];
    if (!p || !file || importing) return;
    importing = true;
    imported = null;
    try {
      imported = await importEwayBillResponse(client, p.businessId, file, file.name);
      toast.success(m.finance_eway_imported({ count: imported.counts.generated }));
      refresh();
    } catch (e) {
      toast.error(m.finance_eway_import_failed(), { description: toPresentedError(e).message });
    } finally {
      importing = false;
    }
  }

  async function downloadCancelList() {
    const list = cancelList.data;
    if (!list || list.file.length === 0) return;
    await saveFile(
      new Blob([JSON.stringify(list.file)], { type: 'application/json' }),
      `ewaybill-cancel-${list.gstin}.json`,
    );
  }

  async function confirmCancelled(documentId: string) {
    if (!p) return;
    try {
      await confirmEwayBillCancelled(client, p.businessId, documentId);
      toast.success(m.finance_eway_cancel_confirmed());
      refresh();
    } catch (e) {
      toast.error(m.finance_eway_cancel_confirm_failed(), {
        description: toPresentedError(e).message,
      });
    }
  }

  function openTransport(doc: EwayBillDocument) {
    selected = doc;
    transportOpen = true;
  }

  const importErrors = $derived(imported?.results.filter((r) => r.outcome === 'error') ?? []);
  const gstHref = $derived(p ? `${p.tenant}/gst` : null);
  const einvoiceHref = $derived(p && access?.einvoice.read ? `${p.tenant}/gst/einvoice` : null);
  const editable = (d: EwayBillDocument) =>
    d.status !== 'cancelled' && d.status !== 'cancel_requested';
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>E-way bill{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.ewayBill.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_eway_forbidden()}
    body={m.finance_eway_forbidden_body()}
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
        {m.finance_eway_page_title()}
      </h1>
      <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">
        {m.finance_eway_page_lead()}
      </p>
      {#if view}
        <p class="text-sm text-foreground tabular-nums">
          {m.finance_einvoice_gstin({ gstin: view.gstin })}{#if many}
            · {m.finance_einvoice_outlets({ count: view.outlets.length })}{/if}
        </p>
      {/if}
    </header>
    <GstNav tenant={p.tenant} {access} current="eway" class="-mt-4" />

    {#if view?.einvoicing}
      <Alert tone="info">
        {m.finance_eway_irp_note()}
        {#if einvoiceHref}
          <a href={einvoiceHref} class="font-medium underline">{m.finance_einvoice_open_files()}</a>
        {/if}
      </Alert>
    {/if}

    <ol class="grid gap-4 text-sm sm:grid-cols-3">
      <li class="flex flex-col gap-1 border-t pt-3">
        <span class="font-medium text-foreground">{m.finance_eway_step1_title()}</span>
        <span class="text-muted-foreground">{m.finance_eway_step1_body()}</span>
      </li>
      <li class="flex flex-col gap-1 border-t pt-3">
        <span class="font-medium text-foreground">{m.finance_eway_step2_title()}</span>
        <span class="text-muted-foreground">{m.finance_eway_step2_body()}</span>
      </li>
      <li class="flex flex-col gap-1 border-t pt-3">
        <span class="font-medium text-foreground">{m.finance_eway_step3_title()}</span>
        <span class="text-muted-foreground">{m.finance_eway_step3_body()}</span>
      </li>
    </ol>

    <section class="flex flex-col gap-4" aria-labelledby="eway-file-h">
      <h2 id="eway-file-h" class="text-base font-semibold text-foreground">
        {m.finance_eway_file_title()}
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
            <dt class="text-muted-foreground">{m.finance_eway_count_blocked()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.blocked}</dd>
          </div>
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_einvoice_count_exported()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.exported}</dd>
          </div>
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_eway_count_generated()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.generated}</dd>
          </div>
          <div class="flex flex-col">
            <dt class="text-muted-foreground">{m.finance_eway_count_partb()}</dt>
            <dd class="text-lg font-semibold tabular-nums">{view.counts.partB}</dd>
          </div>
        </dl>
      {/if}
      <div class="flex flex-wrap items-center gap-3">
        {#if access.ewayBill.export}
          <Button
            onclick={downloadBulk}
            disabled={exporting ||
              !view ||
              view.counts.ready + (includeExported ? view.counts.exported : 0) === 0}
          >
            <Icon name="download" size={16} />{exporting
              ? m.finance_einvoice_exporting()
              : m.finance_eway_download()}
          </Button>
          <Button
            variant="outline"
            onclick={downloadPartB}
            disabled={exportingPartB || !view || view.counts.partB === 0}
          >
            <Icon name="download" size={16} />{m.finance_eway_download_partb()}
          </Button>
        {/if}
        {#if access.ewayBill.import}
          <FileButton
            accept=".json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            disabled={importing}
            onSelect={upload}
          >
            <Icon name="upload" size={16} />{importing
              ? m.finance_einvoice_importing()
              : m.finance_eway_upload()}
          </FileButton>
        {/if}
      </div>
      <div class="flex flex-wrap gap-x-6 gap-y-2">
        {#if access.ewayBill.export}
          <Field.Root orientation="horizontal" class="w-fit">
            <Checkbox bind:checked={includeExported} />
            <Field.Label>{m.finance_einvoice_include_exported()}</Field.Label>
          </Field.Root>
        {/if}
        <Field.Root orientation="horizontal" class="w-fit">
          <Checkbox bind:checked={showAll} />
          <Field.Label>{m.finance_eway_show_all()}</Field.Label>
        </Field.Root>
      </div>
      {#if imported}
        <Alert tone={importErrors.length ? 'warning' : 'success'}>
          {m.finance_eway_import_summary({
            generated: imported.counts.generated,
            updated: imported.counts.updated,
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
                <span class="text-destructive">{ewayImportErrorLabel(row.error)}</span>
              </li>
            {/each}
          </ul>
        {/if}
      {/if}
    </section>

    {#if access.ewayBill.cancel && cancelList.data && cancelList.data.documents.length > 0}
      <section class="flex flex-col gap-3" aria-labelledby="eway-cancel-h">
        <h2 id="eway-cancel-h" class="text-base font-semibold text-foreground">
          {m.finance_eway_cancel_list_title()}
        </h2>
        <p class="text-sm text-muted-foreground">
          {m.finance_eway_cancel_list_lead({ count: cancelList.data.documents.length })}
        </p>
        <Button variant="outline" class="w-fit" onclick={downloadCancelList}
          ><Icon name="download" size={16} />{m.finance_einvoice_cancel_list_download()}</Button
        >
        <ul class="divide-y border-y text-sm">
          {#each cancelList.data.documents as c (c.id)}
            <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
              <span class="font-mono tabular-nums">{c.ewbNo} · {c.docNumber}</span>
              <Button variant="ghost" size="sm" onclick={() => confirmCancelled(c.id)}
                >{m.finance_eway_cancel_confirm()}</Button
              >
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <section class="flex flex-col gap-3" aria-labelledby="eway-docs-h">
      <h2 id="eway-docs-h" class="text-base font-semibold text-foreground">
        {m.finance_eway_documents_title()}
      </h2>
      {#if docs.isError && !docs.data}
        <ErrorState
          title={m.finance_eway_load_failed()}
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
          title={m.finance_eway_empty()}
          description={m.finance_eway_empty_body()}
          class="items-start text-left"
        />
      {:else if view}
        <ul class="divide-y border-y">
          {#each view.documents as doc (`${doc.sourceKind}:${doc.sourceId}`)}
            <li class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
              <div class="flex min-w-0 flex-col gap-0.5">
                <span class="flex flex-wrap items-center gap-2">
                  {#if doc.orderId}
                    <a
                      href={`${p.tenant}/orders/${encodeURIComponent(doc.orderId)}`}
                      class="-my-2 inline-flex min-h-11 items-center py-2 text-sm font-medium text-foreground tabular-nums hover:underline"
                      >{doc.docNumber}</a
                    >
                  {:else}
                    <span class="text-sm font-medium text-foreground tabular-nums"
                      >{doc.docNumber}</span
                    >
                  {/if}
                  <span class="text-xs text-muted-foreground"
                    >{doc.interState
                      ? m.finance_eway_inter_state()
                      : m.finance_eway_intra_state()}</span
                  >
                </span>
                <span class="text-xs text-muted-foreground tabular-nums">
                  {formatDateKey(doc.docDate)} · {signedMoney(doc.value, cur)}{#if many}
                    · {doc.outletName}{/if}
                </span>
                {#if !doc.required}
                  <span class="text-xs text-muted-foreground"
                    >{doc.checkNotifiedGoods
                      ? m.finance_eway_check_notified({ rule: doc.ruleNote ?? '' })
                      : m.finance_eway_below_threshold()}</span
                  >
                {/if}
                {#if doc.transport}
                  <span class="text-xs text-muted-foreground"
                    >{ewayModeLabel(doc.transport.mode)}{doc.transport.vehicleNo
                      ? ` · ${doc.transport.vehicleNo}`
                      : ''}{doc.distanceKm != null
                      ? ` · ${m.finance_eway_km({ km: doc.distanceKm })}`
                      : ''}</span
                  >
                {/if}
                {#if doc.problems.length && (doc.status === 'pending' || doc.status === 'draft' || doc.status === 'failed')}
                  <span class="text-xs text-destructive"
                    >{doc.problems.map(ewayProblemLabel).join(' · ')}</span
                  >
                {/if}
                {#if doc.status === 'failed' && doc.lastError}
                  <span class="text-xs text-destructive">{doc.lastError}</span>
                {/if}
                {#if doc.channel === 'irp' && !doc.ewbNo}
                  <span class="text-xs text-muted-foreground"
                    >{doc.byIrn ? m.finance_eway_by_irn() : m.finance_eway_with_einvoice()}</span
                  >
                {/if}
                {#if doc.ewbNo}
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{m.finance_eway_number_line({ number: doc.ewbNo })}{doc.validUntil
                      ? ` · ${m.finance_eway_valid_until({ at: fmtTime(doc.validUntil) })}`
                      : ` · ${m.finance_eway_part_a_only()}`}</span
                  >
                {/if}
                {#if doc.orderCancelled}
                  <span class="text-xs text-destructive">{m.finance_eway_order_cancelled()}</span>
                {/if}
                {#if doc.partBPending}
                  <span class="text-xs text-warning">{m.finance_eway_partb_waiting()}</span>
                {/if}
              </div>
              <div class="flex items-center gap-2">
                <Badge tone={ewayStatusTone(doc.status)}>{ewayStatusLabel(doc.status)}</Badge>
                {#if access.ewayBill.transport && editable(doc)}
                  <Button variant="ghost" size="sm" onclick={() => openTransport(doc)}
                    >{doc.ewbNo
                      ? m.finance_eway_change_vehicle()
                      : m.finance_eway_transport_action()}</Button
                  >
                {/if}
                {#if access.ewayBill.cancel && doc.cancellable && doc.documentId}
                  <Button
                    variant="ghost"
                    size="sm"
                    onclick={() => {
                      selected = doc;
                      cancelOpen = true;
                    }}>{m.finance_eway_cancel_action()}</Button
                  >
                {/if}
              </div>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  </div>

  <EwayTransportDialog
    bind:open={transportOpen}
    document={selected}
    businessId={p.businessId}
    {client}
    onSaved={refresh}
  />
  <CancelEwayBillDialog
    bind:open={cancelOpen}
    document={selected}
    businessId={p.businessId}
    {client}
    onSaved={refresh}
  />
{/if}

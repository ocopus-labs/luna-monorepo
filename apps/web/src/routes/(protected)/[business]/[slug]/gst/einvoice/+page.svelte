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
    taxKeys,
    toPresentedError,
    type EinvoiceDocument,
    type EinvoiceImport,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Badge,
    Button,
    Checkbox,
    DataTable,
    ErrorState,
    Field,
    FileButton,
    Icon,
    Input,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    actionsColumn,
    countText,
    createDataTable,
    moneyColumn,
    renderSnippet,
    type ColumnDef,
    type MiniSegment,
    toast,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import GstGate from '$lib/finance/gst/GstGate.svelte';
  import GstNav from '$lib/finance/gst/GstNav.svelte';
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
   * UI-4c: the file's state as figures (ready to send as the lead, the
   * documents by state as its bar; zero states are one quiet line), the
   * three steps, then the documents on the shared table with Cancel IRN in
   * the row menu.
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
  const gstHref = $derived(p && access?.read ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);

  // ── The file's state ─────────────────────────────────────────────────
  const stateBar = $derived.by<MiniSegment[]>(() => {
    if (!view) return [];
    const c = view.counts;
    return [
      {
        id: 'ready',
        label: m.finance_einvoice_count_ready(),
        value: c.ready,
        display: countText(c.ready),
        tone: 1 as const,
      },
      {
        id: 'blocked',
        label: m.finance_einvoice_count_blocked(),
        value: c.blocked,
        display: countText(c.blocked),
        tone: 'warning' as const,
      },
      {
        id: 'exported',
        label: m.finance_einvoice_count_exported(),
        value: c.exported,
        display: countText(c.exported),
        tone: 2 as const,
        hatched: true,
      },
      {
        id: 'generated',
        label: m.finance_einvoice_count_generated(),
        value: c.generated,
        display: countText(c.generated),
        tone: 3 as const,
      },
      {
        id: 'failed',
        label: m.finance_einvoice_count_failed(),
        value: c.failed,
        display: countText(c.failed),
        tone: 'destructive' as const,
      },
    ].filter((x) => x.value > 0);
  });

  // ── Documents ────────────────────────────────────────────────────────
  type Doc = EinvoiceDocument;
  const docType = (d: Doc) =>
    d.docType === 'CRN'
      ? m.finance_einvoice_type_credit_note()
      : d.docType === 'DBN'
        ? m.finance_einvoice_type_debit_note()
        : m.finance_einvoice_type_invoice();
  const statusSub = (d: Doc): string | null => {
    if (d.problems.length && (d.status === 'pending' || d.status === 'failed'))
      return d.problems.map(einvoiceProblemLabel).join(' · ');
    if (d.status === 'failed' && d.lastError) return d.lastError;
    if (d.ackNo) return m.finance_einvoice_ack_no({ ack: d.ackNo });
    return null;
  };
  const columns: ColumnDef<Doc>[] = [
    {
      id: 'doc',
      header: m.finance_ui_gst_col_document(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_ui_gst_col_document() },
      cell: ({ row }) => renderSnippet(docCell, row.original),
    },
    moneyColumn<Doc>({
      id: 'value',
      header: m.finance_gst_value(),
      amount: (d) => d.value,
      currency: () => cur,
      def: { size: 140 },
    }),
    {
      id: 'status',
      header: m.finance_ui_gst_col_state(),
      enableSorting: false,
      meta: { label: m.finance_ui_gst_col_state() },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    actionsColumn<Doc>({
      label: (d) => d.docNumber,
      actions: (d) => [
        {
          label: m.finance_ui_gst_open_order(),
          href: `${p!.tenant}/orders/${encodeURIComponent(d.orderId)}`,
        },
        ...(access?.einvoice.cancel && d.status === 'generated' && d.documentId
          ? [
              {
                label: m.finance_einvoice_cancel_action(),
                variant: 'destructive' as const,
                separatorBefore: true,
                onSelect: () => {
                  cancelling = d;
                  cancelOpen = true;
                },
              },
            ]
          : []),
      ],
    }),
  ];
  const table = createDataTable<Doc>({
    get data() {
      return view?.documents ?? [];
    },
    columns,
    getRowId: (d) => `${d.sourceKind}:${d.sourceId}`,
  });
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>E-invoice{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#snippet docCell(d: Doc)}
  <span class="flex min-w-0 flex-col gap-0.5">
    <span class="text-sm font-medium text-foreground tabular-nums">{d.docNumber}</span>
    <span class="text-xs text-muted-foreground tabular-nums"
      >{docType(d)} · {formatDateKey(d.docDate)}{many ? ` · ${d.outletName}` : ''}</span
    >
  </span>
{/snippet}

{#snippet statusCell(d: Doc)}
  {@const sub = statusSub(d)}
  <span class="flex flex-col items-start gap-1 py-1">
    <Badge tone={einvoiceStatusTone(d.status)}>{einvoiceStatusLabel(d.status)}</Badge>
    {#if sub}
      <span
        class={[
          'text-xs whitespace-normal',
          d.status === 'pending' || d.status === 'failed'
            ? 'text-destructive'
            : 'text-muted-foreground tabular-nums',
        ]}>{sub}</span
      >
    {/if}
  </span>
{/snippet}

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader
      title={m.finance_einvoice_page_title()}
      description={m.finance_einvoice_page_lead()}
    >
      {#snippet meta()}
        {#if view}{m.finance_einvoice_gstin({ gstin: view.gstin })}{many
            ? ` · ${m.finance_einvoice_outlets({ count: view.outlets.length })}`
            : ''}{/if}
      {/snippet}
      {#snippet actions()}
        {#if access?.einvoice.read && access.registered}
          {#if access.einvoice.import}
            <FileButton
              variant="outline"
              accept=".json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={importing}
              onSelect={upload}
            >
              <Icon name="upload" size={16} />{importing
                ? m.finance_einvoice_importing()
                : m.finance_einvoice_upload()}
            </FileButton>
          {/if}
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
        {/if}
      {/snippet}
      {#snippet tabs()}
        <GstNav tenant={p.tenant} {access} current="einvoice" />
      {/snippet}
    </PageHeader>

    {#if !access.einvoice.read}
      <GstGate
        reason="forbidden"
        {gstHref}
        forbiddenTitle={m.finance_einvoice_forbidden()}
        forbiddenBody={m.finance_einvoice_forbidden_body()}
      />
    {:else if !access.registered}
      <GstGate reason="unregistered" {settingsHref} />
    {:else}
      <div class="flex flex-wrap items-end gap-4">
        <Field.Root class="w-44">
          <Field.Label>{m.finance_einvoice_from()}</Field.Label>
          <Input
            type="date"
            value={from}
            max={today}
            class="h-11"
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
            class="h-11"
            onchange={(e) => setQuery(page.url, { to: e.currentTarget.value || null })}
          />
        </Field.Root>
        {#if access.einvoice.export}
          <Field.Root orientation="horizontal" class="min-h-11 w-fit items-center">
            <Checkbox bind:checked={includeExported} />
            <Field.Label>{m.finance_einvoice_include_exported()}</Field.Label>
          </Field.Root>
        {/if}
      </div>

      {#if imported}
        <div class="flex flex-col gap-2" role="status">
          <p class={['text-sm', importErrors.length ? 'text-warning-ink' : 'text-success']}>
            {m.finance_einvoice_import_summary({
              generated: imported.counts.generated,
              unchanged: imported.counts.unchanged,
              cancelled: imported.counts.cancelled,
              failed: imported.counts.failed,
              errors: imported.counts.error,
            })}
          </p>
          {#if importErrors.length}
            <ul class="divide-y border-y text-sm">
              {#each importErrors as row (row.row)}
                <li
                  class="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
                >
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
        </div>
      {/if}

      {#if docs.isError && !docs.data}
        <ErrorState
          title={m.finance_einvoice_load_failed()}
          message={toPresentedError(docs.error).message}
          onRetry={() => docs.refetch()}
          class="items-start text-left"
        />
      {:else if docs.isPending}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.finance_einvoice_file_title()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_einvoice_count_ready()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_einvoice_count_exported()} value="" loading />
            <Kpi label={m.finance_einvoice_count_generated()} value="" loading />
          </KpiGrid>
          <TableSkeleton
            label={m.finance_einvoice_documents_title()}
            columns={[
              { label: m.finance_ui_gst_col_document() },
              { label: m.finance_gst_value(), numeric: true },
              { label: m.finance_ui_gst_col_state() },
            ]}
            rows={5}
          />
        </div>
      {:else if view && view.documents.length === 0}
        <PageEmpty
          kind="filtered"
          level={2}
          title={m.finance_einvoice_empty()}
          description={m.finance_einvoice_empty_body()}
        />
      {:else if view}
        {@const c = view.counts}
        <div class={['flex flex-col gap-10', docs.isFetching && 'opacity-70']}>
          <KpiGrid label={m.finance_einvoice_file_title()}>
            {#snippet lead()}
              <Kpi
                emphasis="lead"
                label={m.finance_einvoice_count_ready()}
                value={countText(c.ready)}
                sub={many
                  ? m.finance_ui_gst_einv_ready_sub_many({ count: view.outlets.length })
                  : m.finance_ui_gst_einv_ready_sub()}
              >
                {#if stateBar.length > 1}<MiniBar
                    label={m.finance_ui_gst_einv_by_state()}
                    segments={stateBar}
                  />{/if}
              </Kpi>
            {/snippet}
            {#if c.blocked > 0}
              <Kpi
                label={m.finance_einvoice_count_blocked()}
                value={countText(c.blocked)}
                tone="warning"
                sub={m.finance_ui_gst_einv_blocked_sub()}
              />
            {/if}
            {#if c.exported > 0}
              <Kpi
                label={m.finance_einvoice_count_exported()}
                value={countText(c.exported)}
                sub={m.finance_ui_gst_einv_exported_sub()}
              />
            {/if}
            <Kpi
              label={m.finance_einvoice_count_generated()}
              value={countText(c.generated)}
              quietLine={c.generated === 0 ? m.finance_ui_gst_einv_none_yet() : null}
            />
            {#if c.failed > 0}
              <Kpi
                label={m.finance_einvoice_count_failed()}
                value={countText(c.failed)}
                tone="destructive"
              />
            {/if}
          </KpiGrid>

          <Section title={m.finance_ui_gst_einv_how()}>
            <ol class="grid gap-4 text-sm sm:grid-cols-3">
              <li class="flex flex-col gap-1">
                <span class="font-medium text-foreground">{m.finance_einvoice_step1_title()}</span>
                <span class="text-muted-foreground">{m.finance_einvoice_step1_body()}</span>
              </li>
              <li class="flex flex-col gap-1">
                <span class="font-medium text-foreground">{m.finance_einvoice_step2_title()}</span>
                <span class="text-muted-foreground">{m.finance_einvoice_step2_body()}</span>
              </li>
              <li class="flex flex-col gap-1">
                <span class="font-medium text-foreground">{m.finance_einvoice_step3_title()}</span>
                <span class="text-muted-foreground">{m.finance_einvoice_step3_body()}</span>
              </li>
            </ol>
          </Section>

          {#if access.einvoice.cancel && cancelList.data && cancelList.data.documents.length > 0}
            <Section
              title={m.finance_einvoice_cancel_list_title()}
              description={m.finance_einvoice_cancel_list_lead({
                count: cancelList.data.documents.length,
              })}
            >
              <Button variant="outline" class="w-fit" onclick={downloadCancelList}
                ><Icon
                  name="download"
                  size={16}
                />{m.finance_einvoice_cancel_list_download()}</Button
              >
            </Section>
          {/if}

          <Section title={m.finance_einvoice_documents_title()} count={view.documents.length}>
            <DataTable
              model={table}
              label={m.finance_einvoice_documents_title()}
              stickyFirstColumn
              exportFilename={null}
            />
          </Section>
        </div>
      {/if}
    {/if}
  </div>

  <CancelIrnDialog
    bind:open={cancelOpen}
    document={cancelling}
    businessId={p.businessId}
    {client}
    onSaved={refresh}
  />
{/if}

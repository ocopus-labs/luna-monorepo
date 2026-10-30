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
    toPresentedError,
    type EwayBillDocument,
    type EwayBillImport,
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
    type RowAction,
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
   * UI-4c: the file's state as figures (ready as the lead, the documents
   * by state as its bar), the steps, then the documents on the shared table
   * (one status and one line under it) with Transport, Change vehicle and
   * Cancel in the row menu. The Part-B file shows only when a vehicle
   * change waits for it.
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
  const gstHref = $derived(p && access?.read ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);
  const einvoiceHref = $derived(p && access?.einvoice.read ? `${p.tenant}/gst/einvoice` : null);
  const editable = (d: EwayBillDocument) =>
    d.status !== 'cancelled' && d.status !== 'cancel_requested';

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
        label: m.finance_eway_count_blocked(),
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
        label: m.finance_eway_count_generated(),
        value: c.generated,
        display: countText(c.generated),
        tone: 3 as const,
      },
    ].filter((x) => x.value > 0);
  });

  // ── Documents ────────────────────────────────────────────────────────
  type Doc = EwayBillDocument;
  const failing = (d: Doc) =>
    d.status === 'pending' || d.status === 'draft' || d.status === 'failed';
  /** The one line under the status: the problem first, else the number, else the transport. */
  function statusSub(d: Doc): { text: string; tone: 'destructive' | 'warning' | 'muted' } | null {
    if (d.orderCancelled) return { text: m.finance_eway_order_cancelled(), tone: 'destructive' };
    if (d.problems.length && failing(d))
      return { text: d.problems.map(ewayProblemLabel).join(' · '), tone: 'destructive' };
    if (d.status === 'failed' && d.lastError) return { text: d.lastError, tone: 'destructive' };
    if (d.partBPending) return { text: m.finance_eway_partb_waiting(), tone: 'warning' };
    if (d.ewbNo)
      return {
        text: `${m.finance_eway_number_line({ number: d.ewbNo })}${
          d.validUntil
            ? ` · ${m.finance_eway_valid_until({ at: fmtTime(d.validUntil) })}`
            : ` · ${m.finance_eway_part_a_only()}`
        }`,
        tone: 'muted',
      };
    if (d.channel === 'irp')
      return {
        text: d.byIrn ? m.finance_eway_by_irn() : m.finance_eway_with_einvoice(),
        tone: 'muted',
      };
    if (d.transport)
      return {
        text: `${ewayModeLabel(d.transport.mode)}${d.transport.vehicleNo ? ` · ${d.transport.vehicleNo}` : ''}${
          d.distanceKm != null ? ` · ${m.finance_eway_km({ km: d.distanceKm })}` : ''
        }`,
        tone: 'muted',
      };
    if (!d.required)
      return {
        text: d.checkNotifiedGoods
          ? m.finance_eway_check_notified({ rule: d.ruleNote ?? '' })
          : m.finance_eway_below_threshold(),
        tone: 'muted',
      };
    return null;
  }
  function rowActions(d: Doc): RowAction[] {
    const out: RowAction[] = [];
    if (d.orderId)
      out.push({
        label: m.finance_ui_gst_open_order(),
        href: `${p!.tenant}/orders/${encodeURIComponent(d.orderId)}`,
      });
    if (access?.ewayBill.transport && editable(d))
      out.push({
        label: d.ewbNo ? m.finance_eway_change_vehicle() : m.finance_eway_transport_action(),
        onSelect: () => openTransport(d),
      });
    if (access?.ewayBill.cancel && d.cancellable && d.documentId)
      out.push({
        label: m.finance_eway_cancel_action(),
        variant: 'destructive',
        separatorBefore: out.length > 0,
        onSelect: () => {
          selected = d;
          cancelOpen = true;
        },
      });
    return out;
  }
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
    actionsColumn<Doc>({ label: (d) => d.docNumber, actions: rowActions }),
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
<svelte:head><title>E-way bill{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#snippet docCell(d: Doc)}
  <span class="flex min-w-0 flex-col gap-0.5">
    <span class="text-sm font-medium text-foreground tabular-nums">{d.docNumber}</span>
    <span class="text-xs text-muted-foreground tabular-nums"
      >{formatDateKey(d.docDate)} · {d.interState
        ? m.finance_eway_inter_state()
        : m.finance_eway_intra_state()}{many ? ` · ${d.outletName}` : ''}</span
    >
  </span>
{/snippet}

{#snippet statusCell(d: Doc)}
  {@const sub = statusSub(d)}
  <span class="flex flex-col items-start gap-1 py-1">
    <Badge tone={ewayStatusTone(d.status)}>{ewayStatusLabel(d.status)}</Badge>
    {#if sub}
      <span
        class={[
          'text-xs whitespace-normal tabular-nums',
          sub.tone === 'destructive'
            ? 'text-destructive'
            : sub.tone === 'warning'
              ? 'text-warning-ink'
              : 'text-muted-foreground',
        ]}>{sub.text}</span
      >
    {/if}
  </span>
{/snippet}

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={m.finance_eway_page_title()} description={m.finance_eway_page_lead()}>
      {#snippet meta()}
        {#if view}{m.finance_einvoice_gstin({ gstin: view.gstin })}{many
            ? ` · ${m.finance_einvoice_outlets({ count: view.outlets.length })}`
            : ''}{/if}
      {/snippet}
      {#snippet actions()}
        {#if access?.ewayBill.read && access.registered}
          {#if access.ewayBill.import}
            <FileButton
              variant="outline"
              accept=".json,.csv,.xlsx,application/json,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              disabled={importing}
              onSelect={upload}
            >
              <Icon name="upload" size={16} />{importing
                ? m.finance_einvoice_importing()
                : m.finance_eway_upload()}
            </FileButton>
          {/if}
          {#if access.ewayBill.export && view && view.counts.ready + view.counts.exported > 0}
            <Button
              onclick={downloadBulk}
              disabled={exporting ||
                view.counts.ready + (includeExported ? view.counts.exported : 0) === 0}
            >
              <Icon name="download" size={16} />{exporting
                ? m.finance_einvoice_exporting()
                : m.finance_eway_download()}
            </Button>
          {/if}
        {/if}
      {/snippet}
      {#snippet tabs()}
        <GstNav tenant={p.tenant} {access} current="eway" />
      {/snippet}
    </PageHeader>

    {#if !access.ewayBill.read}
      <GstGate
        reason="forbidden"
        {gstHref}
        forbiddenTitle={m.finance_eway_forbidden()}
        forbiddenBody={m.finance_eway_forbidden_body()}
      />
    {:else if !access.registered}
      <GstGate reason="unregistered" {settingsHref} />
    {:else}
      {#if view?.einvoicing}
        <p class="max-w-3xl text-sm text-muted-foreground">
          {m.finance_ui_gst_eway_irp()}
          {#if einvoiceHref}
            <a
              href={einvoiceHref}
              class="-my-2 inline-flex min-h-10 items-center py-2 font-medium text-foreground underline underline-offset-4"
              >{m.finance_einvoice_open_files()}</a
            >
          {/if}
        </p>
      {/if}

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
        {#if access.ewayBill.export}
          <Field.Root orientation="horizontal" class="min-h-11 w-fit items-center">
            <Checkbox bind:checked={includeExported} />
            <Field.Label>{m.finance_einvoice_include_exported()}</Field.Label>
          </Field.Root>
        {/if}
        <Field.Root orientation="horizontal" class="min-h-11 w-fit items-center">
          <Checkbox bind:checked={showAll} />
          <Field.Label>{m.finance_eway_show_all()}</Field.Label>
        </Field.Root>
      </div>

      {#if imported}
        <div class="flex flex-col gap-2" role="status">
          <p class={['text-sm', importErrors.length ? 'text-warning-ink' : 'text-success']}>
            {m.finance_eway_import_summary({
              generated: imported.counts.generated,
              updated: imported.counts.updated,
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
                  <span class="text-destructive">{ewayImportErrorLabel(row.error)}</span>
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      {/if}

      {#if docs.isError && !docs.data}
        <ErrorState
          title={m.finance_eway_load_failed()}
          message={toPresentedError(docs.error).message}
          onRetry={() => docs.refetch()}
          class="items-start text-left"
        />
      {:else if docs.isPending}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.finance_eway_file_title()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_einvoice_count_ready()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_einvoice_count_exported()} value="" loading />
            <Kpi label={m.finance_eway_count_generated()} value="" loading />
          </KpiGrid>
          <TableSkeleton
            label={m.finance_eway_documents_title()}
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
          title={m.finance_eway_empty()}
          description={m.finance_eway_empty_body()}
        />
      {:else if view}
        {@const c = view.counts}
        <div class={['flex flex-col gap-10', docs.isFetching && 'opacity-70']}>
          <KpiGrid label={m.finance_eway_file_title()}>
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
                label={m.finance_eway_count_blocked()}
                value={countText(c.blocked)}
                tone="warning"
                sub={m.finance_ui_gst_einv_blocked_sub()}
              />
            {/if}
            {#if c.exported > 0}
              <Kpi
                label={m.finance_einvoice_count_exported()}
                value={countText(c.exported)}
                sub={m.finance_ui_gst_eway_exported_sub()}
              />
            {/if}
            <Kpi
              label={m.finance_eway_count_generated()}
              value={countText(c.generated)}
              quietLine={c.generated === 0 ? m.finance_ui_gst_eway_none_yet() : null}
            />
            {#if c.partB > 0}
              <Kpi
                label={m.finance_eway_count_partb()}
                value={countText(c.partB)}
                tone="warning"
                sub={m.finance_eway_partb_waiting()}
              />
            {/if}
          </KpiGrid>

          {#if c.partB > 0 && access.ewayBill.export}
            <Section
              title={m.finance_eway_count_partb()}
              description={m.finance_ui_gst_eway_partb_lead({ count: c.partB })}
            >
              <Button
                variant="outline"
                class="w-fit"
                onclick={downloadPartB}
                disabled={exportingPartB}
              >
                <Icon name="download" size={16} />{m.finance_eway_download_partb()}
              </Button>
            </Section>
          {/if}

          <Section title={m.finance_ui_gst_einv_how()}>
            <ol class="grid gap-4 text-sm sm:grid-cols-3">
              <li class="flex flex-col gap-1">
                <span class="font-medium text-foreground">{m.finance_eway_step1_title()}</span>
                <span class="text-muted-foreground">{m.finance_eway_step1_body()}</span>
              </li>
              <li class="flex flex-col gap-1">
                <span class="font-medium text-foreground">{m.finance_eway_step2_title()}</span>
                <span class="text-muted-foreground">{m.finance_eway_step2_body()}</span>
              </li>
              <li class="flex flex-col gap-1">
                <span class="font-medium text-foreground">{m.finance_eway_step3_title()}</span>
                <span class="text-muted-foreground">{m.finance_eway_step3_body()}</span>
              </li>
            </ol>
          </Section>

          {#if access.ewayBill.cancel && cancelList.data && cancelList.data.documents.length > 0}
            <Section
              title={m.finance_eway_cancel_list_title()}
              description={m.finance_eway_cancel_list_lead({
                count: cancelList.data.documents.length,
              })}
            >
              {#snippet actions()}
                <Button variant="outline" onclick={downloadCancelList}
                  ><Icon
                    name="download"
                    size={16}
                  />{m.finance_einvoice_cancel_list_download()}</Button
                >
              {/snippet}
              <ul class="divide-y border-y text-sm">
                {#each cancelList.data.documents as cl (cl.id)}
                  <li
                    class="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
                  >
                    <span class="tabular-nums">{cl.ewbNo} · {cl.docNumber}</span>
                    <Button variant="outline" onclick={() => confirmCancelled(cl.id)}
                      >{m.finance_eway_cancel_confirm()}</Button
                    >
                  </li>
                {/each}
              </ul>
            </Section>
          {/if}

          <Section title={m.finance_eway_documents_title()} count={view.documents.length}>
            <DataTable
              model={table}
              label={m.finance_eway_documents_title()}
              stickyFirstColumn
              exportFilename={null}
            />
          </Section>
        </div>
      {/if}
    {/if}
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

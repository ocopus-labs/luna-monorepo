<script lang="ts">
  import {
    GSTR2B_STATUS_ORDER,
    dateKey,
    fetchGstr2bSummary,
    filterGstr2bRows,
    formatCount,
    formatDate,
    formatDayKey,
    formatMoney,
    gstr2bCsvPath,
    gstr2bDocumentPath,
    gstr2bKeys,
    importGstr2b,
    monthName,
    shiftMonth,
    signedMoney,
    toPresentedError,
    type Gstr2bImportResult,
    type Gstr2bReconRow,
    type Gstr2bReconStatus,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Button,
    DataTable,
    ErrorState,
    FileButton,
    Icon,
    Input,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    StatusBadge,
    TableSkeleton,
    actionsColumn,
    countText,
    createDataTable,
    moneyText,
    renderSnippet,
    type ColumnDef,
    toast,
    type BadgeTone,
  } from '@ocopus/ui';
  import { SankeyChart, type FlowLink, type FlowNode } from '@ocopus/ui/charts';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import GstGate from '$lib/finance/gst/GstGate.svelte';
  import GstMonth from '$lib/finance/gst/GstMonth.svelte';
  import GstNav from '$lib/finance/gst/GstNav.svelte';
  import GstinMissing from '$lib/finance/gst/GstinMissing.svelte';
  import { isNoGstinError } from '$lib/finance/gst/gstin';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { setQuery } from '$lib/finance/expenses/url';
  import { downloadApiFileOrToast } from '$lib/files/save';
  import type { PageProps } from './$types';

  /**
   * RX-50: GSTR-2B for the business's GSTIN, one month. The owner imports
   * the JSON the GST portal hands out; the server matches it against the
   * purchase bills, debit notes and transfer invoices on the GSTIN (the same
   * outlets as GSTR-1/3B) and returns each document with its verdict and
   * both sides' figures. The screen filters and shows them; it never sums
   * money. Suppliers' GSTINs and names are business data.
   * UI-4c Report: the ITC in the statement as the lead, the verdict counts
   * that need a look as tiles, a sankey of where the tax on each side
   * lands (GSTR-2B and your books → matched, differs, missing on either
   * side), then the documents on the shared table with the link to each
   * document in its row menu.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.gst);
  const client = browserStaffClient();
  const queryClient = useQueryClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const thisMonth = $derived(today.slice(0, 7));
  const month = $derived.by(() => {
    const q = page.url.searchParams.get('month');
    if (q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) && q <= thisMonth) return q;
    // GSTR-2B for a month is generated on the 14th of the next.
    return thisMonth ? shiftMonth(thisMonth, -1) : '';
  });
  const TOLERANCES = ['0', '1', '5', '10', '100'] as const;
  const tolerance = $derived.by(() => {
    const t = page.url.searchParams.get('tolerance');
    return t && (TOLERANCES as readonly string[]).includes(t) ? Number(t) : 1;
  });
  const statusFilter = $derived.by((): Gstr2bReconStatus | 'all' => {
    const s = page.url.searchParams.get('status');
    return s && (GSTR2B_STATUS_ORDER as readonly string[]).includes(s)
      ? (s as Gstr2bReconStatus)
      : 'all';
  });
  let search = $state('');

  const ready = $derived(!!p && !!access?.gstr2b && access.registered && !!month);
  const summary = createQuery(() => ({
    queryKey: gstr2bKeys.summary(p?.businessId ?? '', month, tolerance),
    queryFn: () => fetchGstr2bSummary(client, p!.businessId, month, tolerance),
    enabled: ready,
  }));
  const s = $derived(summary.data ?? null);
  const rows = $derived(s ? filterGstr2bRows(s.rows, statusFilter, search) : []);
  const TITLE = 'GSTR-2B';
  const CUR = 'INR';
  const amt = (n: number) => signedMoney(n, CUR);
  const short = (n: number) => moneyText(n, CUR)?.short ?? '';

  const statusLabel = (st: Gstr2bReconStatus): string =>
    ({
      matched: m.finance_gstr2b_status_matched(),
      mismatch: m.finance_gstr2b_status_mismatch(),
      missing_in_books: m.finance_gstr2b_status_missing_in_books(),
      missing_in_2b: m.finance_gstr2b_status_missing_in_2b(),
      itc_not_available: m.finance_gstr2b_status_itc_not_available(),
      not_tracked: m.finance_gstr2b_status_not_tracked(),
    })[st];
  const statusTone = (st: Gstr2bReconStatus): Exclude<BadgeTone, 'outline'> =>
    (
      ({
        matched: 'success',
        mismatch: 'warning',
        missing_in_books: 'destructive',
        missing_in_2b: 'warning',
        itc_not_available: 'destructive',
        not_tracked: 'neutral',
      }) as const
    )[st];
  const reasonLabel = (r: Gstr2bReconRow['itcReason']): string | null =>
    r
      ? {
          place_of_supply: m.finance_gstr2b_reason_place_of_supply(),
          time_limit: m.finance_gstr2b_reason_time_limit(),
          ims_rejected: m.finance_gstr2b_reason_ims_rejected(),
          other: m.finance_gstr2b_reason_other(),
        }[r]
      : null;
  const docTypeLabel = (t: Gstr2bReconRow['docType']): string =>
    t === 'CN'
      ? m.finance_gstr2b_doc_cn()
      : t === 'DN'
        ? m.finance_gstr2b_doc_dn()
        : t === 'ISDI' || t === 'ISDC'
          ? m.finance_gstr2b_doc_isd()
          : t === 'BOE'
            ? m.finance_gstr2b_doc_boe()
            : m.finance_gstr2b_doc_inv();
  const docLabel = (d: NonNullable<Gstr2bReconRow['document']>): string =>
    ({
      bill: m.finance_gstr2b_kind_bill({ ref: d.reference }),
      debit_note: m.finance_gstr2b_kind_debit_note({ ref: d.reference }),
      transfer_invoice: m.finance_gstr2b_kind_transfer_invoice({ ref: d.reference }),
      transfer_credit_note: m.finance_gstr2b_kind_transfer_credit_note({ ref: d.reference }),
    })[d.kind];
  const diffLabel = (r: Gstr2bReconRow): string =>
    r.differences
      .map((f) =>
        f === 'taxable'
          ? m.finance_gstr2b_field_taxable()
          : f === 'date'
            ? m.finance_gstr2b_field_date()
            : f.toUpperCase(),
      )
      .join(', ');
  const docHref = (r: Gstr2bReconRow) =>
    p ? gstr2bDocumentPath(p.tenant, r.document, p.businessId) : null;

  const statusOptions = $derived([
    { value: 'all', label: m.finance_gstr2b_filter_all() },
    ...GSTR2B_STATUS_ORDER.map((st) => ({
      value: st,
      label: `${statusLabel(st)} (${formatCount(s?.totals.find((x) => x.status === st)?.count ?? 0)})`,
    })),
  ]);
  const toleranceOptions = $derived(
    TOLERANCES.map((t) => ({
      value: t,
      label: m.finance_gstr2b_tolerance_value({ amount: formatMoney(Number(t), 'INR') }),
    })),
  );

  let importing = $state(false);
  let imported = $state<Gstr2bImportResult | null>(null);
  async function upload(files: File[]) {
    if (!p || !files.length || importing) return;
    importing = true;
    imported = null;
    try {
      imported = await importGstr2b(client, p.businessId, files, month);
      await queryClient.invalidateQueries({ queryKey: gstr2bKeys.all(p.businessId) });
    } catch (e) {
      toast.error(m.finance_gstr2b_import_failed(), {
        description: toPresentedError(e).message,
      });
    } finally {
      importing = false;
    }
  }

  const base = $derived(publicEnv().PUBLIC_API_BASE);
  let downloading = $state(false);
  async function download() {
    if (!p || !s) return;
    downloading = true;
    try {
      const [y, mo] = month.split('-');
      await downloadApiFileOrToast(
        `${base}${gstr2bCsvPath(p.businessId, month, tolerance)}`,
        `GSTR2B_RECON_${s.gstin}_${mo}${y}.csv`,
      );
    } finally {
      downloading = false;
    }
  }
  const gstHref = $derived(p && access?.read ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);

  // ── Summary: the statement's ITC, and the verdicts that need a look ───
  const total = (st: Gstr2bReconStatus) => s?.totals.find((x) => x.status === st) ?? null;
  const countOf = (st: Gstr2bReconStatus) => total(st)?.count ?? 0;
  const lookCount = $derived(countOf('mismatch') + countOf('missing_in_books'));

  // ── Where the tax on each side lands (sankey) ─────────────────────────
  const flowNodes = $derived<FlowNode[]>([
    { id: 'gstr2b', label: m.finance_ui_gst_r2b_in_2b(), tone: 1 },
    { id: 'books', label: m.finance_ui_gst_r2b_in_books(), tone: 3 },
    ...GSTR2B_STATUS_ORDER.map((st) => ({ id: st, label: statusLabel(st) })),
  ]);
  const flowLinks = $derived.by<FlowLink[]>(() => {
    if (!s) return [];
    const out: FlowLink[] = [];
    for (const t of s.totals) {
      if (t.gstr2b.tax > 0)
        out.push({
          source: 'gstr2b',
          target: t.status,
          value: t.gstr2b.tax,
          display: short(t.gstr2b.tax),
        });
      if (t.books.tax > 0)
        out.push({
          source: 'books',
          target: t.status,
          value: t.books.tax,
          display: short(t.books.tax),
          pending: t.status === 'missing_in_2b',
        });
    }
    return out;
  });

  // ── The documents ─────────────────────────────────────────────────────
  type Row = Gstr2bReconRow & { key: string };
  const keyedRows = $derived<Row[]>(
    rows.map((r, i) => ({
      ...r,
      key: `${r.source}-${r.section ?? ''}-${r.supplierGstin ?? ''}-${r.docNumber}-${r.document?.id ?? ''}-${i}`,
    })),
  );
  const statusSub = (r: Gstr2bReconRow): string | null => {
    if (r.differences.length)
      return `${m.finance_gstr2b_differs({ fields: diffLabel(r) })}${r.difference ? ` · ${m.finance_gstr2b_col_difference()} ${amt(r.difference.tax)}` : ''}`;
    if (r.status === 'itc_not_available') return reasonLabel(r.itcReason);
    if (r.otherPeriod) return m.finance_gstr2b_other_period({ month: monthName(r.otherPeriod) });
    if (r.document?.claimPeriod && r.document.claimPeriod !== s?.period)
      return m.finance_gstr2b_counted_in({ month: monthName(r.document.claimPeriod) });
    if (r.matchedBy === 'amount') return m.finance_gstr2b_matched_by_amount();
    return null;
  };
  const docColumns: ColumnDef<Row>[] = [
    {
      id: 'document',
      header: m.finance_gstr2b_col_document(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_gstr2b_col_document() },
      cell: ({ row }) => renderSnippet(docCell, row.original),
    },
    {
      id: 'supplier',
      header: m.finance_gstr2b_col_supplier(),
      enableSorting: false,
      meta: { label: m.finance_gstr2b_col_supplier(), hideOnMobile: true },
      cell: ({ row }) => renderSnippet(supplierCell, row.original),
    },
    {
      id: 'gstr2b',
      header: m.finance_gstr2b_col_gstr2b_tax(),
      enableSorting: false,
      meta: { label: m.finance_gstr2b_col_gstr2b_tax(), numeric: true },
      cell: ({ row }) => renderSnippet(side, row.original.gstr2b),
    },
    {
      id: 'books',
      header: m.finance_gstr2b_col_luna_tax(),
      enableSorting: false,
      meta: { label: m.finance_gstr2b_col_luna_tax(), numeric: true },
      cell: ({ row }) => renderSnippet(side, row.original.books),
    },
    {
      id: 'status',
      header: m.finance_gstr2b_col_status(),
      enableSorting: false,
      meta: { label: m.finance_gstr2b_col_status() },
      cell: ({ row }) => renderSnippet(statusCell, row.original),
    },
    actionsColumn<Row>({
      label: (r) => r.docNumber,
      actions: (r) => {
        const href = docHref(r);
        return r.document && href
          ? [{ label: docLabel(r.document), href }]
          : [];
      },
    }),
  ];
  const docs = createDataTable<Row>({
    get data() {
      return keyedRows;
    },
    columns: docColumns,
    getRowId: (r) => r.key,
  });
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>GSTR-2B{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#snippet importButton(variant: 'primary' | 'outline')}
  {#if access?.gstr2bImport}
    <FileButton
      accept=".json,application/json"
      multiple
      {variant}
      disabled={importing}
      onSelect={upload}
    >
      <Icon name="upload" size={16} />{importing
        ? m.finance_gstr2b_importing()
        : m.finance_gstr2b_import()}
    </FileButton>
  {/if}
{/snippet}

{#snippet side(h: Gstr2bReconRow['gstr2b'])}
  {#if h}
    <span class="flex flex-col items-end">
      <span class="text-sm font-medium text-foreground tabular-nums">{amt(h.tax)}</span>
      <span class="text-xs whitespace-nowrap text-muted-foreground tabular-nums"
        >{m.finance_gstr2b_taxable({ amount: amt(h.taxable) })}</span
      >
    </span>
  {:else}
    <span class="text-sm text-muted-foreground"
      ><span aria-hidden="true">—</span><span class="sr-only">{m.common_none()}</span></span
    >
  {/if}
{/snippet}

{#snippet docCell(r: Row)}
  <span class="flex flex-col gap-0.5">
    <span class="text-sm font-medium text-foreground tabular-nums">{r.docNumber}</span>
    <span class="text-xs text-muted-foreground tabular-nums"
      >{docTypeLabel(r.docType)} · {formatDayKey(r.docDate)}{r.section
        ? ` · ${r.section.toUpperCase()}`
        : ''}{r.originalDocNumber
        ? ` · ${m.finance_gstr2b_amends({ number: r.originalDocNumber })}`
        : ''}</span
    >
  </span>
{/snippet}

{#snippet supplierCell(r: Row)}
  <span class="flex flex-col gap-0.5">
    <span class="text-sm whitespace-normal text-foreground"
      >{r.supplierName ?? r.document?.outletName ?? '—'}</span
    >
    {#if r.supplierGstin}
      <span class="text-xs text-muted-foreground tabular-nums">{r.supplierGstin}</span>
    {/if}
  </span>
{/snippet}

{#snippet statusCell(r: Row)}
  {@const sub = statusSub(r)}
  <span class="flex flex-col items-start gap-1 py-1">
    <StatusBadge tone={statusTone(r.status)} label={statusLabel(r.status)} />
    {#if sub}<span class="text-xs whitespace-normal text-muted-foreground">{sub}</span>{/if}
  </span>
{/snippet}

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={TITLE} description={m.finance_gstr2b_lead()}>
      {#snippet meta()}
        {#if s}{m.finance_einvoice_gstin({ gstin: s.gstin })} · {m.finance_gstr1_outlets({
            count: s.outlets.length,
          })}{s.imported
            ? ` · ${m.finance_gstr2b_imported_at({ date: formatDate(s.imported.importedAt, { timeZone: p.timezone }), outlet: s.imported.outletName })}`
            : ''}{/if}
      {/snippet}
      {#snippet actions()}
        {#if access?.gstr2b && access.registered && s?.imported}
          {@render importButton('outline')}
          <Button onclick={download} disabled={downloading}>
            <Icon name="download" size={16} />{downloading
              ? m.finance_gstr2b_downloading()
              : m.finance_gstr2b_download()}
          </Button>
        {/if}
      {/snippet}
      {#snippet tabs()}
        <GstNav tenant={p.tenant} {access} current="gstr2b" {month} />
      {/snippet}
    </PageHeader>

    {#if !access.gstr2b}
      <GstGate reason="forbidden" {gstHref} />
    {:else if !access.registered}
      <GstGate reason="unregistered" />
    {:else}
      <GstMonth
        {month}
        {thisMonth}
        fyStartMonth={p.fyStartMonth}
        onchange={(next) => setQuery(page.url, { month: next })}
      />

      {#if imported}
        <p
          class={['text-sm', imported.skippedCount > 0 ? 'text-warning-ink' : 'text-success']}
          role="status"
        >
          {imported.unchanged
            ? m.finance_gstr2b_import_unchanged()
            : m.finance_gstr2b_import_done({
                rows: formatCount(imported.rowCount),
                month: monthName(imported.period),
              })}
          {#if imported.skippedCount > 0}
            {m.finance_gstr2b_import_skipped({ count: formatCount(imported.skippedCount) })}
          {/if}
        </p>
      {/if}

      {#if summary.isError && !summary.data && isNoGstinError(summary.error)}
        <GstinMissing {settingsHref} />
      {:else if summary.isError && !summary.data}
        <ErrorState
          title={m.finance_gstr2b_error()}
          message={summary.error.message}
          onRetry={() => summary.refetch()}
          class="items-start text-left"
        />
      {:else if summary.isPending}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.finance_ui_gst_r2b_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_ui_gst_r2b_itc()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_gstr2b_status_matched()} value="" loading />
            <Kpi label={m.finance_ui_gst_r2b_look()} value="" loading />
          </KpiGrid>
          <TableSkeleton
            label={m.finance_gstr2b_loading()}
            columns={[
              { label: m.finance_gstr2b_col_document() },
              { label: m.finance_gstr2b_col_supplier() },
              { label: m.finance_gstr2b_col_gstr2b_tax(), numeric: true },
              { label: m.finance_gstr2b_col_luna_tax(), numeric: true },
              { label: m.finance_gstr2b_col_status() },
            ]}
            rows={6}
          />
        </div>
      {:else if s && !s.imported}
        {#if s.outletsNotIncluded > 0}
          <p class="text-sm text-warning-ink">
            {m.finance_gstr1_outlets_missing({ count: s.outletsNotIncluded })}
          </p>
        {/if}
        <PageEmpty
          kind="first-run"
          level={2}
          icon="tax"
          title={m.finance_gstr2b_empty({ month: monthName(month, false) })}
          description={m.finance_gstr2b_empty_desc()}
        >
          {#snippet actions()}
            {@render importButton('primary')}
          {/snippet}
        </PageEmpty>
      {:else if s}
        <div class={['flex flex-col gap-10', summary.isFetching && 'opacity-70']}>
          {#if s.outletsNotIncluded > 0 || s.booksTruncated}
            <div class="flex flex-col gap-1 text-sm text-warning-ink">
              {#if s.outletsNotIncluded > 0}
                <p>{m.finance_gstr1_outlets_missing({ count: s.outletsNotIncluded })}</p>
              {/if}
              {#if s.booksTruncated}<p>{m.finance_gstr2b_truncated()}</p>{/if}
            </div>
          {/if}

          <KpiGrid label={m.finance_ui_gst_r2b_summary()}>
            {#snippet lead()}
              <Kpi
                emphasis="lead"
                label={m.finance_ui_gst_r2b_itc()}
                amount={s.statementItc.tax}
                currency={CUR}
                sub={m.finance_ui_gst_r2b_itc_sub({
                  igst: short(s.statementItc.igst),
                  cgst: short(s.statementItc.cgst),
                  sgst: short(s.statementItc.sgst),
                })}
              />
            {/snippet}
            <Kpi
              label={m.finance_gstr2b_status_matched()}
              value={countText(countOf('matched'))}
              sub={total('matched')
                ? m.finance_ui_gst_r2b_tax_of({ amount: short(total('matched')!.gstr2b.tax) })
                : null}
            />
            {#if lookCount > 0}
              <Kpi
                label={m.finance_ui_gst_r2b_look()}
                value={countText(lookCount)}
                tone="warning"
                sub={m.finance_ui_gst_r2b_look_sub({
                  mismatch: countOf('mismatch'),
                  missing: countOf('missing_in_books'),
                })}
                action={{
                  href: `${page.url.pathname}?${new URLSearchParams({ month, status: countOf('mismatch') ? 'mismatch' : 'missing_in_books' }).toString()}`,
                  label: m.finance_ui_gst_r2b_review(),
                }}
              />
            {:else}
              <Kpi
                label={m.finance_ui_gst_r2b_look()}
                value="0"
                quietLine={m.finance_ui_gst_r2b_look_none()}
              />
            {/if}
            {#if countOf('missing_in_2b') > 0}
              <Kpi
                label={m.finance_gstr2b_status_missing_in_2b()}
                value={countText(countOf('missing_in_2b'))}
                sub={m.finance_ui_gst_r2b_tax_of({
                  amount: short(total('missing_in_2b')!.books.tax),
                })}
              />
            {/if}
            {#if countOf('itc_not_available') > 0}
              <Kpi
                label={m.finance_gstr2b_status_itc_not_available()}
                value={countText(countOf('itc_not_available'))}
                tone="destructive"
                sub={m.finance_ui_gst_r2b_tax_of({
                  amount: short(total('itc_not_available')!.gstr2b.tax),
                })}
              />
            {/if}
          </KpiGrid>

          {#if flowLinks.length}
            <Section
              title={m.finance_ui_gst_r2b_flow_title()}
              description={m.finance_ui_gst_r2b_flow_lead()}
            >
              <SankeyChart
                label={m.finance_ui_gst_r2b_flow_title()}
                description={m.finance_ui_gst_r2b_flow_lead()}
                nodes={flowNodes}
                links={flowLinks}
                scale={{ kind: 'money', currency: CUR }}
                valueLabel={m.finance_gstr1_tax()}
                pendingLabel={m.finance_gstr2b_status_missing_in_2b()}
                height="h-72"
              />
            </Section>
          {/if}

          <Section title={m.finance_gstr2b_open()} count={rows.length}>
            {#snippet actions()}
              <div class="flex flex-wrap items-center gap-2">
                <Select
                  aria-label={m.finance_gstr2b_filter_status()}
                  options={statusOptions}
                  value={statusFilter}
                  onValueChange={(v) => setQuery(page.url, { status: v === 'all' ? null : v })}
                  class="w-full sm:w-60"
                />
                <Select
                  aria-label={m.finance_gstr2b_tolerance()}
                  options={toleranceOptions}
                  value={String(tolerance)}
                  onValueChange={(v) => setQuery(page.url, { tolerance: v === '1' ? null : v })}
                  class="w-full sm:w-44"
                />
              </div>
            {/snippet}
            <div class="flex flex-col gap-4">
              <Input
                type="search"
                aria-label={m.finance_gstr2b_search()}
                placeholder={m.finance_gstr2b_search()}
                bind:value={search}
                class="w-full sm:w-80"
              />
              {#if rows.length === 0}
                <PageEmpty
                  kind="filtered"
                  level={3}
                  title={m.finance_gstr2b_no_rows()}
                  onClear={() => {
                    search = '';
                    setQuery(page.url, { status: null });
                  }}
                />
              {:else}
                <DataTable
                  model={docs}
                  label={m.finance_gstr2b_open()}
                  stickyFirstColumn
                  exportFilename={null}
                />
              {/if}
            </div>
            {#snippet footnote()}
              <p class="tabular-nums">
                {m.finance_gstr2b_statement_itc({
                  igst: amt(s.statementItc.igst),
                  cgst: amt(s.statementItc.cgst),
                  sgst: amt(s.statementItc.sgst),
                  cess: amt(s.statementItc.cess),
                })}
              </p>
              <p>{m.finance_gstr2b_footnote()}</p>
            {/snippet}
          </Section>
        </div>
      {/if}
    {/if}
  </div>
{/if}

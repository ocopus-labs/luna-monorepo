<script lang="ts">
  import {
    GSTR2B_STATUS_ORDER,
    dateKey,
    fetchGstr2bSummary,
    filterGstr2bRows,
    financialYearLabel,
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
    Alert,
    Button,
    EmptyState,
    ErrorState,
    FileButton,
    Icon,
    IconButton,
    Input,
    Select,
    Skeleton,
    StatStrip,
    StatusBadge,
    Table,
    toast,
    type BadgeTone,
    type Stat,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';
  import GstNav from '$lib/finance/gst/GstNav.svelte';
  import GstinMissing from '$lib/finance/gst/GstinMissing.svelte';
  import { isNoGstinError } from '$lib/finance/gst/gstin';
  import StateNotice from '$lib/section/StateNotice.svelte';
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
  const amt = (n: number) => signedMoney(n, 'INR');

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

  const stats = $derived.by((): Stat[] =>
    s
      ? GSTR2B_STATUS_ORDER.map((st) => {
          const t = s.totals.find((x) => x.status === st);
          return {
            id: st,
            label: statusLabel(st),
            value: formatCount(t?.count ?? 0),
          };
        })
      : [],
  );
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
  const gstHref = $derived(p ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);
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
      <span class="text-foreground">{amt(h.tax)}</span>
      <span class="text-xs text-muted-foreground"
        >{m.finance_gstr2b_taxable({ amount: amt(h.taxable) })}</span
      >
    </span>
  {:else}
    <span class="text-muted-foreground">—</span>
  {/if}
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.gstr2b}
  <StateNotice
    icon="forbidden"
    title={m.finance_gst_forbidden()}
    body={m.finance_gst_forbidden_body()}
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
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        {#if gstHref}
          <a
            href={gstHref}
            class="-my-2 inline-flex min-h-11 w-fit items-center gap-1 py-2 text-sm text-muted-foreground hover:text-foreground"
            ><Icon name="chevron-left" size={16} />{m.finance_einvoice_back_to_gst()}</a
          >
        {/if}
        <!-- i18n-ignore-start -->
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          GSTR-2B
        </h1>
        <!-- i18n-ignore-end -->
        <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">
          {m.finance_gstr2b_lead()}
        </p>
        {#if s}
          <p class="text-sm text-foreground tabular-nums">
            {m.finance_einvoice_gstin({ gstin: s.gstin })} · {m.finance_gstr1_outlets({
              count: s.outlets.length,
            })}
          </p>
          {#if s.imported}
            <p class="text-xs text-muted-foreground tabular-nums">
              {m.finance_gstr2b_imported_at({
                date: formatDate(s.imported.importedAt, { timeZone: p.timezone }),
                outlet: s.imported.outletName,
              })}{#if s.imported.generatedOn}
                · {m.finance_gstr2b_generated({ date: formatDayKey(s.imported.generatedOn) })}{/if}
            </p>
          {/if}
        {/if}
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex items-center gap-1" role="group" aria-label={m.finance_month()}>
          <IconButton
            icon="chevron-left"
            label={m.finance_prev_month()}
            variant="ghost"
            onclick={() => setQuery(page.url, { month: shiftMonth(month, -1) })}
          />
          <span class="flex min-w-36 flex-col items-center text-center" aria-live="polite">
            <span class="text-[0.9375rem] font-medium text-foreground tabular-nums"
              >{monthName(month)}</span
            >
            <span class="text-xs text-muted-foreground"
              >{financialYearLabel(`${month}-01`, p.fyStartMonth)}</span
            >
          </span>
          <IconButton
            icon="chevron-right"
            label={m.finance_next_month()}
            variant="ghost"
            disabled={month >= thisMonth}
            onclick={() => setQuery(page.url, { month: shiftMonth(month, 1) })}
          />
        </div>
        {#if s?.imported}
          {@render importButton('outline')}
          <Button onclick={download} disabled={downloading}>
            <Icon name="download" size={16} />{downloading
              ? m.finance_gstr2b_downloading()
              : m.finance_gstr2b_download()}
          </Button>
        {/if}
      </div>
    </header>
    <GstNav tenant={p.tenant} {access} current="gstr2b" {month} class="-mt-4" />

    {#if imported}
      <Alert tone={imported.skippedCount > 0 ? 'warning' : 'success'}>
        {imported.unchanged
          ? m.finance_gstr2b_import_unchanged()
          : m.finance_gstr2b_import_done({
              rows: formatCount(imported.rowCount),
              month: monthName(imported.period),
            })}
        {#if imported.skippedCount > 0}
          {m.finance_gstr2b_import_skipped({ count: formatCount(imported.skippedCount) })}
        {/if}
      </Alert>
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
      <div class="flex flex-col gap-8" aria-busy="true">
        <span class="sr-only">{m.finance_gstr2b_loading()}</span>
        <div class="flex flex-wrap gap-8 border-b py-5">
          {#each [0, 1, 2, 3, 4, 5] as i (i)}
            <div class="flex flex-col gap-2">
              <Skeleton class="h-7 w-12" /><Skeleton class="h-3 w-28" />
            </div>
          {/each}
        </div>
        <div class="divide-y border-y">
          {#each [0, 1, 2, 3, 4, 5, 6] as i (i)}
            <div class="flex items-center justify-between gap-4 py-3.5">
              <div class="flex flex-col gap-2">
                <Skeleton class="h-4 w-48" /><Skeleton class="h-3 w-32" />
              </div>
              <div class="flex gap-6">
                <Skeleton class="h-4 w-20 max-md:hidden" /><Skeleton class="h-4 w-24" />
              </div>
            </div>
          {/each}
        </div>
      </div>
    {:else if s && !s.imported}
      {#if s.outletsNotIncluded > 0}
        <Alert tone="warning">
          {m.finance_gstr1_outlets_missing({ count: s.outletsNotIncluded })}
        </Alert>
      {/if}
      <EmptyState
        icon="tax"
        align="start"
        title={m.finance_gstr2b_empty({ month: monthName(month, false) })}
        description={m.finance_gstr2b_empty_desc()}
      >
        {#snippet actions()}
          {@render importButton('primary')}
        {/snippet}
      </EmptyState>
    {:else if s}
      {#if s.outletsNotIncluded > 0}
        <Alert tone="warning">
          {m.finance_gstr1_outlets_missing({ count: s.outletsNotIncluded })}
        </Alert>
      {/if}
      {#if s.booksTruncated}
        <Alert tone="warning">{m.finance_gstr2b_truncated()}</Alert>
      {/if}

      <StatStrip {stats} class="border-b py-5" />

      <section class="flex flex-col gap-4" aria-labelledby="gstr2b-rows-h">
        <h2 id="gstr2b-rows-h" class="sr-only">{m.finance_gstr2b_open()}</h2>
        <div class="flex flex-wrap items-center gap-2">
          <Select
            aria-label={m.finance_gstr2b_filter_status()}
            options={statusOptions}
            value={statusFilter}
            onValueChange={(v) => setQuery(page.url, { status: v === 'all' ? null : v })}
            class="w-full sm:w-64"
          />
          <Select
            aria-label={m.finance_gstr2b_tolerance()}
            options={toleranceOptions}
            value={String(tolerance)}
            onValueChange={(v) => setQuery(page.url, { tolerance: v === '1' ? null : v })}
            class="w-full sm:w-48"
          />
          <Input
            type="search"
            aria-label={m.finance_gstr2b_search()}
            placeholder={m.finance_gstr2b_search()}
            bind:value={search}
            class="w-full sm:w-72"
          />
        </div>

        {#if rows.length === 0}
          <p class="border-y py-6 text-sm text-muted-foreground">{m.finance_gstr2b_no_rows()}</p>
        {:else}
          <Table.Root label={m.finance_gstr2b_open()}>
            <Table.Header>
              <tr class="border-b">
                <Table.Head>{m.finance_gstr2b_col_document()}</Table.Head>
                <Table.Head class="max-lg:hidden">{m.finance_gstr2b_col_supplier()}</Table.Head>
                <Table.Head numeric>{m.finance_gstr2b_col_gstr2b_tax()}</Table.Head>
                <Table.Head numeric class="max-md:hidden"
                  >{m.finance_gstr2b_col_luna_tax()}</Table.Head
                >
                <Table.Head>{m.finance_gstr2b_col_status()}</Table.Head>
              </tr>
            </Table.Header>
            <Table.Body>
              {#each rows as r, i (`${r.source}-${r.section ?? ''}-${r.supplierGstin ?? ''}-${r.docNumber}-${r.document?.id ?? ''}-${i}`)}
                {@const href = docHref(r)}
                <Table.Row>
                  <Table.Cell>
                    <span class="flex flex-col gap-0.5">
                      <span class="font-medium text-foreground tabular-nums">{r.docNumber}</span>
                      <span class="text-xs text-muted-foreground tabular-nums"
                        >{docTypeLabel(r.docType)} · {formatDayKey(r.docDate)}{#if r.section}
                          · {r.section.toUpperCase()}{/if}</span
                      >
                      {#if r.originalDocNumber}
                        <span class="text-xs text-muted-foreground"
                          >{m.finance_gstr2b_amends({ number: r.originalDocNumber })}</span
                        >
                      {/if}
                      <span class="text-xs text-muted-foreground lg:hidden"
                        >{r.supplierName ?? r.supplierGstin ?? ''}</span
                      >
                    </span>
                  </Table.Cell>
                  <Table.Cell class="max-lg:hidden">
                    <span class="flex flex-col gap-0.5">
                      <span class="text-foreground">{r.supplierName ?? '—'}</span>
                      {#if r.supplierGstin}
                        <span class="text-xs text-muted-foreground tabular-nums"
                          >{r.supplierGstin}</span
                        >
                      {/if}
                    </span>
                  </Table.Cell>
                  <Table.Cell numeric>{@render side(r.gstr2b)}</Table.Cell>
                  <Table.Cell numeric class="max-md:hidden">{@render side(r.books)}</Table.Cell>
                  <Table.Cell>
                    <span class="flex flex-col items-start gap-1">
                      <StatusBadge tone={statusTone(r.status)} label={statusLabel(r.status)} />
                      {#if r.differences.length}
                        <span class="text-xs text-muted-foreground"
                          >{m.finance_gstr2b_differs({ fields: diffLabel(r) })}{#if r.difference}
                            · {m.finance_gstr2b_col_difference()} {amt(r.difference.tax)}{/if}</span
                        >
                      {/if}
                      {#if r.status === 'itc_not_available' && reasonLabel(r.itcReason)}
                        <span class="text-xs text-muted-foreground">{reasonLabel(r.itcReason)}</span
                        >
                      {/if}
                      {#if r.matchedBy === 'amount'}
                        <span class="text-xs text-muted-foreground"
                          >{m.finance_gstr2b_matched_by_amount()}</span
                        >
                      {/if}
                      {#if r.otherPeriod}
                        <span class="text-xs text-muted-foreground"
                          >{m.finance_gstr2b_other_period({
                            month: monthName(r.otherPeriod),
                          })}</span
                        >
                      {/if}
                      {#if r.document}
                        {#if href}
                          <a
                            {href}
                            class="inline-flex min-h-11 items-center text-xs text-primary underline-offset-4 hover:underline"
                            aria-label={m.finance_gstr2b_open_doc({ ref: r.document.reference })}
                            >{docLabel(r.document)}</a
                          >
                        {:else}
                          <span class="text-xs text-muted-foreground"
                            >{docLabel(r.document)}
                            {m.finance_gstr2b_at_outlet({ outlet: r.document.outletName })}</span
                          >
                        {/if}
                        {#if r.document.claimPeriod && r.document.claimPeriod !== s.period}
                          <span class="text-xs text-muted-foreground"
                            >{m.finance_gstr2b_counted_in({
                              month: monthName(r.document.claimPeriod),
                            })}</span
                          >
                        {/if}
                      {/if}
                    </span>
                  </Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
        {/if}
      </section>

      <p class="text-sm text-muted-foreground tabular-nums">
        {m.finance_gstr2b_statement_itc({
          igst: amt(s.statementItc.igst),
          cgst: amt(s.statementItc.cgst),
          sgst: amt(s.statementItc.sgst),
          cess: amt(s.statementItc.cess),
        })}
      </p>
      <p class="max-w-2xl text-xs leading-5 text-muted-foreground">
        {m.finance_gstr2b_footnote()}
      </p>
    {/if}
  </div>
{/if}

<script lang="ts">
  import {
    accountingDownloadPath,
    createAccountingExport,
    dateKey,
    expensesExportPath,
    fetchAccountingExports,
    fetchGstSummary,
    filingPeriod,
    shortDay,
    formatTime,
    paymentsExportPath,
    taxKeys,
    taxReturnExportPath,
    toPresentedError,
    type AccountingExport,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    ACCOUNTING_PROVIDERS,
    ORDER_PAYMENT_METHODS,
    PAYMENT_STATUSES,
    type AccountingProviderId,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Cell,
    DataTable,
    ErrorState,
    FormSkeleton,
    Icon,
    Kpi,
    KpiGrid,
    PageEmpty,
    PageHeader,
    Section,
    Select,
    SettingRow,
    SettingsGroup,
    Sheet,
    StatusBadge,
    createDataTable,
    renderSnippet,
    type BadgeTone,
    type ColumnDef,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { methodLabel, paymentStatus } from '$lib/finance/format';
  import ExportPeriodRows from '$lib/finance/exports/ExportPeriodRows.svelte';
  import GstReturn from '$lib/finance/gst/GstReturn.svelte';
  import { rangeLabel } from '$lib/finance/gst/format';
  import type { PageProps } from './$types';

  /**
   * Exports (finance-brief §5.5, D3, D16): one page for every finance export,
   * so the accountant has one place. Each section is a label column and its
   * controls, divided by hairlines: the GST return (preview and CSV), the
   * payments and expenses CSVs, and accounting-software files with their
   * history. Files come from the server, named by it; nothing is built here.
   * UI-4c Settings-form archetype: one `SettingsGroup` per file, the period
   * and filters as `SettingRow`s, the download as the group's last row, and
   * the accounting history on the shared `DataTable`.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.exports);
  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const base = $derived(publicEnv().PUBLIC_API_BASE);

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const fy = $derived(p?.fyStartMonth ?? 1);
  const lastMonth = $derived(today ? filingPeriod('last_month', today, fy) : null);

  // One range per section, each starting on last month (the usual filing).
  type Range = { from: string; to: string };
  let gstPick = $state<Range | null>(null);
  let payPick = $state<Range | null>(null);
  let expPick = $state<Range | null>(null);
  let accPick = $state<Range | null>(null);
  const fallback = $derived<Range | null>(
    lastMonth ? { from: lastMonth.from, to: lastMonth.to } : null,
  );
  const gstRange = $derived(gstPick ?? fallback);
  const payRange = $derived(payPick ?? fallback);
  const expRange = $derived(expPick ?? fallback);
  const accRange = $derived(accPick ?? fallback);

  let payStatus = $state('');
  let payMethod = $state('');
  let expStatus = $state('approved,paid');
  let provider = $state<AccountingProviderId>('tally');

  const payStatusOptions = $derived([
    { value: '', label: m.finance_export_every_status() },
    ...PAYMENT_STATUSES.map((s) => ({ value: s, label: paymentStatus(s).label })),
  ]);
  const payMethodOptions = $derived([
    { value: '', label: m.finance_export_every_method() },
    ...ORDER_PAYMENT_METHODS.map((x) => ({ value: x, label: methodLabel(x) })),
  ]);
  const expStatusOptions = $derived([
    { value: 'approved,paid', label: m.finance_export_approved_paid() },
    { value: 'approved,paid,pending', label: m.finance_export_approved_paid_pending() },
    { value: 'pending', label: m.finance_export_pending_only() },
    { value: 'rejected', label: m.finance_export_rejected_only() },
  ]);
  const providerOptions = ACCOUNTING_PROVIDERS.map((x) => ({ value: x.id, label: x.label }));
  const providerLabel = (id: string) => ACCOUNTING_PROVIDERS.find((x) => x.id === id)?.label ?? id;

  const gstHref = $derived(
    p && gstRange
      ? `${base}${taxReturnExportPath(p.businessId, gstRange.from, gstRange.to)}`
      : null,
  );
  const payHref = $derived(
    p && payRange
      ? `${base}${paymentsExportPath(p.businessId, {
          from: payRange.from,
          to: payRange.to,
          status: payStatus || undefined,
          method: payMethod || undefined,
        })}`
      : null,
  );
  const expHref = $derived(
    p && expRange
      ? `${base}${expensesExportPath(p.businessId, { from: expRange.from, to: expRange.to, status: expStatus })}`
      : null,
  );

  // GST preview (format=json is the same return as gst-summary).
  let previewOpen = $state(false);
  const preview = createQuery(() => ({
    queryKey: taxKeys.gst(p?.businessId ?? '', gstRange?.from ?? '', gstRange?.to ?? ''),
    queryFn: () => fetchGstSummary(client, p!.businessId, gstRange!.from, gstRange!.to),
    enabled: previewOpen && !!p && !!gstRange && !!access?.taxReturn && access.gst,
  }));

  // Accounting history; re-read once a minute while one is generating.
  const history = createQuery(() => ({
    queryKey: taxKeys.accountingList(p?.businessId ?? '', 0),
    queryFn: () => fetchAccountingExports(client, p!.businessId, 0, 10),
    enabled: !!p && !!access?.accounting,
    refetchInterval: (q: { state: { data?: { exports: AccountingExport[] } } }) =>
      q.state.data?.exports.some((e) => e.status === 'generating') ? 60_000 : false,
  }));

  let generating = $state(false);
  let generateError = $state<string | null>(null);
  let generated = $state<AccountingExport | null>(null);

  async function generate(input?: { provider: AccountingProviderId; from: string; to: string }) {
    if (!p || generating) return;
    const body = input ?? (accRange ? { provider, ...accRange } : null);
    if (!body) return;
    generating = true;
    generateError = null;
    try {
      generated = await createAccountingExport(client, p.businessId, body);
      await queryClient.invalidateQueries({ queryKey: taxKeys.accounting(p.businessId) });
    } catch (e) {
      generateError = toPresentedError(e).message;
      await queryClient.invalidateQueries({ queryKey: taxKeys.accounting(p.businessId) });
    } finally {
      generating = false;
    }
  }

  // Message functions, called at render time so the words follow the language.
  const STATUS: Record<string, { label: () => string; tone: BadgeTone }> = {
    generating: { label: m.finance_export_status_generating, tone: 'info' },
    ready: { label: m.finance_export_status_ready, tone: 'success' },
    downloaded: { label: m.finance_export_status_downloaded, tone: 'neutral' },
    failed: { label: m.finance_export_status_failed, tone: 'destructive' },
  };
  const slow = (e: AccountingExport) =>
    e.status === 'generating' && Date.now() - Date.parse(e.createdAt) > 10 * 60_000;
  const created = (iso: string) =>
    p
      ? `${shortDay(dateKey(iso, { timeZone: p.timezone }))}, ${formatTime(iso, { timeZone: p.timezone })}`
      : '';
  const fileHref = (e: AccountingExport) =>
    p ? `${base}${accountingDownloadPath(p.businessId, e.id)}` : '';
  const records = (n: number | null) => m.finance_export_records({ count: n ?? 0 });
  const downloadable = (e: AccountingExport) => e.status === 'ready' || e.status === 'downloaded';
  const downloadCount = (e: AccountingExport) =>
    e.downloadCount === 0
      ? m.finance_export_not_downloaded()
      : e.downloadCount === 1
        ? m.finance_export_downloaded_once()
        : m.finance_export_downloaded_times({ count: e.downloadCount });

  const historyColumns: ColumnDef<AccountingExport>[] = [
    {
      id: 'file',
      header: m.finance_ui_export_col_file(),
      enableSorting: false,
      meta: { primary: true, label: m.finance_ui_export_col_file() },
      cell: ({ row }) => renderSnippet(historyFile, row.original),
    },
    {
      id: 'status',
      header: m.finance_export_status(),
      enableSorting: false,
      meta: { label: m.finance_export_status() },
      cell: ({ row }) => renderSnippet(historyStatus, row.original),
    },
    {
      id: 'action',
      header: () => '',
      enableSorting: false,
      meta: { label: m.finance_export_download(), align: 'end' },
      cell: ({ row }) => renderSnippet(historyAction, row.original),
    },
  ];
  const historyModel = createDataTable<AccountingExport>({
    get data() {
      return history.data?.exports ?? [];
    },
    columns: historyColumns,
    getRowId: (e) => e.id,
  });
</script>

<svelte:head
  ><title
    >{p
      ? m.finance_export_head_title({ business: p.businessName })
      : m.finance_export_title()}</title
  ></svelte:head
>

{#snippet historyFile(e: AccountingExport)}
  <Cell
    strong
    value={`${providerLabel(e.provider)} · ${rangeLabel(e.from, e.to)}`}
    sub={[
      e.createdByName
        ? m.finance_export_created_by({ when: created(e.createdAt), name: e.createdByName })
        : created(e.createdAt),
      e.recordCount !== null ? records(e.recordCount) : null,
      downloadable(e) ? downloadCount(e) : null,
      e.status === 'failed' && e.error ? m.finance_export_failed_reason({ error: e.error }) : null,
      slow(e) ? m.finance_export_slow() : null,
    ]
      .filter(Boolean)
      .join(' · ')}
  />
{/snippet}

{#snippet historyStatus(e: AccountingExport)}
  {@const st = STATUS[e.status] ?? STATUS.failed!}
  {#if e.status !== 'downloaded'}<StatusBadge
      tone={st.tone === 'outline' ? 'neutral' : st.tone}
      label={st.label()}
    />{/if}
{/snippet}

{#snippet historyAction(e: AccountingExport)}
  <span class="flex justify-end">
    {#if downloadable(e)}
      <Button
        href={fileHref(e)}
        download
        variant="outline"
        class="h-10"
        aria-label={m.finance_export_download_file({
          provider: providerLabel(e.provider),
          range: rangeLabel(e.from, e.to),
        })}><Icon name="download" size={16} />{m.finance_export_download()}</Button
      >
    {:else if e.status === 'failed' && access?.generate}
      <Button
        variant="outline"
        class="h-10"
        disabled={generating}
        onclick={() =>
          generate({ provider: e.provider as AccountingProviderId, from: e.from, to: e.to })}
        ><Icon name="refresh" size={16} />{m.finance_export_generate_again()}</Button
      >
    {/if}
  </span>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <div class="flex flex-col gap-8">
    <PageHeader title={m.finance_export_title()} />
    <PageEmpty
      kind="restricted"
      title={m.finance_export_forbidden_title()}
      description={m.finance_export_forbidden_body()}
    />
  </div>
{:else if !today || !fallback || !gstRange || !payRange || !expRange || !accRange}
  <div class="flex flex-col gap-10">
    <PageHeader title={m.finance_export_title()} description={m.finance_ui_export_lead()} />
    <FormSkeleton rows={6} />
  </div>
{:else}
  <div class="flex max-w-[68rem] flex-col gap-10 pb-24 sm:pb-8">
    <PageHeader title={m.finance_export_title()} description={m.finance_ui_export_lead()} />

    {#if access.taxReturn}
      <SettingsGroup
        id="exp-gst"
        title={m.finance_export_gst_title()}
        description={m.finance_ui_export_gst_body()}
      >
        {#if access.gst}
          <ExportPeriodRows
            id="gst"
            from={gstRange.from}
            to={gstRange.to}
            {today}
            fyStartMonth={fy}
            onchange={(from, to) => (gstPick = { from, to })}
          />
          <SettingRow
            label={m.finance_ui_export_file()}
            description={m.finance_ui_export_gst_file()}
          >
            {#snippet control()}
              <span class="flex flex-wrap gap-2">
                <Button variant="outline" onclick={() => (previewOpen = true)}
                  ><Icon name="eye" size={16} />{m.finance_export_preview()}</Button
                >
                {#if gstHref}
                  <Button href={gstHref} download
                    ><Icon name="download" size={16} />{m.finance_export_download_csv()}</Button
                  >
                {/if}
              </span>
            {/snippet}
          </SettingRow>
        {:else}
          <SettingRow
            label={m.finance_ui_export_gst_off()}
            description={`${m.finance_export_gst_only()} ${access.taxSettings ? m.finance_export_gst_turn_on() : m.finance_export_gst_ask_owner()}`}
          >
            {#snippet control()}
              {#if access.taxSettings}
                <Button href="{p.tenant}/settings/tax" variant="outline"
                  ><Icon name="settings" size={16} />{m.finance_export_tax_settings()}</Button
                >
              {:else}<span></span>{/if}
            {/snippet}
          </SettingRow>
        {/if}
      </SettingsGroup>
    {/if}

    {#if access.payments}
      <SettingsGroup
        id="exp-pay"
        title={m.finance_export_payments_title()}
        description={m.finance_export_payments_body()}
      >
        <ExportPeriodRows
          id="pay"
          from={payRange.from}
          to={payRange.to}
          {today}
          fyStartMonth={fy}
          onchange={(from, to) => (payPick = { from, to })}
        />
        <SettingRow label={m.finance_export_status()}>
          {#snippet control()}
            <Select bind:value={payStatus} options={payStatusOptions} class="w-56" />
          {/snippet}
        </SettingRow>
        <SettingRow label={m.finance_export_method()}>
          {#snippet control()}
            <Select bind:value={payMethod} options={payMethodOptions} class="w-56" />
          {/snippet}
        </SettingRow>
        <SettingRow label={m.finance_ui_export_file()}>
          {#snippet control()}
            {#if payHref}
              <Button href={payHref} download
                ><Icon name="download" size={16} />{m.finance_export_download_csv()}</Button
              >
            {:else}<span></span>{/if}
          {/snippet}
        </SettingRow>
      </SettingsGroup>
    {/if}

    {#if access.expenses}
      <SettingsGroup
        id="exp-exp"
        title={m.finance_export_expenses_title()}
        description={m.finance_export_expenses_body()}
      >
        <ExportPeriodRows
          id="exp"
          from={expRange.from}
          to={expRange.to}
          {today}
          fyStartMonth={fy}
          onchange={(from, to) => (expPick = { from, to })}
        />
        <SettingRow label={m.finance_export_includes()}>
          {#snippet control()}
            <Select bind:value={expStatus} options={expStatusOptions} class="w-56" />
          {/snippet}
        </SettingRow>
        <SettingRow label={m.finance_ui_export_file()}>
          {#snippet control()}
            {#if expHref}
              <Button href={expHref} download
                ><Icon name="download" size={16} />{m.finance_export_download_csv()}</Button
              >
            {:else}<span></span>{/if}
          {/snippet}
        </SettingRow>
      </SettingsGroup>
    {/if}

    {#if access.accounting}
      <SettingsGroup
        id="exp-acc"
        title={m.finance_export_accounting_title()}
        description={m.finance_ui_export_accounting_body()}
      >
        {#if access.generate}
          <SettingRow label={m.finance_export_software()}>
            {#snippet control()}
              <Select
                value={provider}
                options={providerOptions}
                onValueChange={(v) => (provider = v as AccountingProviderId)}
                class="w-56"
              />
            {/snippet}
          </SettingRow>
          <ExportPeriodRows
            id="acc"
            from={accRange.from}
            to={accRange.to}
            {today}
            fyStartMonth={fy}
            onchange={(from, to) => (accPick = { from, to })}
          />
          <SettingRow
            label={m.finance_ui_export_file()}
            description={m.finance_ui_export_acc_file()}
          >
            {#snippet control()}
              <Button loading={generating} onclick={() => generate()}>
                <Icon name="exports" size={16} />{generating
                  ? m.finance_export_generating()
                  : m.finance_export_generate()}
              </Button>
            {/snippet}
          </SettingRow>
          {#if generateError}
            <Alert tone="destructive">{generateError}</Alert>
          {:else if generated && downloadable(generated)}
            <Alert tone="success">
              {m.finance_export_ready_alert({
                provider: providerLabel(generated.provider),
                range: rangeLabel(generated.from, generated.to),
                records: records(generated.recordCount),
              })}
              <Button href={fileHref(generated)} download variant="link" class="h-10 px-1"
                >{m.finance_export_download()}</Button
              >
            </Alert>
          {:else if generated?.status === 'generating'}
            <Alert tone="info">
              {m.finance_export_generating_alert({
                provider: providerLabel(generated.provider),
                range: rangeLabel(generated.from, generated.to),
              })}
            </Alert>
          {/if}
        {/if}
      </SettingsGroup>

      <Section
        title={m.finance_export_recent_files()}
        error={history.isError && !history.data
          ? {
              message: m.finance_export_recent_failed(),
              onRetry: () => history.refetch(),
              retrying: history.isFetching,
            }
          : null}
      >
        <DataTable
          model={historyModel}
          label={m.finance_export_recent_label()}
          status={history.isPending ? 'loading' : 'data'}
          stickyFirstColumn
          skeletonRows={3}
          exportFilename={null}
        >
          {#snippet empty()}
            <p class="border-y py-6 text-sm text-muted-foreground">
              {m.finance_export_no_files()}
              {m.finance_export_no_files_body()}
            </p>
          {/snippet}
        </DataTable>
      </Section>
    {/if}
  </div>

  <Sheet.Root bind:open={previewOpen}>
    <Sheet.Content side="right" class="flex w-[min(44rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
      <Sheet.Header class="gap-1 border-b px-6 py-5">
        <Sheet.Title class="text-[1.25rem] leading-7 font-semibold tracking-tight"
          >{m.finance_export_gst_title()}</Sheet.Title
        >
        <Sheet.Description class="text-[0.8125rem] text-muted-foreground"
          >{rangeLabel(gstRange.from, gstRange.to)}</Sheet.Description
        >
      </Sheet.Header>
      <div class="flex-1 overflow-y-auto px-6 py-6">
        {#if preview.isError}
          <ErrorState
            level={3}
            title={m.finance_export_return_failed()}
            message={preview.error.message}
            onRetry={() => preview.refetch()}
            class="items-start text-left"
          />
        {:else}
          <KpiGrid
            plain
            class="mb-8"
            label={m.finance_export_return_label({ range: rangeLabel(gstRange.from, gstRange.to) })}
            loading={preview.isPending}
          >
            {#snippet lead()}
              <Kpi
                emphasis="lead"
                label={(preview.data?.netTaxLiability ?? 0) < 0
                  ? m.finance_export_carried_forward()
                  : m.finance_export_net_gst()}
                amount={preview.data ? Math.abs(preview.data.netTaxLiability) : null}
                currency={preview.data?.currency ?? p.currency}
                sub={preview.data
                  ? m.finance_export_return_hint({
                      invoices: preview.data.orderCount,
                      notes: preview.data.creditNotes.count,
                    })
                  : null}
                loading={preview.isPending}
              />
            {/snippet}
          </KpiGrid>
          {#if preview.data}<GstReturn summary={preview.data} level={3} idPrefix="preview" />{/if}
        {/if}
      </div>
      <Sheet.Footer class="border-t px-6 py-4">
        <Button variant="outline" onclick={() => (previewOpen = false)}>{m.common_close()}</Button>
        {#if gstHref}
          <Button href={gstHref} download
            ><Icon name="download" size={16} />{m.finance_export_download_csv()}</Button
          >
        {/if}
      </Sheet.Footer>
    </Sheet.Content>
  </Sheet.Root>
{/if}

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
    signedMoney,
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
    Badge,
    Button,
    EmptyState,
    ErrorState,
    Field,
    FigureStrip,
    Icon,
    Select,
    Sheet,
    Skeleton,
    type BadgeTone,
  } from '@ocopus/ui';
  import { publicEnv } from '$lib/env';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { methodLabel, paymentStatus } from '$lib/finance/format';
  import ExportRange from '$lib/finance/exports/ExportRange.svelte';
  import GstReturn from '$lib/finance/gst/GstReturn.svelte';
  import { rangeLabel } from '$lib/finance/gst/format';
  import type { PageProps } from './$types';

  /**
   * Exports (finance-brief §5.5, D3, D16): one page for every finance export,
   * so the accountant has one place. Each section is a label column and its
   * controls, divided by hairlines: the GST return (preview and CSV), the
   * payments and expenses CSVs, and accounting-software files with their
   * history. Files come from the server, named by it; nothing is built here.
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
</script>

<svelte:head
  ><title
    >{p
      ? m.finance_export_head_title({ business: p.businessName })
      : m.finance_export_title()}</title
  ></svelte:head
>

{#snippet sectionHead(id: string, title: string, body: string)}
  <div class="flex flex-col gap-1 md:w-72 md:shrink-0">
    <h2 {id} class="text-[0.9375rem] font-semibold text-foreground">{title}</h2>
    <p class="text-[0.8125rem] leading-5 text-muted-foreground">{body}</p>
  </div>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_export_forbidden_title()}
    body={m.finance_export_forbidden_body()}
  />
{:else if !today || !fallback || !gstRange || !payRange || !expRange || !accRange}
  <!-- ranges settle on the first tick -->
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-col gap-1">
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        {m.finance_export_title()}
      </h1>
      <p class="text-[0.875rem] leading-6 text-muted-foreground">
        {m.finance_export_intro()}
      </p>
    </header>

    <div class="flex flex-col divide-y border-y">
      <!-- GST return -->
      {#if access.taxReturn}
        <section class="flex flex-col gap-5 py-6 md:flex-row md:gap-10" aria-labelledby="exp-gst">
          {@render sectionHead(
            'exp-gst',
            m.finance_export_gst_title(),
            m.finance_export_gst_body(),
          )}
          <div class="flex min-w-0 flex-1 flex-col gap-4">
            {#if access.gst}
              <ExportRange
                id="gst"
                from={gstRange.from}
                to={gstRange.to}
                {today}
                fyStartMonth={fy}
                onchange={(from, to) => (gstPick = { from, to })}
              />
              <div class="flex flex-wrap gap-2">
                <Button variant="outline" onclick={() => (previewOpen = true)}
                  ><Icon name="eye" size={16} />{m.finance_export_preview()}</Button
                >
                {#if gstHref}
                  <Button href={gstHref} download variant="outline"
                    ><Icon name="download" size={16} />{m.finance_export_download_csv()}</Button
                  >
                {/if}
              </div>
            {:else}
              <p class="text-[0.875rem] text-muted-foreground">
                {m.finance_export_gst_only()}
                {#if access.taxSettings}{m.finance_export_gst_turn_on()}{:else}{m.finance_export_gst_ask_owner()}{/if}
              </p>
              {#if access.taxSettings}
                <Button href="{p.tenant}/settings/tax" variant="outline" class="self-start"
                  ><Icon name="settings" size={16} />{m.finance_export_tax_settings()}</Button
                >
              {/if}
            {/if}
          </div>
        </section>
      {/if}

      <!-- Payments -->
      {#if access.payments}
        <section class="flex flex-col gap-5 py-6 md:flex-row md:gap-10" aria-labelledby="exp-pay">
          {@render sectionHead(
            'exp-pay',
            m.finance_export_payments_title(),
            m.finance_export_payments_body(),
          )}
          <div class="flex min-w-0 flex-1 flex-col gap-4">
            <ExportRange
              id="pay"
              from={payRange.from}
              to={payRange.to}
              {today}
              fyStartMonth={fy}
              onchange={(from, to) => (payPick = { from, to })}
            />
            <div class="grid gap-3 sm:max-w-md sm:grid-cols-2">
              <Field.Root>
                <Field.Label>{m.finance_export_status()}</Field.Label>
                <Select bind:value={payStatus} options={payStatusOptions} />
              </Field.Root>
              <Field.Root>
                <Field.Label>{m.finance_export_method()}</Field.Label>
                <Select bind:value={payMethod} options={payMethodOptions} />
              </Field.Root>
            </div>
            {#if payHref}
              <Button href={payHref} download variant="outline" class="self-start"
                ><Icon name="download" size={16} />{m.finance_export_download_csv()}</Button
              >
            {/if}
          </div>
        </section>
      {/if}

      <!-- Expenses -->
      {#if access.expenses}
        <section class="flex flex-col gap-5 py-6 md:flex-row md:gap-10" aria-labelledby="exp-exp">
          {@render sectionHead(
            'exp-exp',
            m.finance_export_expenses_title(),
            m.finance_export_expenses_body(),
          )}
          <div class="flex min-w-0 flex-1 flex-col gap-4">
            <ExportRange
              id="exp"
              from={expRange.from}
              to={expRange.to}
              {today}
              fyStartMonth={fy}
              onchange={(from, to) => (expPick = { from, to })}
            />
            <Field.Root class="sm:max-w-64">
              <Field.Label>{m.finance_export_includes()}</Field.Label>
              <Select bind:value={expStatus} options={expStatusOptions} />
            </Field.Root>
            {#if expHref}
              <Button href={expHref} download variant="outline" class="self-start"
                ><Icon name="download" size={16} />{m.finance_export_download_csv()}</Button
              >
            {/if}
          </div>
        </section>
      {/if}

      <!-- Accounting software -->
      {#if access.accounting}
        <section class="flex flex-col gap-5 py-6 md:flex-row md:gap-10" aria-labelledby="exp-acc">
          {@render sectionHead(
            'exp-acc',
            m.finance_export_accounting_title(),
            m.finance_export_accounting_body(),
          )}
          <div class="flex min-w-0 flex-1 flex-col gap-4">
            {#if access.generate}
              <Field.Root class="sm:max-w-64">
                <Field.Label>{m.finance_export_software()}</Field.Label>
                <Select
                  value={provider}
                  options={providerOptions}
                  onValueChange={(v) => (provider = v as AccountingProviderId)}
                />
              </Field.Root>
              <ExportRange
                id="acc"
                from={accRange.from}
                to={accRange.to}
                {today}
                fyStartMonth={fy}
                onchange={(from, to) => (accPick = { from, to })}
              />
              <Button class="self-start" loading={generating} onclick={() => generate()}>
                <Icon name="exports" size={16} />{generating
                  ? m.finance_export_generating()
                  : m.finance_export_generate()}
              </Button>
              {#if generateError}
                <Alert tone="destructive">{generateError}</Alert>
              {:else if generated && downloadable(generated)}
                <Alert tone="success">
                  {m.finance_export_ready_alert({
                    provider: providerLabel(generated.provider),
                    range: rangeLabel(generated.from, generated.to),
                    records: records(generated.recordCount),
                  })}
                  <Button href={fileHref(generated)} download variant="link" size="sm" class="px-1"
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

            <div class="flex flex-col gap-2 pt-2">
              <h3 class="text-[0.8125rem] font-medium text-muted-foreground">
                {m.finance_export_recent_files()}
              </h3>
              {#if history.isPending}
                <div class="divide-y border-y" aria-busy="true">
                  <span class="sr-only">{m.finance_export_loading_recent()}</span>
                  {#each [0, 1, 2] as i (i)}
                    <div class="flex items-center justify-between gap-4 py-3.5">
                      <div class="flex flex-col gap-1.5">
                        <Skeleton class="h-4 w-44" /><Skeleton class="h-3 w-28" />
                      </div>
                      <Skeleton class="h-6 w-20 rounded-full" />
                    </div>
                  {/each}
                </div>
              {:else if history.isError && !history.data}
                <ErrorState
                  level={4}
                  title={m.finance_export_recent_failed()}
                  message={history.error.message}
                  onRetry={() => history.refetch()}
                  class="items-start text-left"
                />
              {:else if (history.data?.exports.length ?? 0) === 0}
                <EmptyState
                  icon="exports"
                  align="start"
                  level={4}
                  title={m.finance_export_no_files()}
                  description={m.finance_export_no_files_body()}
                />
              {:else if history.data}
                <ul
                  class="divide-y border-y text-[0.875rem]"
                  aria-label={m.finance_export_recent_label()}
                >
                  {#each history.data.exports as e (e.id)}
                    {@const st = STATUS[e.status] ?? STATUS.failed!}
                    <li class="flex items-center justify-between gap-4 py-3">
                      <div class="flex min-w-0 flex-col gap-0.5">
                        <span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-foreground">
                          {providerLabel(e.provider)}
                          <span class="text-muted-foreground">· {rangeLabel(e.from, e.to)}</span>
                          <Badge tone={st.tone}>{st.label()}</Badge>
                        </span>
                        <span class="text-xs text-muted-foreground tabular-nums">
                          {e.createdByName
                            ? m.finance_export_created_by({
                                when: created(e.createdAt),
                                name: e.createdByName,
                              })
                            : created(e.createdAt)}
                          {#if e.recordCount !== null}· {records(e.recordCount)}{/if}
                          {#if downloadable(e)}· {downloadCount(e)}{/if}
                        </span>
                        {#if e.status === 'failed' && e.error}
                          <span class="text-xs text-destructive"
                            >{m.finance_export_failed_reason({ error: e.error })}</span
                          >
                        {:else if slow(e)}
                          <span class="text-xs text-warning-soft-foreground"
                            >{m.finance_export_slow()}</span
                          >
                        {/if}
                      </div>
                      {#if downloadable(e)}
                        <Button
                          href={fileHref(e)}
                          download
                          variant="outline"
                          size="icon"
                          aria-label={m.finance_export_download_file({
                            provider: providerLabel(e.provider),
                            range: rangeLabel(e.from, e.to),
                          })}
                          class="shrink-0 sm:hidden"><Icon name="download" size={16} /></Button
                        >
                        <Button
                          href={fileHref(e)}
                          download
                          variant="outline"
                          size="sm"
                          class="min-h-11 shrink-0 max-sm:hidden"
                          ><Icon name="download" size={16} />{m.finance_export_download()}</Button
                        >
                      {:else if e.status === 'failed' && access.generate}
                        <Button
                          variant="outline"
                          size="sm"
                          class="min-h-11 shrink-0"
                          disabled={generating}
                          onclick={() =>
                            generate({
                              provider: e.provider as AccountingProviderId,
                              from: e.from,
                              to: e.to,
                            })}
                          ><Icon
                            name="refresh"
                            size={16}
                          />{m.finance_export_generate_again()}</Button
                        >
                      {/if}
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          </div>
        </section>
      {/if}
    </div>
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
        {#if preview.isPending}
          <div class="flex flex-col gap-10" aria-busy="true">
            <span class="sr-only">{m.finance_export_loading_return()}</span>
            <div class="flex flex-col gap-2">
              <Skeleton class="h-4 w-32" /><Skeleton class="h-10 w-48" />
            </div>
            {#each [3, 2, 3] as rows, i (i)}
              <div class="flex flex-col gap-3">
                <Skeleton class="h-5 w-28" />
                <div class="divide-y border-y">
                  {#each Array.from({ length: rows }, (_, j) => j) as j (j)}
                    <div class="flex justify-between py-3.5">
                      <Skeleton class="h-4 w-32" /><Skeleton class="h-4 w-24" />
                    </div>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
        {:else if preview.isError}
          <ErrorState
            level={3}
            title={m.finance_export_return_failed()}
            message={preview.error.message}
            onRetry={() => preview.refetch()}
            class="items-start text-left"
          />
        {:else if preview.data}
          <FigureStrip
            class="mb-8"
            label={m.finance_export_return_label({ range: rangeLabel(gstRange.from, gstRange.to) })}
            lead={{
              id: 'net',
              label:
                preview.data.netTaxLiability < 0
                  ? m.finance_export_carried_forward()
                  : m.finance_export_net_gst(),
              value: signedMoney(Math.abs(preview.data.netTaxLiability), preview.data.currency),
              hint: m.finance_export_return_hint({
                invoices: preview.data.orderCount,
                notes: preview.data.creditNotes.count,
              }),
            }}
          />
          <GstReturn summary={preview.data} level={3} idPrefix="preview" />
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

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

  const payStatusOptions = [
    { value: '', label: 'Every status' },
    ...PAYMENT_STATUSES.map((s) => ({ value: s, label: paymentStatus(s).label })),
  ];
  const payMethodOptions = [
    { value: '', label: 'Every method' },
    ...ORDER_PAYMENT_METHODS.map((m) => ({ value: m, label: methodLabel(m) })),
  ];
  const expStatusOptions = [
    { value: 'approved,paid', label: 'Approved and paid' },
    { value: 'approved,paid,pending', label: 'Approved, paid and pending' },
    { value: 'pending', label: 'Pending only' },
    { value: 'rejected', label: 'Rejected only' },
  ];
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

  const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
    generating: { label: 'Generating', tone: 'info' },
    ready: { label: 'Ready', tone: 'success' },
    downloaded: { label: 'Downloaded', tone: 'neutral' },
    failed: { label: 'Failed', tone: 'destructive' },
  };
  const slow = (e: AccountingExport) =>
    e.status === 'generating' && Date.now() - Date.parse(e.createdAt) > 10 * 60_000;
  const created = (iso: string) =>
    p
      ? `${shortDay(dateKey(iso, { timeZone: p.timezone }))}, ${formatTime(iso, { timeZone: p.timezone })}`
      : '';
  const fileHref = (e: AccountingExport) =>
    p ? `${base}${accountingDownloadPath(p.businessId, e.id)}` : '';
  const records = (n: number | null) => (n === 1 ? '1 record' : `${n ?? 0} records`);
  const downloadable = (e: AccountingExport) => e.status === 'ready' || e.status === 'downloaded';
  const downloadCount = (e: AccountingExport) =>
    e.downloadCount === 0
      ? 'Not downloaded yet'
      : e.downloadCount === 1
        ? 'Downloaded once'
        : `Downloaded ${e.downloadCount} times`;
</script>

<svelte:head><title>Exports{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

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
    title="Your role can’t export the books"
    body="Exports are for managers, owners and accountants. Ask an owner if you need a file."
  />
{:else if !today || !fallback || !gstRange || !payRange || !expRange || !accRange}
  <!-- ranges settle on the first tick -->
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-col gap-1">
      <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
        Exports
      </h1>
      <p class="text-[0.875rem] leading-6 text-muted-foreground">
        Files for your accountant and your accounting software, for any range of days.
      </p>
    </header>

    <div class="flex flex-col divide-y border-y">
      <!-- GST return -->
      {#if access.taxReturn}
        <section class="flex flex-col gap-5 py-6 md:flex-row md:gap-10" aria-labelledby="exp-gst">
          {@render sectionHead(
            'exp-gst',
            'GST return',
            'Invoices, credit notes, rate slabs, B2B and HSN for the period, in GSTR-1 order. The same figures as the GST page.',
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
                  ><Icon name="eye" size={16} />Preview</Button
                >
                {#if gstHref}
                  <Button href={gstHref} download variant="outline"
                    ><Icon name="download" size={16} />Download CSV</Button
                  >
                {/if}
              </div>
            {:else}
              <p class="text-[0.875rem] text-muted-foreground">
                The GST return is for GST-registered businesses.
                {#if access.taxSettings}Turn on GST in Settings → Tax first.{:else}An owner or
                  manager sets it up in Settings → Tax.{/if}
              </p>
              {#if access.taxSettings}
                <Button href="{p.tenant}/settings/tax" variant="outline" class="self-start"
                  ><Icon name="settings" size={16} />Tax settings</Button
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
            'Payments',
            'Every payment with its refunds and net, by method. Up to 50,000 rows; narrow the range for more.',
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
                <Field.Label>Status</Field.Label>
                <Select bind:value={payStatus} options={payStatusOptions} />
              </Field.Root>
              <Field.Root>
                <Field.Label>Method</Field.Label>
                <Select bind:value={payMethod} options={payMethodOptions} />
              </Field.Root>
            </div>
            {#if payHref}
              <Button href={payHref} download variant="outline" class="self-start"
                ><Icon name="download" size={16} />Download CSV</Button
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
            'Expenses',
            'Spend by date, category and vendor. Approved and paid by default: what is in the books.',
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
              <Field.Label>Includes</Field.Label>
              <Select bind:value={expStatus} options={expStatusOptions} />
            </Field.Root>
            {#if expHref}
              <Button href={expHref} download variant="outline" class="self-start"
                ><Icon name="download" size={16} />Download CSV</Button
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
            'Accounting software',
            'Sales, payments, approved expenses and refunds as a file your software imports. Tally first; files stay downloadable.',
          )}
          <div class="flex min-w-0 flex-1 flex-col gap-4">
            {#if access.generate}
              <Field.Root class="sm:max-w-64">
                <Field.Label>Software</Field.Label>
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
                <Icon name="exports" size={16} />{generating ? 'Generating…' : 'Generate'}
              </Button>
              {#if generateError}
                <Alert tone="destructive">{generateError}</Alert>
              {:else if generated && downloadable(generated)}
                <Alert tone="success">
                  {providerLabel(generated.provider)} file for {rangeLabel(
                    generated.from,
                    generated.to,
                  )}
                  is ready: {records(generated.recordCount)}.
                  <Button href={fileHref(generated)} download variant="link" size="sm" class="px-1"
                    >Download</Button
                  >
                </Alert>
              {:else if generated?.status === 'generating'}
                <Alert tone="info">
                  Generating the {providerLabel(generated.provider)} file for {rangeLabel(
                    generated.from,
                    generated.to,
                  )}. It appears in Recent files when it’s ready.
                </Alert>
              {/if}
            {/if}

            <div class="flex flex-col gap-2 pt-2">
              <h3 class="text-[0.8125rem] font-medium text-muted-foreground">Recent files</h3>
              {#if history.isPending}
                <div class="divide-y border-y" aria-busy="true">
                  <span class="sr-only">Loading recent files…</span>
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
                  title="Couldn’t load recent files"
                  message={history.error.message}
                  onRetry={() => history.refetch()}
                  class="items-start text-left"
                />
              {:else if (history.data?.exports.length ?? 0) === 0}
                <EmptyState
                  icon="exports"
                  align="start"
                  level={4}
                  title="No files yet"
                  description="Generated files show here and stay downloadable."
                />
              {:else if history.data}
                <ul class="divide-y border-y text-[0.875rem]" aria-label="Recent accounting files">
                  {#each history.data.exports as e (e.id)}
                    {@const st = STATUS[e.status] ?? STATUS.failed!}
                    <li class="flex items-center justify-between gap-4 py-3">
                      <div class="flex min-w-0 flex-col gap-0.5">
                        <span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-foreground">
                          {providerLabel(e.provider)}
                          <span class="text-muted-foreground">· {rangeLabel(e.from, e.to)}</span>
                          <Badge tone={st.tone}>{st.label}</Badge>
                        </span>
                        <span class="text-xs text-muted-foreground tabular-nums">
                          {created(e.createdAt)}{e.createdByName ? ` by ${e.createdByName}` : ''}
                          {#if e.recordCount !== null}· {records(e.recordCount)}{/if}
                          {#if downloadable(e)}· {downloadCount(e)}{/if}
                        </span>
                        {#if e.status === 'failed' && e.error}
                          <span class="text-xs text-destructive">Failed: {e.error}</span>
                        {:else if slow(e)}
                          <span class="text-xs text-warning-soft-foreground"
                            >Taking longer than usual</span
                          >
                        {/if}
                      </div>
                      {#if downloadable(e)}
                        <Button
                          href={fileHref(e)}
                          download
                          variant="outline"
                          size="icon"
                          aria-label="Download {providerLabel(e.provider)} file for {rangeLabel(
                            e.from,
                            e.to,
                          )}"
                          class="shrink-0 sm:hidden"><Icon name="download" size={16} /></Button
                        >
                        <Button
                          href={fileHref(e)}
                          download
                          variant="outline"
                          size="sm"
                          class="min-h-11 shrink-0 max-sm:hidden"
                          ><Icon name="download" size={16} />Download</Button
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
                            })}><Icon name="refresh" size={16} />Generate again</Button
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
          >GST return</Sheet.Title
        >
        <Sheet.Description class="text-[0.8125rem] text-muted-foreground"
          >{rangeLabel(gstRange.from, gstRange.to)}</Sheet.Description
        >
      </Sheet.Header>
      <div class="flex-1 overflow-y-auto px-6 py-6">
        {#if preview.isPending}
          <div class="flex flex-col gap-10" aria-busy="true">
            <span class="sr-only">Loading the return…</span>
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
            title="Couldn’t load the return"
            message={preview.error.message}
            onRetry={() => preview.refetch()}
            class="items-start text-left"
          />
        {:else if preview.data}
          <FigureStrip
            class="mb-8"
            label="GST return, {rangeLabel(gstRange.from, gstRange.to)}"
            lead={{
              id: 'net',
              label:
                preview.data.netTaxLiability < 0 ? 'Adjustment carried forward' : 'Net GST payable',
              value: signedMoney(Math.abs(preview.data.netTaxLiability), preview.data.currency),
              hint: `${preview.data.orderCount} invoices · ${preview.data.creditNotes.count} credit notes`,
            }}
          />
          <GstReturn summary={preview.data} level={3} idPrefix="preview" />
        {/if}
      </div>
      <Sheet.Footer class="border-t px-6 py-4">
        <Button variant="outline" onclick={() => (previewOpen = false)}>Close</Button>
        {#if gstHref}
          <Button href={gstHref} download><Icon name="download" size={16} />Download CSV</Button>
        {/if}
      </Sheet.Footer>
    </Sheet.Content>
  </Sheet.Root>
{/if}

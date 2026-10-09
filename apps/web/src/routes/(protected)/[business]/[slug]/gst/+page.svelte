<script lang="ts">
  import {
    dateKey,
    fetchGstSummary,
    financialYearLabel,
    formatTime,
    monthEnd,
    monthName,
    shiftMonth,
    signedMoney,
    taxKeys,
    taxReturnExportPath,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Button,
    EmptyState,
    ErrorState,
    FigureStrip,
    Icon,
    IconButton,
    Skeleton,
    type Figure,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import StateNotice from '$lib/section/StateNotice.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { financePage } from '$lib/finance/access';
  import { setQuery } from '$lib/finance/expenses/url';
  import GstReturn from '$lib/finance/gst/GstReturn.svelte';
  import type { PageProps } from './$types';

  /**
   * GST for a month (finance-brief §5.4, FIN-FR-47..50): net GST payable (or
   * the adjustment carried forward), then the return in filing order. Loads
   * only `GET …/tax/gst-summary`, so accountants never need tax settings.
   * `?month=YYYY-MM`; the current month runs to today, in the business zone.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.gst);
  const client = browserStaffClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const thisMonth = $derived(today.slice(0, 7));
  const month = $derived.by(() => {
    const m = page.url.searchParams.get('month');
    return m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) && m <= thisMonth ? m : thisMonth;
  });
  const from = $derived(month ? `${month}-01` : '');
  const to = $derived(month ? (month === thisMonth ? today : monthEnd(from)) : '');
  const ready = $derived(!!p && !!access?.read && access.registered && !!month);

  const summary = createQuery(() => ({
    queryKey: taxKeys.gst(p?.businessId ?? '', from, to),
    queryFn: () => fetchGstSummary(client, p!.businessId, from, to),
    enabled: ready,
  }));

  const s = $derived(summary.data ?? null);
  const cur = $derived(s?.currency ?? p?.currency ?? 'INR');
  const amt = (n: number) => signedMoney(n, cur);
  const carried = $derived(!!s && s.netTaxLiability < 0);
  const lead = $derived<Figure>({
    id: 'net',
    label: carried ? 'Adjustment carried forward' : 'Net GST payable',
    title: 'Tax on invoices minus tax on credit notes for the month.',
    value: s ? signedMoney(Math.abs(s.netTaxLiability), cur) : null,
    hint: s
      ? carried
        ? 'More tax was credited back than invoiced this month; it reduces next month’s liability.'
        : `CGST ${amt(s.net.cgst)} · SGST ${amt(s.net.sgst)}${s.net.igst ? ` · IGST ${amt(s.net.igst)}` : ''}`
      : null,
  });
  const figures = $derived<Figure[]>([
    {
      id: 'taxable',
      label: 'Taxable value',
      title: 'After discount, service charge included, less credit notes.',
      value: s ? amt(s.net.taxableValue) : null,
      hint: s ? 'Net of credit notes' : null,
    },
    {
      id: 'invoiced',
      label: 'Tax on invoices',
      value: s ? amt(s.totalTaxCollected) : null,
      hint: s ? (s.orderCount === 1 ? '1 invoice' : `${s.orderCount} invoices`) : null,
    },
    {
      id: 'credited',
      label: 'Credit notes',
      value: s ? signedMoney(-s.creditNotes.totalTax, cur) : null,
      hint: s
        ? s.creditNotes.count === 0
          ? 'No refunds'
          : `${s.creditNotes.count} ${s.creditNotes.count === 1 ? 'refund' : 'refunds'}`
        : null,
      tone: 'muted',
    },
  ]);
  const asOf = $derived(s && p ? `as of ${formatTime(s.asOf, { timeZone: p.timezone })}` : null);
  const empty = $derived(!!s && s.orderCount === 0 && s.creditNotes.count === 0);
  const exportHref = $derived(
    p && from
      ? `${publicEnv().PUBLIC_API_BASE}${taxReturnExportPath(p.businessId, from, to)}`
      : null,
  );
  const settingsHref = $derived(p ? `${p.tenant}/settings/tax` : null);
</script>

<svelte:head><title>GST{p ? ` · ${p.businessName}` : ''}</title></svelte:head>

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title="Your role can’t see GST"
    body="The GST return is for managers, owners and accountants. Ask an owner if you need it."
  />
{:else if !access.registered}
  <StateNotice
    icon="tax"
    title="GST is for GST-registered businesses"
    body={access.settings
      ? 'Turn on tax with the India GST regime and your GSTIN in Settings → Tax. Then every paid order is an invoice here.'
      : 'Tax isn’t set up as GST for this business. An owner or manager sets it up in Settings → Tax.'}
    href={access.settings ? settingsHref : null}
    action="Set up GST"
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          GST
        </h1>
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          Outward supplies, credit notes and what you owe for the month.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex items-center gap-1" role="group" aria-label="Month">
          <IconButton
            icon="chevron-left"
            label="Previous month"
            variant="ghost"
            onclick={() => setQuery(page.url, { month: shiftMonth(month, -1) })}
          />
          <span class="flex min-w-36 flex-col items-center text-center" aria-live="polite">
            <span class="text-[0.9375rem] font-medium text-foreground tabular-nums"
              >{monthName(month)}</span
            >
            <span class="text-xs text-muted-foreground"
              >{financialYearLabel(from, p.fyStartMonth)}</span
            >
          </span>
          <IconButton
            icon="chevron-right"
            label="Next month"
            variant="ghost"
            disabled={month >= thisMonth}
            onclick={() => {
              const n = shiftMonth(month, 1);
              setQuery(page.url, { month: n === thisMonth ? null : n });
            }}
          />
        </div>
        {#if access.settings && settingsHref}
          <Button href={settingsHref} variant="ghost" class="max-sm:hidden"
            ><Icon name="settings" size={16} />Tax settings</Button
          >
          <Button
            href={settingsHref}
            variant="ghost"
            size="icon"
            aria-label="Tax settings"
            class="sm:hidden"><Icon name="settings" size={16} /></Button
          >
        {/if}
        {#if access.exportCsv && exportHref}
          <Button href={exportHref} download variant="outline" class="max-sm:hidden"
            ><Icon name="download" size={16} />Export CSV</Button
          >
          <Button
            href={exportHref}
            download
            variant="outline"
            size="icon"
            aria-label="Export the GST return as CSV"
            class="sm:hidden"
          >
            <Icon name="download" size={16} />
          </Button>
        {/if}
      </div>
    </header>

    {#if summary.isError && !summary.data}
      <ErrorState
        title="Couldn’t load the GST return"
        message={summary.error.message}
        onRetry={() => summary.refetch()}
        class="items-start text-left"
      />
    {:else}
      <FigureStrip
        label="GST, {monthName(month)}"
        caption={[
          month === thisMonth ? `1 – ${Number(today.slice(8))} ${monthName(month, false)}` : null,
          asOf,
        ]
          .filter(Boolean)
          .join(' · ')}
        loading={summary.isPending}
        {lead}
        {figures}
      />

      {#if summary.isPending}
        <div class="flex flex-col gap-10" aria-busy="true">
          <span class="sr-only">Loading the GST return…</span>
          {#each [5, 3, 3] as rows, i (i)}
            <div class="flex flex-col gap-3">
              <Skeleton class="h-5 w-32" />
              <div class="divide-y border-y">
                {#each Array.from({ length: rows }, (_, j) => j) as j (j)}
                  <div class="flex items-center justify-between gap-4 py-3.5">
                    <Skeleton class="h-4 w-40" />
                    <div class="flex gap-6">
                      <Skeleton class="h-4 w-20 max-md:hidden" /><Skeleton class="h-4 w-24" />
                    </div>
                  </div>
                {/each}
              </div>
            </div>
          {/each}
        </div>
      {:else if empty && s}
        <EmptyState
          icon="tax"
          align="start"
          title="No invoices in {monthName(month, false)}"
          description="Orders paid in full this month are invoices here; refunds made this month are credit notes."
        />
      {:else if s}
        <GstReturn summary={s} />
      {/if}
    {/if}
  </div>
{/if}

<script lang="ts">
  import {
    dateKey,
    fetchEinvoiceDeadlines,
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
  import EinvoiceDeadlines from '$lib/finance/gst/EinvoiceDeadlines.svelte';
  import type { PageProps } from './$types';
  import { m } from '@ocopus/i18n/messages';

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
    const q = page.url.searchParams.get('month');
    return q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) && q <= thisMonth ? q : thisMonth;
  });
  const from = $derived(month ? `${month}-01` : '');
  const to = $derived(month ? (month === thisMonth ? today : monthEnd(from)) : '');
  const ready = $derived(!!p && !!access?.read && access.registered && !!month);

  const summary = createQuery(() => ({
    queryKey: taxKeys.gst(p?.businessId ?? '', from, to),
    queryFn: () => fetchGstSummary(client, p!.businessId, from, to),
    enabled: ready,
  }));

  // TAX-3: B2B invoices waiting for an IRN (not month-bound).
  const deadlines = createQuery(() => ({
    queryKey: taxKeys.einvoiceDeadlines(p?.businessId ?? ''),
    queryFn: () => fetchEinvoiceDeadlines(client, p!.businessId),
    enabled: !!p && !!access?.read && access.registered,
  }));
  const d = $derived(deadlines.data ?? null);
  const showDeadlines = $derived(!!d && d.applies && d.warn + d.expired > 0);

  const s = $derived(summary.data ?? null);
  const cur = $derived(s?.currency ?? p?.currency ?? 'INR');
  const amt = (n: number) => signedMoney(n, cur);
  const carried = $derived(!!s && s.netTaxLiability < 0);
  const lead = $derived<Figure>({
    id: 'net',
    label: carried ? m.finance_gst_carried() : m.finance_gst_net_payable(),
    title: m.finance_gst_net_title(),
    value: s ? signedMoney(Math.abs(s.netTaxLiability), cur) : null,
    hint: s
      ? carried
        ? m.finance_gst_carried_hint()
        : `CGST ${amt(s.net.cgst)} · SGST ${amt(s.net.sgst)}${s.net.igst ? ` · IGST ${amt(s.net.igst)}` : ''}`
      : null,
  });
  const figures = $derived<Figure[]>([
    {
      id: 'taxable',
      label: m.finance_gst_taxable_value(),
      title: m.finance_gst_taxable_title(),
      value: s ? amt(s.net.taxableValue) : null,
      hint: s ? m.finance_gst_net_of_cn() : null,
    },
    {
      id: 'invoiced',
      label: m.finance_gst_tax_on_invoices(),
      value: s ? amt(s.totalTaxCollected) : null,
      hint: s ? m.finance_gst_invoice_count({ count: s.orderCount }) : null,
    },
    {
      id: 'credited',
      label: m.finance_gst_credit_notes(),
      value: s ? signedMoney(-s.creditNotes.totalTax, cur) : null,
      hint: s
        ? s.creditNotes.count === 0
          ? m.finance_gst_no_refunds()
          : m.finance_gst_refund_count({ count: s.creditNotes.count })
        : null,
      tone: 'muted',
    },
  ]);
  const asOf = $derived(
    s && p ? m.finance_as_of({ time: formatTime(s.asOf, { timeZone: p.timezone }) }) : null,
  );
  const empty = $derived(!!s && s.orderCount === 0 && s.creditNotes.count === 0);
  const exportHref = $derived(
    p && from
      ? `${publicEnv().PUBLIC_API_BASE}${taxReturnExportPath(p.businessId, from, to)}`
      : null,
  );
  const settingsHref = $derived(p ? `${p.tenant}/settings/tax` : null);
  // RX-24: the bulk e-invoice screen (MANAGER+ and ACCOUNTANT, `einvoice` on).
  const einvoiceHref = $derived(p && access?.einvoice.read ? `${p.tenant}/gst/einvoice` : null);
  // RX-25: the e-way bill screen (MANAGER+ and ACCOUNTANT, `einvoice` on).
  const ewayBillHref = $derived(p && access?.ewayBill.read ? `${p.tenant}/gst/eway-bill` : null);
  // RX-26: GSTR-1 per GSTIN (the GST report roles; never plan-gated).
  const gstr1Href = $derived(p && access?.gstr1 ? `${p.tenant}/gst/gstr1` : null);
  // RX-27: GSTR-3B + ITC register per GSTIN (same roles; never plan-gated).
  const gstr3bHref = $derived(p && access?.gstr3b ? `${p.tenant}/gst/gstr3b` : null);
  // RX-50: GSTR-2B import + ITC reconciliation (same roles; never plan-gated).
  const gstr2bHref = $derived(p && access?.gstr2b ? `${p.tenant}/gst/gstr2b` : null);
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>GST{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.read}
  <StateNotice
    icon="forbidden"
    title={m.finance_gst_forbidden()}
    body={m.finance_gst_forbidden_body()}
  />
{:else if !access.registered}
  <StateNotice
    icon="tax"
    title={m.finance_gst_unregistered()}
    body={access.settings
      ? m.finance_gst_unregistered_body_settings()
      : m.finance_gst_unregistered_body()}
    href={access.settings ? settingsHref : null}
    action={m.finance_gst_set_up()}
  />
{:else}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <header class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div class="flex min-w-0 flex-col gap-1">
        <!-- i18n-ignore-start -->
        <h1 class="text-[1.75rem] leading-9 font-semibold tracking-[-0.03em] text-foreground">
          GST
        </h1>
        <!-- i18n-ignore-end -->
        <p class="text-[0.875rem] leading-6 text-muted-foreground">
          {m.finance_gst_lead()}
        </p>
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
              >{financialYearLabel(from, p.fyStartMonth)}</span
            >
          </span>
          <IconButton
            icon="chevron-right"
            label={m.finance_next_month()}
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
            ><Icon name="settings" size={16} />{m.finance_tax_settings()}</Button
          >
          <Button
            href={settingsHref}
            variant="ghost"
            size="icon"
            aria-label={m.finance_tax_settings()}
            class="sm:hidden"><Icon name="settings" size={16} /></Button
          >
        {/if}
        {#if gstr1Href}
          <Button href={gstr1Href} variant="ghost"
            ><Icon name="exports" size={16} />{m.finance_gstr1_open()}</Button
          >
        {/if}
        {#if gstr3bHref}
          <Button href={gstr3bHref} variant="ghost"
            ><Icon name="exports" size={16} />{m.finance_gstr3b_open()}</Button
          >
        {/if}
        {#if gstr2bHref}
          <Button href={gstr2bHref} variant="ghost"
            ><Icon name="exports" size={16} />{m.finance_gstr2b_open()}</Button
          >
        {/if}
        {#if einvoiceHref}
          <Button href={einvoiceHref} variant="ghost"
            ><Icon name="exports" size={16} />{m.finance_einvoice_open_files()}</Button
          >
        {/if}
        {#if ewayBillHref}
          <Button href={ewayBillHref} variant="ghost"
            ><Icon name="exports" size={16} />{m.finance_eway_open_files()}</Button
          >
        {/if}
        {#if access.exportCsv && exportHref}
          <Button href={exportHref} download variant="outline" class="max-sm:hidden"
            ><Icon name="download" size={16} />{m.finance_export_csv()}</Button
          >
          <Button
            href={exportHref}
            download
            variant="outline"
            size="icon"
            aria-label={m.finance_gst_export_aria()}
            class="sm:hidden"
          >
            <Icon name="download" size={16} />
          </Button>
        {/if}
      </div>
    </header>

    {#if showDeadlines && d && p}
      <EinvoiceDeadlines
        deadlines={d}
        businessId={p.businessId}
        tenant={p.tenant}
        {client}
        filesHref={einvoiceHref}
        onRecorded={() => deadlines.refetch()}
      />
    {/if}

    {#if summary.isError && !summary.data}
      <ErrorState
        title={m.finance_gst_error()}
        message={summary.error.message}
        onRetry={() => summary.refetch()}
        class="items-start text-left"
      />
    {:else}
      <FigureStrip
        label={m.finance_gst_period({ period: monthName(month) })}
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
          <span class="sr-only">{m.finance_gst_loading()}</span>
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
          title={m.finance_gst_empty({ month: monthName(month, false) })}
          description={m.finance_gst_empty_desc()}
        />
      {:else if s}
        <GstReturn summary={s} />
      {/if}
    {/if}
  </div>
{/if}

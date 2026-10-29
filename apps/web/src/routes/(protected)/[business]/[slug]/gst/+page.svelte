<script lang="ts">
  import {
    dateKey,
    fetchEinvoiceDeadlines,
    fetchGstSummary,
    formatTime,
    monthEnd,
    monthName,
    signedMoney,
    taxKeys,
    taxReturnExportPath,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    ActionList,
    Button,
    ErrorState,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    moneyText,
    type ActionItem,
  } from '@ocopus/ui';
  import { page } from '$app/state';
  import { publicEnv } from '$lib/env';
  import GstGate from '$lib/finance/gst/GstGate.svelte';
  import GstMonth from '$lib/finance/gst/GstMonth.svelte';
  import GstNav from '$lib/finance/gst/GstNav.svelte';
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
   * UI-4c Overview: net GST payable as the lead (its heads as the bar),
   * what the period's invoices and credit notes made of it, the e-invoice
   * deadlines and the month's returns as a list of next steps, then the
   * return in filing order. A month with no invoice is one empty state, not
   * four ₹0 figures.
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
  const short = (n: number) => moneyText(n, cur)?.short ?? '';
  const TITLE = 'GST';
  const carried = $derived(!!s && s.netTaxLiability < 0);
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

  // ── The lead's bar: the net tax by head ──────────────────────────────
  const heads = $derived(
    s && !carried
      ? [
          {
            id: 'cgst',
            label: 'CGST',
            value: s.net.cgst,
            display: short(s.net.cgst),
            tone: 1 as const,
          },
          {
            id: 'sgst',
            label: 'SGST',
            value: s.net.sgst,
            display: short(s.net.sgst),
            tone: 2 as const,
          },
          {
            id: 'igst',
            label: 'IGST',
            value: s.net.igst,
            display: short(s.net.igst),
            tone: 3 as const,
          },
        ].filter((x) => x.value > 0)
      : [],
  );

  // ── The month's returns, as next steps ───────────────────────────────
  const monthWords = $derived(month ? monthName(month, false) : '');
  const returns = $derived.by<ActionItem[]>(() => {
    if (!p || !access) return [];
    const q = `?month=${encodeURIComponent(month)}`;
    const items: ActionItem[] = [];
    if (access.gstr1)
      items.push({
        id: 'gstr1',
        icon: 'tax',
        title: m.finance_ui_gst_return_for({ form: 'GSTR-1', month: monthWords }),
        detail: m.finance_ui_gst_gstr1_detail(),
        href: `${p.tenant}/gst/gstr1${q}`,
      });
    if (access.gstr3b)
      items.push({
        id: 'gstr3b',
        icon: 'tax',
        title: m.finance_ui_gst_return_for({ form: 'GSTR-3B', month: monthWords }),
        detail: m.finance_ui_gst_gstr3b_detail(),
        href: `${p.tenant}/gst/gstr3b${q}`,
      });
    if (access.gstr2b)
      items.push({
        id: 'gstr2b',
        icon: 'tax',
        title: m.finance_ui_gst_return_for({ form: 'GSTR-2B', month: monthWords }),
        detail: m.finance_ui_gst_gstr2b_detail(),
        href: `${p.tenant}/gst/gstr2b${q}`,
      });
    return items;
  });
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>GST{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={TITLE} description={m.finance_gst_lead()}>
      {#snippet meta()}
        {#if s}{[
            month === thisMonth
              ? `1 – ${Number(today.slice(8))} ${monthName(month, false)}`
              : monthName(month),
            asOf,
          ]
            .filter(Boolean)
            .join(' · ')}{/if}
      {/snippet}
      {#snippet actions()}
        {#if access?.read && access.registered}
          {#if access.settings && settingsHref}
            <Button href={settingsHref} variant="ghost"
              ><Icon name="settings" size={16} /><span class="max-sm:sr-only"
                >{m.finance_tax_settings()}</span
              ></Button
            >
          {/if}
          {#if access.exportCsv && exportHref && !empty}
            <Button
              href={exportHref}
              download
              variant="outline"
              aria-label={m.finance_gst_export_aria()}
              ><Icon name="download" size={16} /><span class="max-sm:sr-only"
                >{m.finance_export_csv()}</span
              ></Button
            >
          {/if}
        {/if}
      {/snippet}
      {#snippet tabs()}
        {#if access?.read}<GstNav tenant={p.tenant} {access} current="summary" {month} />{/if}
      {/snippet}
    </PageHeader>

    {#if !access.read}
      <GstGate reason="forbidden" />
    {:else if !access.registered}
      <GstGate reason="unregistered" settingsHref={access.settings ? settingsHref : null} />
    {:else}
      <GstMonth
        {month}
        {thisMonth}
        fyStartMonth={p.fyStartMonth}
        onchange={(next) => setQuery(page.url, { month: next === thisMonth ? null : next })}
      />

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
      {:else if summary.isPending}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.finance_gst_period({ period: monthName(month) })} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_gst_net_payable()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_gst_taxable_value()} value="" loading />
            <Kpi label={m.finance_gst_tax_on_invoices()} value="" loading />
            <Kpi label={m.finance_gst_credit_notes()} value="" loading />
          </KpiGrid>
          <TableSkeleton
            label={m.finance_gst_loading()}
            columns={[
              { label: m.finance_gst_line() },
              { label: m.finance_gst_count(), numeric: true },
              { label: m.finance_gst_taxable_value(), numeric: true },
              { label: m.finance_gst_total_tax(), numeric: true },
            ]}
            rows={3}
          />
        </div>
      {:else if empty && s}
        <PageEmpty
          kind="first-run"
          level={2}
          icon="tax"
          title={m.finance_gst_empty({ month: monthName(month, false) })}
          description={m.finance_gst_empty_desc()}
        />
        {#if returns.length}
          <Section title={m.finance_ui_gst_returns_title()}>
            <ActionList label={m.finance_ui_gst_returns_title()} items={returns} />
          </Section>
        {/if}
      {:else if s}
        <div class={['flex flex-col gap-10', summary.isFetching && 'opacity-70']}>
          <div class="grid gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
            <KpiGrid label={m.finance_gst_period({ period: monthName(month) })} stack>
              {#snippet lead()}
                <Kpi
                  emphasis="lead"
                  label={carried ? m.finance_gst_carried() : m.finance_gst_net_payable()}
                  amount={Math.abs(s.netTaxLiability)}
                  currency={cur}
                  sub={carried ? m.finance_gst_carried_hint() : m.finance_ui_gst_net_sub()}
                >
                  {#if heads.length > 1}<MiniBar
                      label={m.finance_ui_gst_by_head()}
                      segments={heads}
                    />{/if}
                </Kpi>
              {/snippet}
              <Kpi
                label={m.finance_gst_taxable_value()}
                amount={s.net.taxableValue}
                currency={cur}
                sub={m.finance_gst_net_of_cn()}
              />
              <Kpi
                label={m.finance_gst_tax_on_invoices()}
                amount={s.totalTaxCollected}
                currency={cur}
                sub={s.creditNotes.count > 0
                  ? `${m.finance_gst_invoice_count({ count: s.orderCount })} · ${m.finance_gst_refund_count({ count: s.creditNotes.count })} ${amt(-s.creditNotes.totalTax)}`
                  : m.finance_gst_invoice_count({ count: s.orderCount })}
              />
            </KpiGrid>
            {#if returns.length}
              <Section title={m.finance_ui_gst_returns_title()}>
                <ActionList label={m.finance_ui_gst_returns_title()} items={returns} />
              </Section>
            {/if}
          </div>

          <GstReturn summary={s} />
        </div>
      {/if}
    {/if}
  </div>
{/if}

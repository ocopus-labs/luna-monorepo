<script lang="ts">
  import {
    dateKey,
    fetchGstr1Summary,
    financialYearLabel,
    gstr1FilePath,
    gstr1Keys,
    monthName,
    shiftMonth,
    signedMoney,
    type Gstr1Problem,
    type Gstr1Section,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { Alert, Button, EmptyState, ErrorState, Icon, IconButton, Skeleton } from '@ocopus/ui';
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
   * RX-26: GSTR-1 for the business's GSTIN, one month, over every outlet on
   * it the caller can read. The server builds the offline-tool JSON; the CA
   * uploads it on the GST portal (Luna never files). The screen shows the
   * server's figures only: section totals, Table 13, what blocks filing and
   * whether the return equals the GST summary. No buyer or buyer GSTIN here.
   */
  let { data }: PageProps = $props();
  const p = $derived(financePage(data));
  const access = $derived(data.gst);
  const client = browserStaffClient();

  const today = $derived(p ? dateKey(Date.now(), { timeZone: p.timezone }) : '');
  const thisMonth = $derived(today.slice(0, 7));
  const month = $derived.by(() => {
    const q = page.url.searchParams.get('month');
    if (q && /^\d{4}-(0[1-9]|1[0-2])$/.test(q) && q <= thisMonth) return q;
    // GSTR-1 is filed for the month just ended.
    return thisMonth ? shiftMonth(thisMonth, -1) : '';
  });
  const ready = $derived(!!p && !!access?.gstr1 && access.registered && !!month);

  const summary = createQuery(() => ({
    queryKey: gstr1Keys.summary(p?.businessId ?? '', month),
    queryFn: () => fetchGstr1Summary(client, p!.businessId, month),
    enabled: ready,
  }));
  const s = $derived(summary.data ?? null);
  const amt = (n: number) => signedMoney(n, 'INR');
  const blocking = $derived(s?.problems.filter((x) => x.blocking) ?? []);
  const warnings = $derived(s?.problems.filter((x) => !x.blocking) ?? []);
  const empty = $derived(
    !!s && s.invoices.count === 0 && s.creditNotes.count === 0 && s.documents.length === 0,
  );

  const sectionLabel = (sec: Gstr1Section['section']): string =>
    ({
      b2b: m.finance_gstr1_sec_b2b(),
      b2cl: m.finance_gstr1_sec_b2cl(),
      b2cs: m.finance_gstr1_sec_b2cs(),
      cdnr: m.finance_gstr1_sec_cdnr(),
      cdnur: m.finance_gstr1_sec_cdnur(),
      hsn_b2b: m.finance_gstr1_sec_hsn_b2b(),
      hsn_b2c: m.finance_gstr1_sec_hsn_b2c(),
    })[sec];
  const problemLabel = (x: Gstr1Problem): string =>
    ({
      hsn_missing: m.finance_gstr1_problem_hsn_missing({ count: x.count }),
      hsn_too_short: m.finance_gstr1_problem_hsn_too_short({
        count: x.count,
        digits: s?.hsnMinDigits ?? 6,
      }),
      number_missing: m.finance_gstr1_problem_number_missing({ count: x.count }),
      number_too_long: m.finance_gstr1_problem_number_too_long({ count: x.count }),
      place_of_supply_unknown: m.finance_gstr1_problem_pos_unknown({ count: x.count }),
      igst_same_state: m.finance_gstr1_problem_igst_same_state({ count: x.count }),
      operator_gstin_missing: m.finance_gstr1_problem_operator_gstin({ count: x.count }),
      number_duplicate: m.finance_gstr1_problem_number_duplicate({ count: x.count }),
      invoice_date_outside_period: m.finance_gstr1_problem_date_outside({ count: x.count }),
      tax_split_derived: m.finance_gstr1_problem_split_derived({ count: x.count }),
      reconciliation_mismatch: m.finance_gstr1_problem_mismatch(),
    })[x.code];

  const fileHref = $derived(
    p && month ? `${publicEnv().PUBLIC_API_BASE}${gstr1FilePath(p.businessId, month)}` : null,
  );
  let downloading = $state(false);
  async function download() {
    if (!fileHref || !s) return;
    downloading = true;
    try {
      await downloadApiFileOrToast(fileHref, `GSTR1_${s.gstin}_${s.fp}.json`);
    } finally {
      downloading = false;
    }
  }
  const gstHref = $derived(p ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>GSTR-1{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.gstr1}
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
          GSTR-1
        </h1>
        <!-- i18n-ignore-end -->
        <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">
          {m.finance_gstr1_lead()}
        </p>
        {#if s}
          <p class="text-sm text-foreground tabular-nums">
            {m.finance_einvoice_gstin({ gstin: s.gstin })} · {m.finance_gstr1_outlets({
              count: s.outlets.length,
            })}
          </p>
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
        <Button onclick={download} disabled={!s || downloading}>
          <Icon name="download" size={16} />{downloading
            ? m.finance_gstr1_downloading()
            : m.finance_gstr1_download()}
        </Button>
      </div>
    </header>
    <GstNav tenant={p.tenant} {access} current="gstr1" {month} class="-mt-4" />

    {#if summary.isError && !summary.data && isNoGstinError(summary.error)}
      <GstinMissing {settingsHref} />
    {:else if summary.isError && !summary.data}
      <ErrorState
        title={m.finance_gstr1_error()}
        message={summary.error.message}
        onRetry={() => summary.refetch()}
        class="items-start text-left"
      />
    {:else if summary.isPending}
      <div class="flex flex-col gap-10" aria-busy="true">
        <span class="sr-only">{m.finance_gstr1_loading()}</span>
        {#each [7, 3] as rows, i (i)}
          <div class="flex flex-col gap-3">
            <Skeleton class="h-5 w-40" />
            <div class="divide-y border-y">
              {#each Array.from({ length: rows }, (_, j) => j) as j (j)}
                <div class="flex items-center justify-between gap-4 py-3.5">
                  <Skeleton class="h-4 w-48" />
                  <div class="flex gap-6">
                    <Skeleton class="h-4 w-20 max-md:hidden" /><Skeleton class="h-4 w-24" />
                  </div>
                </div>
              {/each}
            </div>
          </div>
        {/each}
      </div>
    {:else if s}
      <div class="flex flex-col gap-3">
        {#if s.outletsNotIncluded > 0}
          <Alert tone="warning">
            {m.finance_gstr1_outlets_missing({ count: s.outletsNotIncluded })}
          </Alert>
        {/if}
        {#if blocking.length}
          <Alert tone="destructive" title={m.finance_gstr1_blocking_title()}>
            <ul class="flex flex-col gap-1">
              {#each blocking as x (x.code)}
                <li>
                  {problemLabel(x)}{#if x.examples.length}
                    <span class="text-muted-foreground tabular-nums">
                      · {x.examples.join(', ')}</span
                    >{/if}
                </li>
              {/each}
            </ul>
          </Alert>
        {/if}
        {#each warnings as x (x.code)}
          <Alert tone="warning">{problemLabel(x)}</Alert>
        {/each}
        {#if !empty}
          <Alert tone={s.reconciliation.matches ? 'success' : 'warning'}>
            {s.reconciliation.matches
              ? m.finance_gstr1_reconciled()
              : m.finance_gstr1_not_reconciled({
                  summary: amt(s.reconciliation.summary.totalTax),
                  gstr1: amt(s.reconciliation.gstr1.totalTax),
                })}
          </Alert>
        {/if}
      </div>

      {#if empty}
        <EmptyState
          icon="tax"
          align="start"
          title={m.finance_gstr1_empty({ month: monthName(month, false) })}
          description={m.finance_gstr1_empty_desc()}
        />
      {:else}
        <section class="flex flex-col gap-3" aria-labelledby="gstr1-sections-h">
          <h2 id="gstr1-sections-h" class="text-base font-semibold text-foreground">
            {m.finance_gstr1_sections_title()}
          </h2>
          <ul class="divide-y border-y text-sm">
            {#each s.sections.filter((x) => x.count > 0) as sec (sec.section)}
              <li class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
                <span class="flex flex-col">
                  <span class="font-medium text-foreground">{sectionLabel(sec.section)}</span>
                  <span class="text-muted-foreground tabular-nums"
                    >{m.finance_gstr1_rows({ count: sec.count })}</span
                  >
                </span>
                <span class="flex gap-6 tabular-nums">
                  <span class="flex flex-col items-end">
                    <span class="text-xs text-muted-foreground"
                      >{m.finance_gst_taxable_value()}</span
                    >
                    <span class="text-foreground">{amt(sec.taxableValue)}</span>
                  </span>
                  <span class="flex flex-col items-end">
                    <span class="text-xs text-muted-foreground">{m.finance_gstr1_tax()}</span>
                    <span class="text-foreground">{amt(sec.totalTax)}</span>
                  </span>
                </span>
              </li>
            {/each}
            <li class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
              <span class="font-semibold text-foreground">{m.finance_gstr1_net()}</span>
              <span class="flex gap-6 font-semibold tabular-nums">
                <span class="text-foreground">{amt(s.net.taxableValue)}</span>
                <span class="text-foreground">{amt(s.net.totalTax)}</span>
              </span>
            </li>
            {#if s.ecoNetValue !== 0}
              <li class="flex items-baseline justify-between gap-6 py-3">
                <span class="text-foreground">{m.finance_gstr1_table14b()}</span>
                <span class="text-foreground tabular-nums">{amt(s.ecoNetValue)}</span>
              </li>
            {/if}
          </ul>
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="gstr1-docs-h">
          <h2 id="gstr1-docs-h" class="text-base font-semibold text-foreground">
            {m.finance_gstr1_docs_title()}
          </h2>
          {#if s.documents.length === 0}
            <p class="text-sm text-muted-foreground">{m.finance_gstr1_docs_none()}</p>
          {:else}
            <ul class="divide-y border-y text-sm">
              {#each s.documents as d (`${d.docNum}-${d.from}`)}
                <li class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
                  <span class="flex min-w-0 flex-col">
                    <span class="font-medium text-foreground tabular-nums">{d.from} – {d.to}</span>
                    <span class="text-muted-foreground">{d.docTyp}</span>
                  </span>
                  <span class="flex flex-col items-end tabular-nums">
                    <span class="text-foreground"
                      >{m.finance_gstr1_docs_counts({
                        total: d.total,
                        cancelled: d.cancelled,
                        net: d.netIssued,
                      })}</span
                    >
                    {#if d.missing > 0}
                      <span class="text-xs text-warning"
                        >{m.finance_gstr1_docs_missing({ count: d.missing })}</span
                      >
                    {/if}
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        {#if s.outlets.length > 1}
          <section class="flex flex-col gap-3" aria-labelledby="gstr1-outlets-h">
            <h2 id="gstr1-outlets-h" class="text-base font-semibold text-foreground">
              {m.finance_gstr1_outlets_title()}
            </h2>
            <ul class="divide-y border-y text-sm">
              {#each s.outlets as o (o.id)}
                <li class="flex items-baseline justify-between gap-6 py-3">
                  <span class="text-foreground">{o.name}</span>
                  <span class="text-muted-foreground tabular-nums"
                    >{m.finance_gst_invoice_count({ count: o.invoiceCount })}</span
                  >
                </li>
              {/each}
            </ul>
          </section>
        {/if}

        <p class="max-w-2xl text-xs leading-5 text-muted-foreground">
          {m.finance_gstr1_footnote({ schema: s.schemaVersion, version: s.fileVersion })}
        </p>
      {/if}
    {/if}
  </div>
{/if}

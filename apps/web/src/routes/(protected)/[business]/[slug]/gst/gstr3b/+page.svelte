<script lang="ts">
  import {
    dateKey,
    fetchGstr3bSummary,
    financialYearLabel,
    gstr3bFilePath,
    gstr3bKeys,
    itcRegisterPath,
    monthName,
    shiftMonth,
    signedMoney,
    type Gstr3bProblem,
    type Gstr3bTax,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    EmptyState,
    ErrorState,
    Icon,
    IconButton,
    Skeleton,
    Table,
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
   * RX-27: GSTR-3B for the business's GSTIN, one month, over the same
   * outlets as GSTR-1. The server builds every table (outward from GSTR-1,
   * ITC from bills, debit notes and transfer invoices, the set-off); the
   * screen only shows them. The CA files on the portal (Luna never files).
   * No supplier here: suppliers are only in the ITC register CSV.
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
    // GSTR-3B is filed for the month just ended.
    return thisMonth ? shiftMonth(thisMonth, -1) : '';
  });
  const ready = $derived(!!p && !!access?.gstr3b && access.registered && !!month);

  const summary = createQuery(() => ({
    queryKey: gstr3bKeys.summary(p?.businessId ?? '', month),
    queryFn: () => fetchGstr3bSummary(client, p!.businessId, month),
    enabled: ready,
  }));
  const s = $derived(summary.data ?? null);
  const amt = (n: number) => signedMoney(n, 'INR');
  const blocking = $derived(s?.problems.filter((x) => x.blocking) ?? []);
  const warnings = $derived(s?.problems.filter((x) => !x.blocking) ?? []);
  const docCount = $derived(
    s?.outlets.reduce((n, o) => n + o.bills + o.debitNotes + o.transfersIn, 0) ?? 0,
  );
  const empty = $derived(
    !!s &&
      docCount === 0 &&
      s.reconciliation.gstr1.taxableValue === 0 &&
      s.reconciliation.gstr1.totalTax === 0 &&
      s.table311.throughEco.taxableValue === 0,
  );

  const problemLabel = (x: Gstr3bProblem): string =>
    ({
      gstr1_blocking: m.finance_gstr3b_problem_gstr1(),
      reconciliation_mismatch: m.finance_gstr3b_problem_mismatch(),
      place_of_supply_unknown: m.finance_gstr3b_problem_pos(),
      nil_rated_outward: m.finance_gstr3b_problem_nil(),
      outward_negative: m.finance_gstr3b_problem_outward_negative(),
      net_itc_negative: m.finance_gstr3b_problem_itc_negative(),
      itc_blocked_other: m.finance_gstr3b_problem_blocked_other(),
      itc_lapsed: m.finance_gstr3b_problem_lapsed(),
      rcm_not_tracked: m.finance_gstr3b_problem_rcm(),
      debit_note_reversal: m.finance_gstr3b_problem_debit_note(),
    })[x.code];

  type HeadRow = { label: string; taxable?: number; tax: Gstr3bTax; strong?: boolean };
  const outwardRows = $derived.by((): HeadRow[] =>
    s
      ? [
          { label: m.finance_gstr3b_t31_a(), taxable: s.table31.a.taxableValue, tax: s.table31.a },
          { label: m.finance_gstr3b_t31_b(), taxable: s.table31.b.taxableValue, tax: s.table31.b },
          {
            label: m.finance_gstr3b_t31_c(),
            taxable: s.table31.c.taxableValue,
            tax: { igst: 0, cgst: 0, sgst: 0, cess: 0 },
          },
          { label: m.finance_gstr3b_t31_d(), taxable: s.table31.d.taxableValue, tax: s.table31.d },
          {
            label: m.finance_gstr3b_t31_e(),
            taxable: s.table31.e.taxableValue,
            tax: { igst: 0, cgst: 0, sgst: 0, cess: 0 },
          },
        ]
      : [],
  );
  const itcRows = $derived.by((): HeadRow[] =>
    s
      ? [
          { label: m.finance_gstr3b_t4_a5(), tax: s.table4.available.allOther },
          { label: m.finance_gstr3b_t4_b1(), tax: s.table4.reversed.rules },
          { label: m.finance_gstr3b_t4_b2(), tax: s.table4.reversed.others },
          { label: m.finance_gstr3b_t4_c(), tax: s.table4.net, strong: true },
          { label: m.finance_gstr3b_t4_d2(), tax: s.table4.ineligible.section16_4 },
        ]
      : [],
  );
  const HEADS = ['igst', 'cgst', 'sgst', 'cess'] as const;
  const headLabel = { igst: 'IGST', cgst: 'CGST', sgst: 'SGST/UTGST', cess: 'Cess' } as const;

  const base = $derived(publicEnv().PUBLIC_API_BASE);
  let downloading = $state<'json' | 'csv' | null>(null);
  async function download(kind: 'json' | 'csv') {
    if (!p || !s) return;
    downloading = kind;
    try {
      if (kind === 'json') {
        await downloadApiFileOrToast(
          `${base}${gstr3bFilePath(p.businessId, month)}`,
          `GSTR3B_${s.gstin}_${s.fp}_reference.json`,
        );
      } else {
        await downloadApiFileOrToast(
          `${base}${itcRegisterPath(p.businessId, month)}`,
          `ITC_REGISTER_${s.gstin}_${s.fp}.csv`,
        );
      }
    } finally {
      downloading = null;
    }
  }
  const gstHref = $derived(p ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);
  const gstr1Href = $derived(
    p && access?.gstr1 ? `${p.tenant}/gst/gstr1?month=${encodeURIComponent(month)}` : null,
  );
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>GSTR-3B{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#snippet headTable(caption: string, rows: HeadRow[], withTaxable: boolean)}
  <Table.Root label={caption}>
    <Table.Header>
      <tr class="border-b">
        <Table.Head><span class="sr-only">{caption}</span></Table.Head>
        {#if withTaxable}
          <Table.Head numeric>{m.finance_gstr3b_taxable()}</Table.Head>
        {/if}
        {#each HEADS as h (h)}
          <Table.Head numeric>{headLabel[h]}</Table.Head>
        {/each}
      </tr>
    </Table.Header>
    <Table.Body>
      {#each rows as r (r.label)}
        <Table.Row>
          <Table.Cell class={r.strong ? 'font-semibold' : ''}>{r.label}</Table.Cell>
          {#if withTaxable}
            <Table.Cell numeric class={r.strong ? 'font-semibold' : ''}
              >{amt(r.taxable ?? 0)}</Table.Cell
            >
          {/if}
          {#each HEADS as h (h)}
            <Table.Cell numeric class={r.strong ? 'font-semibold' : ''}>{amt(r.tax[h])}</Table.Cell>
          {/each}
        </Table.Row>
      {/each}
    </Table.Body>
  </Table.Root>
{/snippet}

{#if !p || !access}
  <!-- the tenant layout renders the outcome -->
{:else if !access.gstr3b}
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
          GSTR-3B
        </h1>
        <!-- i18n-ignore-end -->
        <p class="max-w-2xl text-[0.875rem] leading-6 text-muted-foreground">
          {m.finance_gstr3b_lead()}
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
        <Button variant="outline" onclick={() => download('json')} disabled={!s || !!downloading}>
          <Icon name="download" size={16} />{downloading === 'json'
            ? m.finance_gstr3b_downloading()
            : m.finance_gstr3b_download()}
        </Button>
        <Button onclick={() => download('csv')} disabled={!s || !!downloading}>
          <Icon name="download" size={16} />{downloading === 'csv'
            ? m.finance_gstr3b_downloading()
            : m.finance_gstr3b_register()}
        </Button>
      </div>
    </header>
    <GstNav tenant={p.tenant} {access} current="gstr3b" {month} class="-mt-4" />

    {#if summary.isError && !summary.data && isNoGstinError(summary.error)}
      <GstinMissing {settingsHref} />
    {:else if summary.isError && !summary.data}
      <ErrorState
        title={m.finance_gstr3b_error()}
        message={summary.error.message}
        onRetry={() => summary.refetch()}
        class="items-start text-left"
      />
    {:else if summary.isPending}
      <div class="flex flex-col gap-10" aria-busy="true">
        <span class="sr-only">{m.finance_gstr3b_loading()}</span>
        {#each [5, 5, 4] as rows, i (i)}
          <div class="flex flex-col gap-3">
            <Skeleton class="h-5 w-48" />
            <div class="divide-y border-y">
              {#each Array.from({ length: rows }, (_, j) => j) as j (j)}
                <div class="flex items-center justify-between gap-4 py-3.5">
                  <Skeleton class="h-4 w-56" />
                  <div class="flex gap-6">
                    <Skeleton class="h-4 w-20 max-md:hidden" /><Skeleton
                      class="h-4 w-20 max-md:hidden"
                    /><Skeleton class="h-4 w-24" />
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
                <li>{problemLabel(x)}</li>
              {/each}
            </ul>
            {#if gstr1Href && blocking.some((x) => x.code === 'gstr1_blocking')}
              <Button href={gstr1Href} variant="ghost" size="sm" class="mt-2 -ml-3"
                >{m.finance_gstr1_open()}<Icon name="chevron-right" size={16} /></Button
              >
            {/if}
          </Alert>
        {/if}
        {#each warnings as x (x.code)}
          <Alert tone={x.code === 'rcm_not_tracked' ? 'info' : 'warning'}>{problemLabel(x)}</Alert>
        {/each}
        {#if !empty}
          <Alert tone={s.reconciliation.matches ? 'success' : 'warning'}>
            {s.reconciliation.matches
              ? m.finance_gstr3b_reconciled()
              : m.finance_gstr3b_not_reconciled({
                  gstr3b: amt(s.reconciliation.gstr3b.totalTax),
                  gstr1: amt(s.reconciliation.gstr1.totalTax),
                })}
          </Alert>
        {/if}
      </div>

      {#if empty}
        <EmptyState
          icon="tax"
          align="start"
          title={m.finance_gstr3b_empty({ month: monthName(month, false) })}
          description={m.finance_gstr3b_empty_desc()}
        />
      {:else}
        <section class="flex flex-col gap-3" aria-labelledby="gstr3b-31-h">
          <h2 id="gstr3b-31-h" class="text-base font-semibold text-foreground">
            {m.finance_gstr3b_t31()}
          </h2>
          {@render headTable(m.finance_gstr3b_t31(), outwardRows, true)}
          {#if s.table311.throughEco.taxableValue !== 0}
            <div class="flex items-baseline justify-between gap-6 border-b py-3 text-sm">
              <span class="text-foreground">{m.finance_gstr3b_t311()}</span>
              <span class="text-foreground tabular-nums"
                >{amt(s.table311.throughEco.taxableValue)}</span
              >
            </div>
          {/if}
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="gstr3b-32-h">
          <h2 id="gstr3b-32-h" class="text-base font-semibold text-foreground">
            {m.finance_gstr3b_t32()}
          </h2>
          {#if s.table32.unregistered.length === 0}
            <p class="text-sm text-muted-foreground">{m.finance_gstr3b_t32_none()}</p>
          {:else}
            <ul class="divide-y border-y text-sm">
              {#each s.table32.unregistered as r (r.pos)}
                <li class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
                  <span class="text-foreground tabular-nums"
                    >{m.finance_gstr3b_t32_pos({ pos: r.pos })}</span
                  >
                  <span class="flex gap-6 tabular-nums">
                    <span class="flex flex-col items-end">
                      <span class="text-xs text-muted-foreground">{m.finance_gstr3b_taxable()}</span
                      >
                      <span class="text-foreground">{amt(r.taxableValue)}</span>
                    </span>
                    <span class="flex flex-col items-end">
                      <!-- i18n-ignore-start -->
                      <span class="text-xs text-muted-foreground">IGST</span>
                      <!-- i18n-ignore-end -->
                      <span class="text-foreground">{amt(r.igst)}</span>
                    </span>
                  </span>
                </li>
              {/each}
            </ul>
          {/if}
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="gstr3b-4-h">
          <h2 id="gstr3b-4-h" class="text-base font-semibold text-foreground">
            {m.finance_gstr3b_t4()}
          </h2>
          {@render headTable(m.finance_gstr3b_t4(), itcRows, false)}
          {#each s.outlets as o (o.id)}
            <p class="text-xs text-muted-foreground tabular-nums">
              {#if s.outlets.length > 1}{o.name} ·
              {/if}{m.finance_gstr3b_documents({
                bills: o.bills,
                notes: o.debitNotes,
                transfers: o.transfersIn,
              })}
            </p>
          {/each}
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="gstr3b-5-h">
          <h2 id="gstr3b-5-h" class="text-base font-semibold text-foreground">
            {m.finance_gstr3b_t5()}
          </h2>
          <ul class="divide-y border-y text-sm">
            <li class="flex items-baseline justify-between gap-6 py-3">
              <span class="text-foreground">{m.finance_gstr3b_t5_inter()}</span>
              <span class="text-foreground tabular-nums">{amt(s.table5.exemptNil.inter)}</span>
            </li>
            <li class="flex items-baseline justify-between gap-6 py-3">
              <span class="text-foreground">{m.finance_gstr3b_t5_intra()}</span>
              <span class="text-foreground tabular-nums">{amt(s.table5.exemptNil.intra)}</span>
            </li>
          </ul>
        </section>

        <section class="flex flex-col gap-3" aria-labelledby="gstr3b-61-h">
          <h2 id="gstr3b-61-h" class="text-base font-semibold text-foreground">
            {m.finance_gstr3b_t61()}
          </h2>
          <Table.Root label={m.finance_gstr3b_t61()}>
            <Table.Header>
              <tr class="border-b">
                <Table.Head>{m.finance_gstr3b_t61_head()}</Table.Head>
                <Table.Head numeric>{m.finance_gstr3b_t61_payable()}</Table.Head>
                {#each HEADS as h (h)}
                  <Table.Head numeric class="max-md:hidden"
                    >{m.finance_gstr3b_t61_itc()} · {headLabel[h]}</Table.Head
                  >
                {/each}
                <Table.Head numeric>{m.finance_gstr3b_t61_cash()}</Table.Head>
              </tr>
            </Table.Header>
            <Table.Body>
              {#each s.table61.rows as r (r.head)}
                <Table.Row>
                  <Table.Cell>{headLabel[r.head]}</Table.Cell>
                  <Table.Cell numeric>{amt(r.payable)}</Table.Cell>
                  {#each HEADS as h (h)}
                    <Table.Cell numeric class="max-md:hidden">{amt(r.paidByItc[h])}</Table.Cell>
                  {/each}
                  <Table.Cell numeric class="font-semibold">{amt(r.paidInCash)}</Table.Cell>
                </Table.Row>
              {/each}
            </Table.Body>
          </Table.Root>
          <p class="text-sm text-muted-foreground tabular-nums">
            {m.finance_gstr3b_t61_left()}:
            {HEADS.map((h) => `${headLabel[h]} ${amt(s.table61.creditLeft[h])}`).join(' · ')}
          </p>
        </section>

        <p class="max-w-2xl text-xs leading-5 text-muted-foreground">
          {m.finance_gstr3b_footnote({ format: s.format })}
        </p>
      {/if}
    {/if}
  </div>
{/if}

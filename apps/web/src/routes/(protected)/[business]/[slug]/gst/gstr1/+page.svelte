<script lang="ts">
  import {
    dateKey,
    fetchGstr1Summary,
    gstr1FilePath,
    gstr1Keys,
    monthName,
    shiftMonth,
    signedMoney,
    type Gstr1Problem,
    type Gstr1Section,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    ActionList,
    Button,
    DataTable,
    ErrorState,
    Icon,
    Kpi,
    KpiGrid,
    MiniBar,
    PageEmpty,
    PageHeader,
    Section,
    TableSkeleton,
    countColumn,
    countText,
    createDataTable,
    moneyColumn,
    moneyText,
    textColumn,
    type ActionItem,
  } from '@ocopus/ui';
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
   * RX-26: GSTR-1 for the business's GSTIN, one month, over every outlet on
   * it the caller can read. The server builds the offline-tool JSON; the CA
   * uploads it on the GST portal (Luna never files). The screen shows the
   * server's figures only: section totals, Table 13, what blocks filing and
   * whether the return equals the GST summary. No buyer or buyer GSTIN here.
   * UI-4c Report: what to fix before filing first (an action list), the
   * return's tax as the lead with the recipient split as its bar, then the
   * sections, documents and outlets on the shared table.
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
  /** The return's name (a statutory form name, the same in every language). */
  const TITLE = 'GSTR-1';
  const CUR = 'INR';
  const amt = (n: number) => signedMoney(n, CUR);
  const short = (n: number) => moneyText(n, CUR)?.short ?? '';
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

  // ── Before you file: what blocks it, what to check, and the tie-out ────
  const checks = $derived.by<ActionItem[]>(() => {
    if (!s) return [];
    const items: ActionItem[] = [];
    if (s.outletsNotIncluded > 0)
      items.push({
        id: 'outlets',
        icon: 'warning',
        tone: 'attention',
        title: m.finance_gstr1_outlets_missing({ count: s.outletsNotIncluded }),
      });
    for (const x of s.problems.filter((y) => y.blocking))
      items.push({
        id: x.code,
        icon: 'x-circle',
        tone: 'attention',
        title: problemLabel(x),
        detail: x.examples.length
          ? m.finance_ui_gst_examples({ examples: x.examples.join(', ') })
          : m.finance_ui_gst_blocks_filing(),
      });
    for (const x of s.problems.filter((y) => !y.blocking))
      items.push({ id: x.code, icon: 'warning', tone: 'attention', title: problemLabel(x) });
    if (!empty)
      items.push({
        id: 'reconciliation',
        icon: s.reconciliation.matches ? 'check-circle' : 'warning',
        tone: s.reconciliation.matches ? 'calm' : 'attention',
        title: s.reconciliation.matches
          ? m.finance_gstr1_reconciled()
          : m.finance_gstr1_not_reconciled({
              summary: amt(s.reconciliation.summary.totalTax),
              gstr1: amt(s.reconciliation.gstr1.totalTax),
            }),
      });
    return items;
  });
  const blocked = $derived(!!s?.problems.some((x) => x.blocking));

  // ── The lead's bar: tax by who received the supply ─────────────────────
  const bySection = $derived.by(() => {
    if (!s) return [];
    const of = (id: Gstr1Section['section']) => s.sections.find((x) => x.section === id);
    return (['b2b', 'b2cl', 'b2cs'] as const)
      .map((id, i) => ({ id, sec: of(id), tone: ([1, 2, 3] as const)[i]! }))
      .filter((x) => x.sec && x.sec.totalTax > 0)
      .map((x) => ({
        id: x.id,
        label: sectionLabel(x.id),
        value: x.sec!.totalTax,
        display: short(x.sec!.totalTax),
        tone: x.tone,
      }));
  });

  // ── Tables ─────────────────────────────────────────────────────────────
  const sections = createDataTable<Gstr1Section>({
    get data() {
      return s?.sections.filter((x) => x.count > 0) ?? [];
    },
    columns: [
      textColumn<Gstr1Section>({
        id: 'section',
        header: m.finance_ui_gst_col_section(),
        value: (x) => sectionLabel(x.section),
        sub: (x) => m.finance_gstr1_rows({ count: x.count }),
        primary: true,
      }),
      moneyColumn<Gstr1Section>({
        id: 'taxable',
        header: m.finance_gst_taxable_value(),
        amount: (x) => x.taxableValue,
        currency: () => CUR,
      }),
      moneyColumn<Gstr1Section>({
        id: 'tax',
        header: m.finance_gstr1_tax(),
        amount: (x) => x.totalTax,
        currency: () => CUR,
      }),
    ],
    getRowId: (x) => x.section,
  });
  type Doc = NonNullable<typeof s>['documents'][number];
  const documents = createDataTable<Doc>({
    get data() {
      return s?.documents ?? [];
    },
    columns: [
      textColumn<Doc>({
        id: 'series',
        header: m.finance_ui_gst_col_series(),
        value: (d) => `${d.from} – ${d.to}`,
        sub: (d) => d.docTyp,
        primary: true,
      }),
      countColumn<Doc>({
        id: 'total',
        header: m.finance_ui_gst_col_issued(),
        count: (d) => d.total,
      }),
      countColumn<Doc>({
        id: 'cancelled',
        header: m.finance_ui_gst_col_cancelled(),
        count: (d) => d.cancelled,
      }),
      countColumn<Doc>({
        id: 'net',
        header: m.finance_ui_gst_col_net(),
        count: (d) => d.netIssued,
        sub: (d) => (d.missing > 0 ? m.finance_gstr1_docs_missing({ count: d.missing }) : null),
        tone: (d) => (d.missing > 0 ? 'warning' : 'default'),
      }),
    ],
    getRowId: (d) => `${d.docNum}-${d.from}`,
  });
  type Outlet = NonNullable<typeof s>['outlets'][number];
  const outlets = createDataTable<Outlet>({
    get data() {
      return s?.outlets ?? [];
    },
    columns: [
      textColumn<Outlet>({
        id: 'name',
        header: m.finance_ui_gst_col_outlet(),
        value: (o) => o.name,
        primary: true,
      }),
      countColumn<Outlet>({
        id: 'invoices',
        header: m.finance_ui_gst_col_invoices(),
        count: (o) => o.invoiceCount,
      }),
    ],
    getRowId: (o) => o.id,
  });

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
  const gstHref = $derived(p && access?.read ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>GSTR-1{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={TITLE} description={m.finance_gstr1_lead()}>
      {#snippet meta()}
        {#if s}{m.finance_einvoice_gstin({ gstin: s.gstin })} · {m.finance_gstr1_outlets({
            count: s.outlets.length,
          })}{/if}
      {/snippet}
      {#snippet actions()}
        {#if access?.gstr1 && access.registered && s && !empty}
          <Button onclick={download} disabled={!s || downloading || empty}>
            <Icon name="download" size={16} />{downloading
              ? m.finance_gstr1_downloading()
              : m.finance_gstr1_download()}
          </Button>
        {/if}
      {/snippet}
      {#snippet tabs()}
        <GstNav tenant={p.tenant} {access} current="gstr1" {month} />
      {/snippet}
    </PageHeader>

    {#if !access.gstr1}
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
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.finance_ui_gst_r1_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_ui_gst_r1_tax()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_gst_taxable_value()} value="" loading />
            <Kpi label={m.finance_ui_gst_col_invoices()} value="" loading />
          </KpiGrid>
          <TableSkeleton
            label={m.finance_gstr1_loading()}
            columns={[
              { label: m.finance_ui_gst_col_section() },
              { label: m.finance_gst_taxable_value(), numeric: true },
              { label: m.finance_gstr1_tax(), numeric: true },
            ]}
            rows={5}
          />
        </div>
      {:else if s}
        {#if empty}
          <PageEmpty
            kind="first-run"
            level={2}
            icon="tax"
            title={m.finance_gstr1_empty({ month: monthName(month, false) })}
            description={m.finance_gstr1_empty_desc()}
          />
        {:else}
          <div class={['flex flex-col gap-10', summary.isFetching && 'opacity-70']}>
            {#if checks.length}
              <Section
                title={blocked
                  ? m.finance_gstr1_blocking_title()
                  : m.finance_ui_gst_before_filing()}
              >
                <ActionList label={m.finance_ui_gst_before_filing()} items={checks} />
              </Section>
            {/if}

            <KpiGrid label={m.finance_ui_gst_r1_summary()}>
              {#snippet lead()}
                <Kpi
                  emphasis="lead"
                  label={m.finance_ui_gst_r1_tax()}
                  amount={s.net.totalTax}
                  currency={CUR}
                  sub={m.finance_ui_gst_r1_tax_sub({ month: monthName(month, false) })}
                >
                  {#if bySection.length > 1}<MiniBar
                      label={m.finance_gst_by_recipient()}
                      segments={bySection}
                    />{/if}
                </Kpi>
              {/snippet}
              <Kpi
                label={m.finance_gst_taxable_value()}
                amount={s.net.taxableValue}
                currency={CUR}
                sub={s.ecoNetValue !== 0
                  ? m.finance_ui_gst_r1_eco({ amount: short(s.ecoNetValue) })
                  : null}
              />
              <Kpi
                label={m.finance_ui_gst_col_invoices()}
                value={countText(s.invoices.count)}
                sub={s.creditNotes.count
                  ? m.finance_gst_refund_count({ count: s.creditNotes.count })
                  : m.finance_gst_no_refunds()}
              />
            </KpiGrid>

            <Section title={m.finance_gstr1_sections_title()}>
              <DataTable
                model={sections}
                label={m.finance_gstr1_sections_title()}
                stickyFirstColumn
                exportFilename={null}
              />
              {#snippet footnote()}
                <p class="tabular-nums">
                  {m.finance_ui_gst_r1_net({
                    taxable: amt(s.net.taxableValue),
                    tax: amt(s.net.totalTax),
                  })}
                </p>
                {#if s.ecoNetValue !== 0}
                  <p class="tabular-nums">
                    {m.finance_gstr1_table14b()}: {amt(s.ecoNetValue)}
                  </p>
                {/if}
              {/snippet}
            </Section>

            <Section title={m.finance_gstr1_docs_title()}>
              {#if s.documents.length === 0}
                <p class="text-sm text-muted-foreground">{m.finance_gstr1_docs_none()}</p>
              {:else}
                <DataTable
                  model={documents}
                  label={m.finance_gstr1_docs_title()}
                  stickyFirstColumn
                  exportFilename={null}
                />
              {/if}
            </Section>

            {#if s.outlets.length > 1}
              <Section title={m.finance_gstr1_outlets_title()} count={s.outlets.length}>
                <DataTable
                  model={outlets}
                  label={m.finance_gstr1_outlets_title()}
                  stickyFirstColumn
                  exportFilename={null}
                />
                {#snippet footnote()}
                  <p>
                    {m.finance_gstr1_footnote({ schema: s.schemaVersion, version: s.fileVersion })}
                  </p>
                {/snippet}
              </Section>
            {:else}
              <p class="max-w-2xl text-xs leading-5 text-muted-foreground">
                {m.finance_gstr1_footnote({ schema: s.schemaVersion, version: s.fileVersion })}
              </p>
            {/if}
          </div>
        {/if}
      {/if}
    {/if}
  </div>
{/if}

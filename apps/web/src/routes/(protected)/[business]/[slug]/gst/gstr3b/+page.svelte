<script lang="ts">
  import {
    dateKey,
    fetchGstr3bSummary,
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
    createDataTable,
    moneyColumn,
    moneyText,
    namesText,
    textColumn,
    type ActionItem,
    type ColumnDef,
  } from '@ocopus/ui';
  import { WaterfallChart, type WaterfallStep } from '@ocopus/ui/charts';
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
   * RX-27: GSTR-3B for the business's GSTIN, one month, over the same
   * outlets as GSTR-1. The server builds every table (outward from GSTR-1,
   * ITC from bills, debit notes and transfer invoices, the set-off); the
   * screen only shows them. The CA files on the portal (Luna never files).
   * No supplier here: suppliers are only in the ITC register CSV.
   * UI-4c Report: what to fix first (an action list), the GST to pay in
   * cash as the lead, a waterfall from tax on sales through the credit set
   * off to the cash, then the statutory tables on the shared table (all-zero
   * rows named in the footnote).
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
  const TITLE = 'GSTR-3B';
  const CUR = 'INR';
  const amt = (n: number) => signedMoney(n, CUR);
  const short = (n: number) => moneyText(n, CUR)?.short ?? '';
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
  const sumTax = (t: Gstr3bTax) => t.igst + t.cgst + t.sgst + t.cess;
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

  // ── Before you file ───────────────────────────────────────────────────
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
    for (const x of blocking)
      items.push({
        id: x.code,
        icon: 'x-circle',
        tone: 'attention',
        title: problemLabel(x),
        detail: m.finance_ui_gst_blocks_filing(),
        href: x.code === 'gstr1_blocking' ? gstr1Href : null,
        action: x.code === 'gstr1_blocking' && gstr1Href ? m.finance_gstr1_open() : null,
      });
    for (const x of warnings)
      items.push({
        id: x.code,
        icon: x.code === 'rcm_not_tracked' ? 'info' : 'warning',
        tone: x.code === 'rcm_not_tracked' ? 'calm' : 'attention',
        title: problemLabel(x),
      });
    if (!empty)
      items.push({
        id: 'reconciliation',
        icon: s.reconciliation.matches ? 'check-circle' : 'warning',
        tone: s.reconciliation.matches ? 'calm' : 'attention',
        title: s.reconciliation.matches
          ? m.finance_gstr3b_reconciled()
          : m.finance_gstr3b_not_reconciled({
              gstr3b: amt(s.reconciliation.gstr3b.totalTax),
              gstr1: amt(s.reconciliation.gstr1.totalTax),
            }),
      });
    return items;
  });

  // ── The set-off: tax on sales − credit used = cash ────────────────────
  const payable = $derived(s ? s.table61.rows.reduce((n, r) => n + r.payable, 0) : 0);
  const fromCredit = $derived(s ? s.table61.rows.reduce((n, r) => n + sumTax(r.paidByItc), 0) : 0);
  const cash = $derived(s ? s.table61.rows.reduce((n, r) => n + r.paidInCash, 0) : 0);
  const creditLeft = $derived(s ? sumTax(s.table61.creditLeft) : 0);
  const itcNet = $derived(s ? sumTax(s.table4.net) : 0);
  const cashByHead = $derived(
    (s?.table61.rows ?? [])
      .filter((r) => r.paidInCash > 0)
      .map((r, i) => ({
        id: r.head,
        label: headLabel[r.head],
        value: r.paidInCash,
        display: short(r.paidInCash),
        tone: ([1, 2, 3, 4] as const)[i % 4]!,
      })),
  );
  const signedShort = (v: number) => (v < 0 ? `−${short(-v)}` : short(v));
  const setOff = $derived<WaterfallStep[]>(
    s
      ? [
          {
            id: 'payable',
            label: m.finance_ui_gst_wf_payable(),
            value: payable,
            total: true,
            display: signedShort(payable),
          },
          {
            id: 'credit',
            label: m.finance_ui_gst_wf_credit(),
            value: -fromCredit,
            display: signedShort(-fromCredit),
          },
          {
            id: 'cash',
            label: m.finance_ui_gst_wf_cash(),
            value: cash,
            total: true,
            display: signedShort(cash),
          },
        ]
      : [],
  );

  // ── Tables (all-zero rows leave the table for the footnote) ───────────
  type Row = HeadRow & { key: string };
  const zero = (r: HeadRow) => (r.taxable ?? 0) === 0 && sumTax(r.tax) === 0;
  const headColumns = (withTaxable: boolean): ColumnDef<Row>[] => [
    textColumn<Row>({
      id: 'label',
      header: m.finance_ui_gst_col_line(),
      value: (r) => r.label,
      primary: true,
      def: { size: 300 },
    }),
    ...(withTaxable
      ? [
          moneyColumn<Row>({
            id: 'taxable',
            header: m.finance_gstr3b_taxable(),
            amount: (r) => r.taxable ?? 0,
            currency: () => CUR,
          }),
        ]
      : []),
    ...HEADS.map((h) =>
      moneyColumn<Row>({
        id: h,
        header: headLabel[h],
        amount: (r) => r.tax[h],
        currency: () => CUR,
      }),
    ),
  ];
  const keyed = (rows: HeadRow[]) => rows.map((r, i) => ({ ...r, key: String(i) }));
  const outward = createDataTable<Row>({
    get data() {
      return keyed(outwardRows).filter((r) => !zero(r));
    },
    columns: headColumns(true),
    getRowId: (r) => r.key,
  });
  const itc = createDataTable<Row>({
    get data() {
      return keyed(itcRows).filter((r) => !zero(r) || r.strong);
    },
    columns: headColumns(false),
    getRowId: (r) => r.key,
  });
  type SetOffRow = NonNullable<typeof s>['table61']['rows'][number];
  const setOffTable = createDataTable<SetOffRow>({
    get data() {
      return (s?.table61.rows ?? []).filter((r) => r.payable !== 0 || r.paidInCash !== 0);
    },
    columns: [
      textColumn<SetOffRow>({
        id: 'head',
        header: m.finance_gstr3b_t61_head(),
        value: (r) => headLabel[r.head],
        primary: true,
      }),
      moneyColumn<SetOffRow>({
        id: 'payable',
        header: m.finance_gstr3b_t61_payable(),
        amount: (r) => r.payable,
        currency: () => CUR,
      }),
      ...HEADS.map((h) =>
        moneyColumn<SetOffRow>({
          id: `itc-${h}`,
          header: m.finance_ui_gst_from_credit({ head: headLabel[h] }),
          amount: (r) => r.paidByItc[h],
          currency: () => CUR,
        }),
      ),
      moneyColumn<SetOffRow>({
        id: 'cash',
        header: m.finance_gstr3b_t61_cash(),
        amount: (r) => r.paidInCash,
        currency: () => CUR,
      }),
    ],
    getRowId: (r) => r.head,
    state: {
      // No dead columns: a head's "from credit" column shows only when credit paid some of it.
      get columnVisibility() {
        return Object.fromEntries(
          HEADS.map((h) => [`itc-${h}`, (s?.table61.rows ?? []).some((r) => r.paidByItc[h] !== 0)]),
        );
      },
    },
  });
  type InterRow = NonNullable<typeof s>['table32']['unregistered'][number];
  const inter = createDataTable<InterRow>({
    get data() {
      return s?.table32.unregistered ?? [];
    },
    columns: [
      textColumn<InterRow>({
        id: 'pos',
        header: m.finance_ui_gst_col_pos(),
        value: (r) => m.finance_gstr3b_t32_pos({ pos: r.pos }),
        primary: true,
      }),
      moneyColumn<InterRow>({
        id: 'taxable',
        header: m.finance_gstr3b_taxable(),
        amount: (r) => r.taxableValue,
        currency: () => CUR,
      }),
      moneyColumn<InterRow>({
        id: 'igst',
        header: headLabel.igst,
        amount: (r) => r.igst,
        currency: () => CUR,
      }),
    ],
    getRowId: (r) => r.pos,
  });
  const foldedOut = $derived(outwardRows.filter(zero).map((r) => r.label));
  const foldedItc = $derived(itcRows.filter((r) => zero(r) && !r.strong).map((r) => r.label));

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
  const gstHref = $derived(p && access?.read ? `${p.tenant}/gst` : null);
  const settingsHref = $derived(p && access?.settings ? `${p.tenant}/settings/tax` : null);
  const gstr1Href = $derived(
    p && access?.gstr1 ? `${p.tenant}/gst/gstr1?month=${encodeURIComponent(month)}` : null,
  );
</script>

<!-- i18n-ignore-start -->
<svelte:head><title>GSTR-3B{p ? ` · ${p.businessName}` : ''}</title></svelte:head>
<!-- i18n-ignore-end -->

{#if p && access}
  <div class="flex flex-col gap-8 pb-24 sm:pb-8">
    <PageHeader title={TITLE} description={m.finance_gstr3b_lead()}>
      {#snippet meta()}
        {#if s}{m.finance_einvoice_gstin({ gstin: s.gstin })} · {m.finance_gstr1_outlets({
            count: s.outlets.length,
          })}{/if}
      {/snippet}
      {#snippet actions()}
        {#if access?.gstr3b && access.registered && s}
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
        {/if}
      {/snippet}
      {#snippet tabs()}
        <GstNav tenant={p.tenant} {access} current="gstr3b" {month} />
      {/snippet}
    </PageHeader>

    {#if !access.gstr3b}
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
          title={m.finance_gstr3b_error()}
          message={summary.error.message}
          onRetry={() => summary.refetch()}
          class="items-start text-left"
        />
      {:else if summary.isPending}
        <div class="flex flex-col gap-10">
          <KpiGrid label={m.finance_ui_gst_r3b_summary()} loading>
            {#snippet lead()}
              <Kpi emphasis="lead" label={m.finance_ui_gst_wf_cash()} value="" loading />
            {/snippet}
            <Kpi label={m.finance_ui_gst_wf_payable()} value="" loading />
            <Kpi label={m.finance_ui_gst_r3b_itc()} value="" loading />
          </KpiGrid>
          <TableSkeleton
            label={m.finance_gstr3b_loading()}
            columns={[
              { label: m.finance_ui_gst_col_line() },
              { label: m.finance_gstr3b_taxable(), numeric: true },
              { label: headLabel.igst, numeric: true },
              { label: headLabel.cgst, numeric: true },
              { label: headLabel.sgst, numeric: true },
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
            title={m.finance_gstr3b_empty({ month: monthName(month, false) })}
            description={m.finance_gstr3b_empty_desc()}
          />
        {:else}
          <div class={['flex flex-col gap-10', summary.isFetching && 'opacity-70']}>
            {#if checks.length}
              <Section
                title={blocking.length
                  ? m.finance_gstr1_blocking_title()
                  : m.finance_ui_gst_before_filing()}
              >
                <ActionList label={m.finance_ui_gst_before_filing()} items={checks} />
              </Section>
            {/if}

            <KpiGrid label={m.finance_ui_gst_r3b_summary()}>
              {#snippet lead()}
                <Kpi
                  emphasis="lead"
                  label={m.finance_ui_gst_wf_cash()}
                  amount={cash}
                  currency={CUR}
                  sub={m.finance_ui_gst_r1_tax_sub({ month: monthName(month, false) })}
                >
                  {#if cashByHead.length > 1}<MiniBar
                      label={m.finance_ui_gst_r3b_cash_by_head()}
                      segments={cashByHead}
                    />{/if}
                </Kpi>
              {/snippet}
              <Kpi label={m.finance_ui_gst_wf_payable()} amount={payable} currency={CUR} />
              {#if itcNet !== 0}
                <Kpi
                  label={m.finance_ui_gst_r3b_itc()}
                  amount={itcNet}
                  currency={CUR}
                  sub={m.finance_gstr3b_documents({
                    bills: s.outlets.reduce((n, o) => n + o.bills, 0),
                    notes: s.outlets.reduce((n, o) => n + o.debitNotes, 0),
                    transfers: s.outlets.reduce((n, o) => n + o.transfersIn, 0),
                  })}
                />
              {:else}
                <Kpi
                  label={m.finance_ui_gst_r3b_itc()}
                  value="0"
                  quietLine={m.finance_ui_gst_r3b_no_itc()}
                />
              {/if}
              {#if creditLeft !== 0}
                <Kpi label={m.finance_gstr3b_t61_left()} amount={creditLeft} currency={CUR} />
              {/if}
            </KpiGrid>

            {#if payable > 0 && fromCredit > 0}
              <Section title={m.finance_ui_gst_wf_title()} description={m.finance_ui_gst_wf_lead()}>
                <WaterfallChart
                  label={m.finance_ui_gst_wf_title()}
                  description={m.finance_ui_gst_wf_lead()}
                  steps={setOff}
                  scale={{ kind: 'money', currency: CUR }}
                  height="h-64"
                />
              </Section>
            {/if}

            <Section title={m.finance_gstr3b_t31()}>
              <DataTable
                model={outward}
                label={m.finance_gstr3b_t31()}
                stickyFirstColumn
                exportFilename={null}
              />
              {#snippet footnote()}
                {#if foldedOut.length}
                  <p>{m.finance_ui_gst_nothing_in({ names: namesText(foldedOut, 5) })}</p>
                {/if}
                {#if s.table311.throughEco.taxableValue !== 0}
                  <p class="tabular-nums">
                    {m.finance_gstr3b_t311()}: {amt(s.table311.throughEco.taxableValue)}
                  </p>
                {/if}
              {/snippet}
            </Section>

            <Section title={m.finance_gstr3b_t32()}>
              {#if s.table32.unregistered.length === 0}
                <p class="text-sm text-muted-foreground">{m.finance_gstr3b_t32_none()}</p>
              {:else}
                <DataTable
                  model={inter}
                  label={m.finance_gstr3b_t32()}
                  stickyFirstColumn
                  exportFilename={null}
                />
              {/if}
            </Section>

            <Section title={m.finance_gstr3b_t4()}>
              {#if itcRows.every(zero)}
                <p class="text-sm text-muted-foreground">{m.finance_ui_gst_r3b_no_itc()}</p>
              {:else}
                <DataTable
                  model={itc}
                  label={m.finance_gstr3b_t4()}
                  stickyFirstColumn
                  exportFilename={null}
                />
              {/if}
              {#snippet footnote()}
                {#if foldedItc.length && !itcRows.every(zero)}
                  <p>{m.finance_ui_gst_nothing_in({ names: namesText(foldedItc, 5) })}</p>
                {/if}
                {#if s.outlets.length > 1}
                  {#each s.outlets.filter((o) => o.bills + o.debitNotes + o.transfersIn > 0) as o (o.id)}
                    <p class="tabular-nums">
                      {o.name} · {m.finance_gstr3b_documents({
                        bills: o.bills,
                        notes: o.debitNotes,
                        transfers: o.transfersIn,
                      })}
                    </p>
                  {/each}
                {/if}
              {/snippet}
            </Section>

            <Section title={m.finance_gstr3b_t5()}>
              {#if s.table5.exemptNil.inter === 0 && s.table5.exemptNil.intra === 0}
                <p class="text-sm text-muted-foreground">{m.finance_gstr3b_t32_none()}</p>
              {:else}
                <ul class="divide-y border-y text-sm">
                  <li class="flex min-h-14 items-center justify-between gap-6 py-3">
                    <span class="text-foreground">{m.finance_gstr3b_t5_inter()}</span>
                    <span class="text-foreground tabular-nums">{amt(s.table5.exemptNil.inter)}</span
                    >
                  </li>
                  <li class="flex min-h-14 items-center justify-between gap-6 py-3">
                    <span class="text-foreground">{m.finance_gstr3b_t5_intra()}</span>
                    <span class="text-foreground tabular-nums">{amt(s.table5.exemptNil.intra)}</span
                    >
                  </li>
                </ul>
              {/if}
            </Section>

            <Section title={m.finance_gstr3b_t61()}>
              <DataTable
                model={setOffTable}
                label={m.finance_gstr3b_t61()}
                stickyFirstColumn
                exportFilename={null}
              />
              {#snippet footnote()}
                {#if s.table61.rows.some((r) => r.payable === 0 && r.paidInCash === 0)}
                  <p>
                    {m.finance_ui_gst_nothing_in({
                      names: s.table61.rows
                        .filter((r) => r.payable === 0 && r.paidInCash === 0)
                        .map((r) => headLabel[r.head])
                        .join(', '),
                    })}
                  </p>
                {/if}
                <p class="tabular-nums">
                  {m.finance_gstr3b_t61_left()}:
                  {HEADS.map((h) => `${headLabel[h]} ${amt(s.table61.creditLeft[h])}`).join(' · ')}
                </p>
                <p>{m.finance_gstr3b_footnote({ format: s.format })}</p>
              {/snippet}
            </Section>
          </div>
        {/if}
      {/if}
    {/if}
  </div>
{/if}

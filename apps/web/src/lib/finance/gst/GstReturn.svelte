<script lang="ts">
  import { signedMoney, type GstSummary } from '@ocopus/client-core';
  import {
    Button,
    DataTable,
    Icon,
    Section,
    countColumn,
    createDataTable,
    moneyText,
    renderSnippet,
    textColumn,
    type ColumnDef,
  } from '@ocopus/ui';
  import { DonutChart } from '@ocopus/ui/charts';
  import { minus } from '../format';
  import { shortDate } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The GST return for a period, in the order an accountant files it
   * (finance-brief §5.4): the return ledger (invoices, credit notes, net),
   * rate slabs, the GSTR-1 split by recipient, the HSN / SAC summary and the
   * credit notes. Every figure is the server's (`gst-summary`); nothing is
   * summed here. IGST and cess columns appear only when there is any
   * (FIN-FR-48). UI-4c: every table on the shared `DataTable` (sticky first
   * column; only the table scrolls if the columns truly overflow), the rate
   * slabs as a donut of taxable value with the total in the centre.
   */
  interface Props {
    summary: GstSummary;
    /** Heading level of the section titles (2 on the page, 3 in a sheet). */
    level?: 2 | 3;
    /** A unique prefix for heading ids (two returns can share a page). */
    idPrefix?: string;
  }
  let { summary: s, level = 2, idPrefix = 'gst' }: Props = $props();

  const cur = $derived(s.currency);
  const amt = (n: number) => signedMoney(n, cur);
  const neg = (n: number) => minus(n, cur);
  const short = (n: number) => moneyText(n, cur)?.short ?? '';
  const igst = $derived(s.igstCollected !== 0 || (s.creditNotes.componentTotals.IGST ?? 0) > 0);
  const cess = $derived(s.otherTaxCollected !== 0);
  const cnSplit = (name: string) => s.creditNotes.componentTotals[name] ?? 0;
  const rateFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  const rate = (r: number) => `${rateFormat.format(r)}%`;

  const LIMIT = 10;
  let allHsn = $state(false);
  let allNotes = $state(false);
  let howOpen = $state(false);

  // ── The return ledger ────────────────────────────────────────────────
  type LedgerRow = {
    id: string;
    label: string;
    sub?: string | null;
    n: number | null;
    taxable: string;
    cgst: string;
    sgst: string;
    igst: string;
    cess: string;
    tax: string;
    strong?: boolean;
  };
  const ledgerRows = $derived<LedgerRow[]>([
    {
      id: 'inv',
      label: m.finance_gst_invoices(),
      n: s.orderCount,
      taxable: amt(s.totalTaxableValue),
      cgst: amt(s.cgstCollected),
      sgst: amt(s.sgstCollected),
      igst: amt(s.igstCollected),
      cess: amt(s.otherTaxCollected),
      tax: amt(s.totalTaxCollected),
    },
    {
      id: 'cn',
      label: m.finance_gst_credit_notes(),
      sub: m.finance_ui_gst_refunds(),
      n: s.creditNotes.count,
      taxable: neg(s.creditNotes.taxableValue),
      cgst: neg(cnSplit('CGST')),
      sgst: neg(cnSplit('SGST')),
      igst: neg(cnSplit('IGST')),
      cess: '',
      tax: neg(s.creditNotes.totalTax),
    },
    {
      id: 'net',
      label: m.finance_gst_net(),
      n: null,
      taxable: amt(s.net.taxableValue),
      cgst: amt(s.net.cgst),
      sgst: amt(s.net.sgst),
      igst: amt(s.net.igst),
      cess: amt(s.net.otherTax),
      tax: amt(s.net.totalTax),
      strong: true,
    },
  ]);
  /** A preformatted figure column (signed money, paise kept: the return is filed to the paisa). */
  function text<T>(
    id: string,
    header: string,
    pick: (r: T) => string,
    strong: (r: T) => boolean = () => false,
  ): ColumnDef<T> {
    return {
      id,
      header,
      enableSorting: false,
      meta: { label: header, numeric: true },
      cell: ({ row }) =>
        renderSnippet(figure, { v: pick(row.original), strong: strong(row.original) }),
    };
  }
  const ledger = createDataTable<LedgerRow>({
    get data() {
      return ledgerRows;
    },
    columns: [
      textColumn<LedgerRow>({
        id: 'line',
        header: m.finance_gst_line(),
        value: (r) => r.label,
        sub: (r) => r.sub ?? null,
        primary: true,
      }),
      countColumn<LedgerRow>({ id: 'n', header: m.finance_gst_count(), count: (r) => r.n }),
      ...(
        [
          ['taxable', m.finance_gst_taxable_value(), (r: LedgerRow) => r.taxable],
          ['cgst', 'CGST', (r: LedgerRow) => r.cgst],
          ['sgst', 'SGST', (r: LedgerRow) => r.sgst],
          ['igst', 'IGST', (r: LedgerRow) => r.igst],
          ['cess', m.finance_gst_cess(), (r: LedgerRow) => r.cess],
          ['tax', m.finance_gst_total_tax(), (r: LedgerRow) => r.tax],
        ] as const
      ).map(([id, header, pick]) => text<LedgerRow>(id, header, pick, (r) => !!r.strong)),
    ],
    getRowId: (r) => r.id,
    state: {
      get columnVisibility() {
        return { igst, cess };
      },
    },
  });

  // ── Rate slabs (a donut of taxable value) ────────────────────────────
  const slabs = $derived(
    s.rateSummary.map((r, i) => ({
      id: String(r.rate),
      label: m.finance_gst_rate_label({ rate: rate(r.rate) }),
      value: r.taxableValue,
      display: short(r.taxableValue),
      tone: ((i % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8,
    })),
  );

  // ── GSTR-1 split ─────────────────────────────────────────────────────
  type SupplyRow = {
    id: string;
    label: string;
    hint: string;
    v: GstSummary['supplies']['b2b'];
  };
  const supplies = $derived<SupplyRow[]>([
    {
      id: 'b2b',
      label: m.finance_gst_registered(),
      hint: m.finance_gst_registered_hint(),
      v: s.supplies.b2b,
    },
    {
      id: 'b2cl',
      label: m.finance_gst_b2cl(),
      hint: m.finance_gst_b2cl_hint(),
      v: s.supplies.b2cLarge,
    },
    {
      id: 'b2cs',
      label: m.finance_gst_b2cs(),
      hint: m.finance_gst_b2cs_hint(),
      v: s.supplies.b2cSmall,
    },
  ]);
  const split = createDataTable<SupplyRow>({
    get data() {
      return supplies;
    },
    columns: [
      textColumn<SupplyRow>({
        id: 'who',
        header: m.finance_ui_gst_col_recipient(),
        value: (r) => r.label,
        sub: (r) => r.hint,
        primary: true,
        def: { size: 320 },
      }),
      countColumn<SupplyRow>({
        id: 'n',
        header: m.finance_ui_gst_col_invoices(),
        count: (r) => r.v.invoiceCount,
      }),
      text<SupplyRow>('taxable', m.finance_gst_taxable_value(), (r) =>
        r.v.invoiceCount ? amt(r.v.taxableValue) : '',
      ),
      text<SupplyRow>('tax', m.finance_gst_total_tax(), (r) =>
        r.v.invoiceCount ? amt(r.v.totalTax) : '',
      ),
    ],
    getRowId: (r) => r.id,
  });

  // ── HSN / SAC ────────────────────────────────────────────────────────
  type HsnRow = GstSummary['hsnSummary'][number];
  const hsn = createDataTable<HsnRow>({
    get data() {
      return allHsn ? s.hsnSummary : s.hsnSummary.slice(0, LIMIT);
    },
    columns: [
      textColumn<HsnRow>({
        id: 'code',
        header: 'HSN / SAC',
        value: (r) => (r.hsnCode === 'NA' ? m.finance_gst_not_set() : r.hsnCode),
        sub: (r) => r.description,
        primary: true,
        def: { size: 280 },
      }),
      textColumn<HsnRow>({
        id: 'qty',
        header: m.finance_gst_quantity(),
        value: (r) => String(r.quantity),
        def: { meta: { label: m.finance_gst_quantity(), numeric: true } },
      }),
      textColumn<HsnRow>({
        id: 'rate',
        header: m.finance_gst_rate(),
        value: (r) => rate(r.rate),
        def: { meta: { label: m.finance_gst_rate(), numeric: true } },
      }),
      text<HsnRow>('taxable', m.finance_gst_taxable_value(), (r) => amt(r.taxableValue)),
      text<HsnRow>('tax', m.finance_expense_tax(), (r) => amt(r.totalTax)),
    ],
    getRowId: (r) => `${r.hsnCode}-${r.rate}`,
  });

  // ── Credit notes ─────────────────────────────────────────────────────
  type NoteRow = GstSummary['creditNotes']['notes'][number];
  const notes = createDataTable<NoteRow>({
    get data() {
      return allNotes ? s.creditNotes.notes : s.creditNotes.notes.slice(0, LIMIT);
    },
    columns: [
      textColumn<NoteRow>({
        id: 'note',
        header: m.finance_gst_credit_note(),
        value: (n) => n.creditNoteNumber ?? '—',
        sub: (n) =>
          m.finance_gst_against_refunded({
            invoice: n.invoiceNumber,
            date: shortDate(n.refundDate),
          }),
        primary: true,
        def: { size: 300 },
      }),
      text<NoteRow>('value', m.finance_gst_value(), (r) => neg(r.value)),
      text<NoteRow>('taxable', m.finance_gst_taxable_value(), (r) => neg(r.taxableValue)),
      text<NoteRow>('tax', m.finance_expense_tax(), (r) => neg(r.totalTax)),
    ],
    getRowId: (n) => n.refundId,
  });
</script>

{#snippet figure(x: { v: string; strong: boolean })}
  <span
    class={[
      'block text-sm whitespace-nowrap tabular-nums',
      x.strong ? 'font-semibold text-foreground' : 'font-medium text-foreground',
    ]}
    >{#if x.v}{x.v}{:else}<span aria-hidden="true" class="text-muted-foreground">—</span><span
        class="sr-only">{m.common_none()}</span
      >{/if}</span
  >
{/snippet}

<div class="flex flex-col gap-10">
  <Section title={m.finance_gst_return()} {level} id="{idPrefix}-ledger">
    <DataTable
      model={ledger}
      label={m.finance_gst_ledger_caption()}
      stickyFirstColumn
      exportFilename={null}
    />
  </Section>

  {#if s.rateSummary.length > 0}
    <Section title={m.finance_gst_rate_slabs()} {level} id="{idPrefix}-rates">
      <DonutChart
        label={m.finance_gst_rate_chart()}
        data={slabs}
        scale={{ kind: 'money', currency: cur }}
        centerLabel={m.finance_gst_taxable_value()}
        itemLabel={m.finance_gst_rate()}
      />
    </Section>
  {/if}

  <Section title={m.finance_gst_by_recipient()} {level} id="{idPrefix}-supplies">
    <DataTable
      model={split}
      label={m.finance_gst_by_recipient_aria()}
      stickyFirstColumn
      exportFilename={null}
    />
  </Section>

  {#if s.hsnSummary.length > 0}
    <Section
      title={m.finance_gst_hsn_title()}
      {level}
      id="{idPrefix}-hsn"
      count={s.hsnSummary.length}
    >
      <DataTable
        model={hsn}
        label={m.finance_gst_hsn_caption()}
        stickyFirstColumn
        exportFilename={null}
      />
      {#snippet footnote()}
        {#if s.hsnSummary.length > LIMIT}
          <Button variant="ghost" class="-ml-3" onclick={() => (allHsn = !allHsn)}>
            {allHsn ? m.finance_show_fewer() : m.finance_show_all({ count: s.hsnSummary.length })}
          </Button>
        {/if}
      {/snippet}
    </Section>
  {/if}

  <Section
    title={m.finance_gst_credit_notes()}
    {level}
    id="{idPrefix}-cn"
    count={s.creditNotes.count || undefined}
  >
    {#if s.creditNotes.count === 0}
      <p class="text-sm text-muted-foreground">{m.finance_gst_no_credit_notes()}</p>
    {:else}
      <DataTable
        model={notes}
        label={m.finance_gst_cn_caption()}
        stickyFirstColumn
        exportFilename={null}
      />
    {/if}
    {#snippet footnote()}
      {#if s.creditNotes.notes.length > LIMIT}
        <Button variant="ghost" class="-ml-3" onclick={() => (allNotes = !allNotes)}>
          {allNotes
            ? m.finance_show_fewer()
            : m.finance_show_all({ count: s.creditNotes.notes.length })}
        </Button>
      {/if}
    {/snippet}
  </Section>

  <!-- How this is calculated (FIN-FR-49) -->
  <div class="flex flex-col gap-2 border-t pt-4">
    <Button
      variant="ghost"
      class="-ml-3 self-start"
      aria-expanded={howOpen}
      aria-controls="{idPrefix}-how"
      onclick={() => (howOpen = !howOpen)}
    >
      <Icon name={howOpen ? 'chevron-down' : 'chevron-right'} size={16} />{m.finance_gst_how()}
    </Button>
    {#if howOpen}
      <ul
        id="{idPrefix}-how"
        class="flex max-w-prose list-disc flex-col gap-1.5 pl-5 text-[0.875rem] leading-6 text-muted-foreground"
      >
        <li>{m.finance_gst_how_1()}</li>
        <li>{m.finance_gst_how_2()}</li>
        <li>{m.finance_gst_how_3()}</li>
        <li>{m.finance_gst_how_4()}</li>
        <li>{m.finance_gst_how_5()}</li>
      </ul>
    {/if}
  </div>
</div>

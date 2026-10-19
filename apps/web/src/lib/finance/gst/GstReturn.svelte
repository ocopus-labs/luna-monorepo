<script lang="ts">
  import { signedMoney, type GstSummary } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { BarList } from '@ocopus/ui/charts';
  import { minus } from '../format';
  import { shortDate } from './format';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The GST return for a period, in the order an accountant files it
   * (finance-brief §5.4): the return ledger (invoices, credit notes, net),
   * rate slabs, the GSTR-1 split by recipient, the HSN / SAC summary and the
   * credit notes. Every figure is the server's (`gst-summary`); nothing is
   * summed here. IGST columns appear only when there is IGST (FIN-FR-48).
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
  const igst = $derived(s.igstCollected !== 0 || (s.creditNotes.componentTotals.IGST ?? 0) > 0);
  const cess = $derived(s.otherTaxCollected !== 0);
  const cnSplit = (name: string) => s.creditNotes.componentTotals[name] ?? 0;
  const ledger = $derived([
    {
      id: 'inv',
      label: m.finance_gst_invoices(),
      n: s.orderCount,
      taxable: amt(s.totalTaxableValue),
      tax: amt(s.totalTaxCollected),
      split: `CGST ${amt(s.cgstCollected)} · SGST ${amt(s.sgstCollected)}${igst ? ` · IGST ${amt(s.igstCollected)}` : ''}`,
    },
    {
      id: 'cn',
      label: m.finance_gst_credit_notes(),
      n: s.creditNotes.count,
      taxable: neg(s.creditNotes.taxableValue),
      tax: neg(s.creditNotes.totalTax),
      split: `CGST ${neg(cnSplit('CGST'))} · SGST ${neg(cnSplit('SGST'))}${igst ? ` · IGST ${neg(cnSplit('IGST'))}` : ''}`,
    },
  ]);
  const rateFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 });
  const rate = (r: number) => `${rateFormat.format(r)}%`;

  const LIMIT = 10;
  let allHsn = $state(false);
  let allNotes = $state(false);
  let howOpen = $state(false);
  const hsnRows = $derived(allHsn ? s.hsnSummary : s.hsnSummary.slice(0, LIMIT));
  const noteRows = $derived(allNotes ? s.creditNotes.notes : s.creditNotes.notes.slice(0, LIMIT));

  const supplies = $derived([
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

  const th = 'py-2 pl-4 text-right font-medium first:pl-0 first:text-left';
  const td = 'py-3 pl-4 text-right tabular-nums first:pl-0 first:text-left';
  const h = $derived(level === 2 ? 'h2' : 'h3');
</script>

<div class="flex flex-col gap-10">
  <!-- The return ledger -->
  <section aria-labelledby="{idPrefix}-ledger" class="flex flex-col gap-3">
    <svelte:element
      this={h}
      id="{idPrefix}-ledger"
      class="text-[0.9375rem] font-semibold text-foreground"
      >{m.finance_gst_return()}</svelte:element
    >
    <div class="overflow-x-auto max-md:hidden">
      <table class="w-full border-collapse text-[0.875rem]">
        <caption class="sr-only">{m.finance_gst_ledger_caption()}</caption>
        <thead>
          <tr class="border-b text-[0.75rem] text-muted-foreground">
            <th scope="col" class={th}><span class="sr-only">{m.finance_gst_line()}</span></th>
            <th scope="col" class={th}>{m.finance_gst_count()}</th>
            <th scope="col" class={th}>{m.finance_gst_taxable_value()}</th>
            <!-- i18n-ignore-start -->
            <th scope="col" class={th}>CGST</th>
            <th scope="col" class={th}>SGST</th>
            {#if igst}<th scope="col" class={th}>IGST</th>{/if}
            <!-- i18n-ignore-end -->
            {#if cess}<th scope="col" class={th}>{m.finance_gst_cess()}</th>{/if}
            <th scope="col" class={th}>{m.finance_gst_total_tax()}</th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <tr>
            <th scope="row" class="{td} font-normal text-foreground">{m.finance_gst_invoices()}</th>
            <td class={td}>{s.orderCount}</td>
            <td class={td}>{amt(s.totalTaxableValue)}</td>
            <td class={td}>{amt(s.cgstCollected)}</td>
            <td class={td}>{amt(s.sgstCollected)}</td>
            {#if igst}<td class={td}>{amt(s.igstCollected)}</td>{/if}
            {#if cess}<td class={td}>{amt(s.otherTaxCollected)}</td>{/if}
            <td class={td}>{amt(s.totalTaxCollected)}</td>
          </tr>
          <tr>
            <th scope="row" class="{td} font-normal text-foreground"
              >{m.finance_gst_credit_notes()}
              <span class="text-muted-foreground">{m.finance_gst_refunds_paren()}</span></th
            >
            <td class={td}>{s.creditNotes.count}</td>
            <td class={td}>{neg(s.creditNotes.taxableValue)}</td>
            <td class={td}>{neg(cnSplit('CGST'))}</td>
            <td class={td}>{neg(cnSplit('SGST'))}</td>
            {#if igst}<td class={td}>{neg(cnSplit('IGST'))}</td>{/if}
            {#if cess}<td class={td}
                ><span aria-hidden="true">—</span><span class="sr-only">{m.common_none()}</span></td
              >{/if}
            <td class={td}>{neg(s.creditNotes.totalTax)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="border-t-2 border-foreground/70 font-semibold text-foreground">
            <th scope="row" class={td}>{m.finance_gst_net()}</th>
            <td class={td}></td>
            <td class={td}>{amt(s.net.taxableValue)}</td>
            <td class={td}>{amt(s.net.cgst)}</td>
            <td class={td}>{amt(s.net.sgst)}</td>
            {#if igst}<td class={td}>{amt(s.net.igst)}</td>{/if}
            {#if cess}<td class={td}>{amt(s.net.otherTax)}</td>{/if}
            <td class={td}>{amt(s.net.totalTax)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
    <!-- Narrow: one row per line, the split under it. -->
    <ul
      class="divide-y border-y text-[0.875rem] md:hidden"
      aria-label={m.finance_gst_ledger_caption()}
    >
      {#each ledger as row (row.id)}
        <li class="flex flex-col gap-1 py-3">
          <div class="flex items-baseline justify-between gap-3">
            <span class="text-foreground"
              >{row.label} <span class="text-muted-foreground tabular-nums">· {row.n}</span></span
            >
            <span class="font-medium text-foreground tabular-nums">{row.tax}</span>
          </div>
          <div class="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
            <span>{m.finance_gst_taxable_amount({ amount: row.taxable })}</span><span
              >{row.split}</span
            >
          </div>
        </li>
      {/each}
      <li class="flex flex-col gap-1 border-t-2 border-foreground/70 py-3">
        <div class="flex items-baseline justify-between gap-3 font-semibold text-foreground">
          <span>{m.finance_gst_net()}</span><span class="tabular-nums">{amt(s.net.totalTax)}</span>
        </div>
        <div class="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
          <span>{m.finance_gst_taxable_amount({ amount: amt(s.net.taxableValue) })}</span>
          <span
            >{`CGST ${amt(s.net.cgst)} · SGST ${amt(s.net.sgst)}`}{igst
              ? ` · IGST ${amt(s.net.igst)}`
              : ''}{cess
              ? ` · ${m.finance_gst_cess_amount({ amount: amt(s.net.otherTax) })}`
              : ''}</span
          >
        </div>
      </li>
    </ul>
  </section>

  <!-- Rate slabs -->
  {#if s.rateSummary.length > 0}
    <section aria-labelledby="{idPrefix}-rates" class="flex flex-col gap-3">
      <svelte:element
        this={h}
        id="{idPrefix}-rates"
        class="text-[0.9375rem] font-semibold text-foreground"
        >{m.finance_gst_rate_slabs()}</svelte:element
      >
      <BarList
        label={m.finance_gst_rate_chart()}
        total={s.totalTaxableValue}
        items={s.rateSummary.map((r, i) => ({
          id: String(r.rate),
          label: m.finance_gst_rate_label({ rate: rate(r.rate) }),
          value: r.taxableValue,
          display: amt(r.taxableValue),
          tone: ((i % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8,
          hint: m.finance_gst_count_tax({
            count: m.finance_gst_invoice_count({ count: r.invoiceCount }),
            amount: amt(r.totalTax),
          }),
        }))}
      />
    </section>
  {/if}

  <!-- GSTR-1 split -->
  <section aria-labelledby="{idPrefix}-supplies" class="flex flex-col gap-3">
    <svelte:element
      this={h}
      id="{idPrefix}-supplies"
      class="text-[0.9375rem] font-semibold text-foreground"
      >{m.finance_gst_by_recipient()}</svelte:element
    >
    <ul class="divide-y border-y text-[0.875rem]" aria-label={m.finance_gst_by_recipient_aria()}>
      {#each supplies as row (row.id)}
        <li class="flex items-baseline justify-between gap-4 py-3">
          <span class="flex min-w-0 flex-col">
            <span class="text-foreground">{row.label}</span>
            <span class="text-xs text-muted-foreground">{row.hint}</span>
          </span>
          <span class="flex shrink-0 flex-col items-end tabular-nums">
            <span class="font-medium text-foreground">{amt(row.v.taxableValue)}</span>
            <span class="text-xs text-muted-foreground"
              >{m.finance_gst_count_tax({
                count: m.finance_gst_invoice_count({ count: row.v.invoiceCount }),
                amount: amt(row.v.totalTax),
              })}</span
            >
          </span>
        </li>
      {/each}
    </ul>
  </section>

  <!-- HSN / SAC -->
  {#if s.hsnSummary.length > 0}
    <section aria-labelledby="{idPrefix}-hsn" class="flex flex-col gap-3">
      <svelte:element
        this={h}
        id="{idPrefix}-hsn"
        class="text-[0.9375rem] font-semibold text-foreground"
        >{m.finance_gst_hsn_title()}</svelte:element
      >
      <div class="overflow-x-auto max-md:hidden">
        <table class="w-full border-collapse text-[0.875rem]">
          <caption class="sr-only">{m.finance_gst_hsn_caption()}</caption>
          <thead>
            <tr class="border-b text-[0.75rem] text-muted-foreground">
              <!-- i18n-ignore-start -->
              <th scope="col" class={th}>HSN / SAC</th>
              <!-- i18n-ignore-end -->
              <th scope="col" class="{th} text-left!">{m.finance_form_description()}</th>
              <th scope="col" class={th}>{m.finance_gst_quantity()}</th>
              <th scope="col" class={th}>{m.finance_gst_rate()}</th>
              <th scope="col" class={th}>{m.finance_gst_taxable_value()}</th>
              <th scope="col" class={th}>{m.finance_expense_tax()}</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            {#each hsnRows as row (`${row.hsnCode}-${row.rate}`)}
              <tr>
                <th scope="row" class="{td} font-normal text-foreground"
                  >{row.hsnCode === 'NA' ? m.finance_gst_not_set() : row.hsnCode}</th
                >
                <td class="{td} text-left! text-muted-foreground">{row.description}</td>
                <td class={td}>{row.quantity}</td>
                <td class={td}>{rate(row.rate)}</td>
                <td class={td}>{amt(row.taxableValue)}</td>
                <td class={td}>{amt(row.totalTax)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <ul
        class="divide-y border-y text-[0.875rem] md:hidden"
        aria-label={m.finance_gst_hsn_caption()}
      >
        {#each hsnRows as row (`${row.hsnCode}-${row.rate}`)}
          <li class="flex items-baseline justify-between gap-4 py-3">
            <span class="flex min-w-0 flex-col">
              <span class="text-foreground tabular-nums"
                >{row.hsnCode === 'NA' ? m.finance_gst_hsn_not_set() : row.hsnCode} · {rate(
                  row.rate,
                )}</span
              >
              <span class="truncate text-xs text-muted-foreground"
                >{m.finance_gst_desc_qty({ description: row.description, qty: row.quantity })}</span
              >
            </span>
            <span class="flex shrink-0 flex-col items-end tabular-nums">
              <span class="font-medium text-foreground">{amt(row.taxableValue)}</span>
              <span class="text-xs text-muted-foreground"
                >{m.finance_gst_tax_amount({ amount: amt(row.totalTax) })}</span
              >
            </span>
          </li>
        {/each}
      </ul>
      {#if s.hsnSummary.length > LIMIT}
        <Button variant="ghost" class="self-start" onclick={() => (allHsn = !allHsn)}>
          {allHsn ? m.finance_show_fewer() : m.finance_show_all({ count: s.hsnSummary.length })}
        </Button>
      {/if}
    </section>
  {/if}

  <!-- Credit notes -->
  <section aria-labelledby="{idPrefix}-cn" class="flex flex-col gap-3">
    <svelte:element
      this={h}
      id="{idPrefix}-cn"
      class="text-[0.9375rem] font-semibold text-foreground"
      >{m.finance_gst_credit_notes()}</svelte:element
    >
    {#if s.creditNotes.count === 0}
      <p class="border-y py-3 text-[0.875rem] text-muted-foreground">
        {m.finance_gst_no_credit_notes()}
      </p>
    {:else}
      <div class="overflow-x-auto max-md:hidden">
        <table class="w-full border-collapse text-[0.875rem]">
          <caption class="sr-only">{m.finance_gst_cn_caption()}</caption>
          <thead>
            <tr class="border-b text-[0.75rem] text-muted-foreground">
              <th scope="col" class={th}>{m.finance_col_date()}</th>
              <th scope="col" class="{th} text-left!">{m.finance_gst_credit_note()}</th>
              <th scope="col" class="{th} text-left!">{m.finance_gst_against_invoice()}</th>
              <th scope="col" class={th}>{m.finance_gst_value()}</th>
              <th scope="col" class={th}>{m.finance_gst_taxable_value()}</th>
              <th scope="col" class={th}>{m.finance_expense_tax()}</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            {#each noteRows as n (n.refundId)}
              <tr>
                <th scope="row" class="{td} font-normal text-foreground"
                  >{shortDate(n.refundDate)}</th
                >
                <td class="{td} text-left! text-foreground">{n.creditNoteNumber ?? '—'}</td>
                <td class="{td} text-left! text-foreground">{n.invoiceNumber}</td>
                <td class={td}>{neg(n.value)}</td>
                <td class={td}>{neg(n.taxableValue)}</td>
                <td class={td}>{neg(n.totalTax)}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      <ul
        class="divide-y border-y text-[0.875rem] md:hidden"
        aria-label={m.finance_gst_credit_notes()}
      >
        {#each noteRows as n (n.refundId)}
          <li class="flex items-baseline justify-between gap-4 py-3">
            <span class="flex min-w-0 flex-col">
              <span class="truncate text-foreground tabular-nums">{n.creditNoteNumber ?? '—'}</span>
              <span class="text-xs text-muted-foreground"
                >{m.finance_gst_against_refunded({
                  invoice: n.invoiceNumber,
                  date: shortDate(n.refundDate),
                })}</span
              >
            </span>
            <span class="flex shrink-0 flex-col items-end tabular-nums">
              <span class="font-medium text-foreground">{neg(n.value)}</span>
              <span class="text-xs text-muted-foreground"
                >{m.finance_gst_tax_amount({ amount: neg(n.totalTax) })}</span
              >
            </span>
          </li>
        {/each}
      </ul>
      {#if s.creditNotes.notes.length > LIMIT}
        <Button variant="ghost" class="self-start" onclick={() => (allNotes = !allNotes)}>
          {allNotes
            ? m.finance_show_fewer()
            : m.finance_show_all({ count: s.creditNotes.notes.length })}
        </Button>
      {/if}
    {/if}
  </section>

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

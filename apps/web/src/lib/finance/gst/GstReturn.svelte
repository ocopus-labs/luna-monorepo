<script lang="ts">
  import { signedMoney, type GstSummary } from '@ocopus/client-core';
  import { Button, Icon } from '@ocopus/ui';
  import { BarList } from '@ocopus/ui/charts';
  import { minus } from '../format';
  import { shortDate } from './format';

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
      label: 'Invoices',
      n: s.orderCount,
      taxable: amt(s.totalTaxableValue),
      tax: amt(s.totalTaxCollected),
      split: `CGST ${amt(s.cgstCollected)} · SGST ${amt(s.sgstCollected)}${igst ? ` · IGST ${amt(s.igstCollected)}` : ''}`,
    },
    {
      id: 'cn',
      label: 'Credit notes',
      n: s.creditNotes.count,
      taxable: neg(s.creditNotes.taxableValue),
      tax: neg(s.creditNotes.totalTax),
      split: `CGST ${neg(cnSplit('CGST'))} · SGST ${neg(cnSplit('SGST'))}${igst ? ` · IGST ${neg(cnSplit('IGST'))}` : ''}`,
    },
  ]);
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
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
      label: 'Registered buyers (B2B)',
      hint: 'Invoices to a buyer with a GSTIN',
      v: s.supplies.b2b,
    },
    {
      id: 'b2cl',
      label: 'Unregistered, large (B2CL)',
      hint: 'Inter-state, above ₹1 lakh',
      v: s.supplies.b2cLarge,
    },
    {
      id: 'b2cs',
      label: 'Unregistered (B2CS)',
      hint: 'Everything else, in aggregate',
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
      class="text-[0.9375rem] font-semibold text-foreground">Return</svelte:element
    >
    <div class="overflow-x-auto max-md:hidden">
      <table class="w-full border-collapse text-[0.875rem]">
        <caption class="sr-only">Invoices, credit notes and net tax</caption>
        <thead>
          <tr class="border-b text-[0.75rem] text-muted-foreground">
            <th scope="col" class={th}><span class="sr-only">Line</span></th>
            <th scope="col" class={th}>Count</th>
            <th scope="col" class={th}>Taxable value</th>
            <th scope="col" class={th}>CGST</th>
            <th scope="col" class={th}>SGST</th>
            {#if igst}<th scope="col" class={th}>IGST</th>{/if}
            {#if cess}<th scope="col" class={th}>Cess</th>{/if}
            <th scope="col" class={th}>Total tax</th>
          </tr>
        </thead>
        <tbody class="divide-y">
          <tr>
            <th scope="row" class="{td} font-normal text-foreground">Invoices</th>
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
              >Credit notes <span class="text-muted-foreground">(refunds)</span></th
            >
            <td class={td}>{s.creditNotes.count}</td>
            <td class={td}>{neg(s.creditNotes.taxableValue)}</td>
            <td class={td}>{neg(cnSplit('CGST'))}</td>
            <td class={td}>{neg(cnSplit('SGST'))}</td>
            {#if igst}<td class={td}>{neg(cnSplit('IGST'))}</td>{/if}
            {#if cess}<td class={td}
                ><span aria-hidden="true">—</span><span class="sr-only">None</span></td
              >{/if}
            <td class={td}>{neg(s.creditNotes.totalTax)}</td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="border-t-2 border-foreground/70 font-semibold text-foreground">
            <th scope="row" class={td}>Net</th>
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
      aria-label="Invoices, credit notes and net tax"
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
            <span>Taxable {row.taxable}</span><span>{row.split}</span>
          </div>
        </li>
      {/each}
      <li class="flex flex-col gap-1 border-t-2 border-foreground/70 py-3">
        <div class="flex items-baseline justify-between gap-3 font-semibold text-foreground">
          <span>Net</span><span class="tabular-nums">{amt(s.net.totalTax)}</span>
        </div>
        <div class="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
          <span>Taxable {amt(s.net.taxableValue)}</span>
          <span
            >CGST {amt(s.net.cgst)} · SGST {amt(s.net.sgst)}{igst
              ? ` · IGST ${amt(s.net.igst)}`
              : ''}{cess ? ` · Cess ${amt(s.net.otherTax)}` : ''}</span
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
        class="text-[0.9375rem] font-semibold text-foreground">Rate slabs</svelte:element
      >
      <BarList
        label="Taxable value by GST rate"
        total={s.totalTaxableValue}
        items={s.rateSummary.map((r, i) => ({
          id: String(r.rate),
          label: `${rate(r.rate)} GST`,
          value: r.taxableValue,
          display: amt(r.taxableValue),
          tone: ((i % 8) + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8,
          hint: `${count(r.invoiceCount, 'invoice', 'invoices')} · tax ${amt(r.totalTax)}`,
        }))}
      />
    </section>
  {/if}

  <!-- GSTR-1 split -->
  <section aria-labelledby="{idPrefix}-supplies" class="flex flex-col gap-3">
    <svelte:element
      this={h}
      id="{idPrefix}-supplies"
      class="text-[0.9375rem] font-semibold text-foreground">By recipient</svelte:element
    >
    <ul class="divide-y border-y text-[0.875rem]" aria-label="Outward supplies by recipient">
      {#each supplies as row (row.id)}
        <li class="flex items-baseline justify-between gap-4 py-3">
          <span class="flex min-w-0 flex-col">
            <span class="text-foreground">{row.label}</span>
            <span class="text-xs text-muted-foreground">{row.hint}</span>
          </span>
          <span class="flex shrink-0 flex-col items-end tabular-nums">
            <span class="font-medium text-foreground">{amt(row.v.taxableValue)}</span>
            <span class="text-xs text-muted-foreground"
              >{count(row.v.invoiceCount, 'invoice', 'invoices')} · tax {amt(row.v.totalTax)}</span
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
        class="text-[0.9375rem] font-semibold text-foreground">HSN / SAC summary</svelte:element
      >
      <div class="overflow-x-auto max-md:hidden">
        <table class="w-full border-collapse text-[0.875rem]">
          <caption class="sr-only">HSN and SAC summary</caption>
          <thead>
            <tr class="border-b text-[0.75rem] text-muted-foreground">
              <th scope="col" class={th}>HSN / SAC</th>
              <th scope="col" class="{th} text-left!">Description</th>
              <th scope="col" class={th}>Quantity</th>
              <th scope="col" class={th}>Rate</th>
              <th scope="col" class={th}>Taxable value</th>
              <th scope="col" class={th}>Tax</th>
            </tr>
          </thead>
          <tbody class="divide-y">
            {#each hsnRows as row (`${row.hsnCode}-${row.rate}`)}
              <tr>
                <th scope="row" class="{td} font-normal text-foreground"
                  >{row.hsnCode === 'NA' ? 'Not set' : row.hsnCode}</th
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
      <ul class="divide-y border-y text-[0.875rem] md:hidden" aria-label="HSN and SAC summary">
        {#each hsnRows as row (`${row.hsnCode}-${row.rate}`)}
          <li class="flex items-baseline justify-between gap-4 py-3">
            <span class="flex min-w-0 flex-col">
              <span class="text-foreground tabular-nums"
                >{row.hsnCode === 'NA' ? 'HSN not set' : row.hsnCode} · {rate(row.rate)}</span
              >
              <span class="truncate text-xs text-muted-foreground"
                >{row.description} · qty {row.quantity}</span
              >
            </span>
            <span class="flex shrink-0 flex-col items-end tabular-nums">
              <span class="font-medium text-foreground">{amt(row.taxableValue)}</span>
              <span class="text-xs text-muted-foreground">tax {amt(row.totalTax)}</span>
            </span>
          </li>
        {/each}
      </ul>
      {#if s.hsnSummary.length > LIMIT}
        <Button variant="ghost" class="self-start" onclick={() => (allHsn = !allHsn)}>
          {allHsn ? 'Show fewer' : `Show all ${s.hsnSummary.length}`}
        </Button>
      {/if}
    </section>
  {/if}

  <!-- Credit notes -->
  <section aria-labelledby="{idPrefix}-cn" class="flex flex-col gap-3">
    <svelte:element
      this={h}
      id="{idPrefix}-cn"
      class="text-[0.9375rem] font-semibold text-foreground">Credit notes</svelte:element
    >
    {#if s.creditNotes.count === 0}
      <p class="border-y py-3 text-[0.875rem] text-muted-foreground">
        No refunds in this period, so no credit notes.
      </p>
    {:else}
      <div class="overflow-x-auto max-md:hidden">
        <table class="w-full border-collapse text-[0.875rem]">
          <caption class="sr-only">Credit notes, dated when refunded</caption>
          <thead>
            <tr class="border-b text-[0.75rem] text-muted-foreground">
              <th scope="col" class={th}>Date</th>
              <th scope="col" class="{th} text-left!">Credit note</th>
              <th scope="col" class="{th} text-left!">Against invoice</th>
              <th scope="col" class={th}>Value</th>
              <th scope="col" class={th}>Taxable value</th>
              <th scope="col" class={th}>Tax</th>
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
      <ul class="divide-y border-y text-[0.875rem] md:hidden" aria-label="Credit notes">
        {#each noteRows as n (n.refundId)}
          <li class="flex items-baseline justify-between gap-4 py-3">
            <span class="flex min-w-0 flex-col">
              <span class="truncate text-foreground tabular-nums"
                >{n.creditNoteNumber ?? '—'}</span
              >
              <span class="text-xs text-muted-foreground"
                >Against {n.invoiceNumber} · refunded {shortDate(n.refundDate)}</span
              >
            </span>
            <span class="flex shrink-0 flex-col items-end tabular-nums">
              <span class="font-medium text-foreground">{neg(n.value)}</span>
              <span class="text-xs text-muted-foreground">tax {neg(n.totalTax)}</span>
            </span>
          </li>
        {/each}
      </ul>
      {#if s.creditNotes.notes.length > LIMIT}
        <Button variant="ghost" class="self-start" onclick={() => (allNotes = !allNotes)}>
          {allNotes ? 'Show fewer' : `Show all ${s.creditNotes.notes.length}`}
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
      <Icon name={howOpen ? 'chevron-down' : 'chevron-right'} size={16} />How this is calculated
    </Button>
    {#if howOpen}
      <ul
        id="{idPrefix}-how"
        class="flex max-w-prose list-disc flex-col gap-1.5 pl-5 text-[0.875rem] leading-6 text-muted-foreground"
      >
        <li>
          Invoices are orders that were paid in full, dated by when they were fully paid, at invoice
          value, refunded later or not.
        </li>
        <li>
          Refunds are credit notes dated by when the money went back, so a September sale refunded
          in October reduces October.
        </li>
        <li>
          Each refund against a tax invoice gets its own credit-note number from a separate series
          (ending /C000001, /C000002…), in the financial year of the refund date. Refunds recorded
          before numbering started show a dash.
        </li>
        <li>
          Tax is on the value after discount, with the service charge included. Each item is taxed
          at its own rate.
        </li>
        <li>
          Supplies within your state are taxed as CGST plus SGST; IGST appears only for inter-state
          supplies.
        </li>
      </ul>
    {/if}
  </div>
</div>

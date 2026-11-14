<script lang="ts">
  import {
    callNumber,
    formatDateTime,
    formatPoints,
    percent,
    receiptCustomerLine,
    receiptDueDate,
    receiptFssaiLine,
    receiptInvoiceDates,
    type PosReceipt,
  } from '@ocopus/client-core';
  import {
    isOnAccountMethod,
    printedPaymentMethod,
    taxRuleInvoiceNote,
  } from '@ocopus/domain/browser';
  import { Img } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { ORDER_TYPE_LABELS } from './access';
  import Code128Bars from './Code128Bars.svelte';
  import { money } from './money';

  /**
   * The 80 mm receipt (POS-FR-49), from `GET …/orders/:id/receipt`: every
   * line as stored, the GSTIN, the server's GST lines and every payment.
   * The same markup is shown in the receipt sheet and sent to the printer.
   */
  let {
    receipt,
    timezone,
    ref = $bindable(null),
  }: { receipt: PosReceipt; timezone: string; ref?: HTMLElement | null } = $props();

  const m = (minor: bigint) => money(minor, receipt.currency);
  // QA-F1 (RCP-2): the tender's printed word, never the stored code.
  const method = (code: string) => printedPaymentMethod(code);
  // QA-F1 (RCP-1): the whole bill is the GST document; a split share isn't.
  const title = $derived(
    receipt.splitOf
      ? null
      : receipt.documentKind === 'tax_invoice'
        ? 'Tax invoice'
        : receipt.documentKind === 'bill_of_supply'
          ? 'Bill of supply'
          : null,
  );
  const taxInvoice = $derived(!receipt.splitOf && receipt.documentKind === 'tax_invoice');
  const gstSummary = $derived(taxInvoice ? (receipt.gstSummary ?? []) : []);
  // CQ-6A: a slab-rated line says why: "GST 18% (price above ₹2,500)".
  const rateText = (rate: number, rule: string | undefined) => {
    const note = taxRuleInvoiceNote(rule);
    return `GST ${percent(rate)}${note ? ` (${note})` : ''}`;
  };
  const taxLine = (hsn: string | undefined, rate: number | undefined, rule?: string) =>
    [hsn ? `HSN ${hsn}` : null, rate !== undefined ? rateText(rate, rule) : null]
      .filter(Boolean)
      .join(' · ');
  const invoiceDates = $derived(receiptInvoiceDates(receipt, timezone));
  const payments = $derived(
    receipt.payments.filter((p) => p.status === 'completed' || p.status === 'partially_refunded'),
  );
</script>

<!-- The printed bill stays English (decision D1; printing is i18n PR 3), on screen too, so the preview matches the paper. -->
<!-- i18n-ignore-start -->
<article
  bind:this={ref}
  class="mx-auto flex w-full max-w-[20rem] flex-col gap-3 text-sm"
  data-receipt
  aria-label="Receipt"
>
  <header class="flex flex-col items-center gap-0.5 text-center">
    {#if receipt.business.logo}
      <!-- Grayscale: most receipt printers are thermal, one ink. -->
      <!-- The print preset (grey PNG); a failed logo is simply left out. -->
      <Img
        image={cloudImage(receipt.business.logo, 'print')}
        loading="eager"
        class="mb-1.5 size-14 rounded-lg object-cover grayscale"
      />
    {/if}
    <p class="text-base font-semibold text-foreground">{receipt.business.name}</p>
    {#if receipt.business.address}<p class="text-xs text-muted-foreground">
        {receipt.business.address}
      </p>{/if}
    {#if receipt.business.gstin}<p class="text-xs text-muted-foreground">
        GSTIN {receipt.business.gstin}
      </p>{/if}
    {#if receipt.business.fssai}
      <!-- CQ-16: FSSAI order of 8 June 2021, on every food bill (a split share too). -->
      <p class="text-xs text-muted-foreground tabular-nums" data-receipt-fssai>
        {receiptFssaiLine(receipt.business.fssai)}
      </p>
    {/if}
    {#if title}
      <p
        class="pt-1 text-xs font-semibold tracking-wide text-foreground uppercase"
        data-receipt-title
      >
        {title}
      </p>
    {/if}
    <p class="pt-2 text-lg font-semibold text-foreground tabular-nums">
      Order {callNumber(receipt)}
    </p>
    {#if receipt.appOrder}<p class="text-sm font-semibold text-foreground">
        {receipt.appOrder}
      </p>{/if}
    <p class="text-xs text-muted-foreground">
      {receipt.invoiceNumber ? `Invoice ${receipt.invoiceNumber} · ` : ''}{receipt.orderNumber} ·
      {ORDER_TYPE_LABELS[receipt.orderType as keyof typeof ORDER_TYPE_LABELS] ??
        receipt.orderType}{receipt.tableNumber ? ` · Table ${receipt.tableNumber}` : ''}
    </p>
    <p class="text-xs text-muted-foreground">
      {formatDateTime(receipt.createdAt, { timeZone: timezone })}
    </p>
    {#if receipt.customer}
      <!-- CQ-16: the customer's name and the last four phone digits, never the number. -->
      <p class="text-xs text-muted-foreground" data-receipt-customer>
        {receiptCustomerLine({
          name: receipt.customer.name,
          ...(receipt.customer.phoneLast4 ? { phoneLast4: receipt.customer.phoneLast4 } : {}),
        })}
      </p>
    {/if}
    {#if receipt.salespeople?.length}
      <!-- RX-20 / CQ-16: who sold it, as the printed bill says. -->
      <p class="text-xs text-muted-foreground" data-receipt-salesperson>
        Salesperson: {receipt.salespeople.join(', ')}
      </p>
    {/if}
    {#if receipt.splitOf}
      <!-- QA P2-1: one guest's share of a split bill; the tax invoice is the whole bill. -->
      <p class="pt-1 text-sm font-semibold text-foreground" data-receipt-split>
        Split bill · {receipt.splitOf.mode === 'equal'
          ? `share ${receipt.splitOf.part} of ${receipt.splitOf.parts ?? receipt.splitOf.part}`
          : `by item, part ${receipt.splitOf.part}`}
      </p>
      <p class="text-xs text-muted-foreground">
        Bill total {m(receipt.splitOf.billTotalMinor)}
      </p>
    {/if}
    {#if invoiceDates}
      <!-- OFF-05a: a sale taken offline is invoiced at sync; its capture day is the date of supply. -->
      <p class="text-xs text-muted-foreground" data-invoice-dates>
        Invoice date {invoiceDates.invoiceDate}{invoiceDates.supplyDate
          ? ` · Date of supply ${invoiceDates.supplyDate}`
          : ''}
      </p>
    {/if}
  </header>
  <ul class="flex flex-col gap-2 border-y border-dashed py-3">
    {#each receipt.lines as line, i (i)}
      <li class="flex flex-col">
        <div class="flex justify-between gap-3">
          <span class="text-foreground">{line.quantity} × {line.name}</span>
          <span class="text-foreground tabular-nums">{m(line.totalMinor)}</span>
        </div>
        {#if line.details.length}<span class="text-xs text-muted-foreground"
            >{line.details.join(', ')}</span
          >{/if}
        {#if line.quantity > 1}<span class="text-xs text-muted-foreground tabular-nums"
            >{m(line.unitMinor)} each</span
          >{/if}
        {#if line.mrpMinor && line.mrpMinor > line.unitMinor}
          <!-- CQ-16: the MRP kept at the sale, above what was charged. -->
          <span class="text-xs text-muted-foreground tabular-nums" data-receipt-mrp
            >MRP {m(line.mrpMinor)}</span
          >
        {/if}
        {#if line.promotionMinor && line.promotionMinor > 0n}
          <!-- RX-21: the scheme on the line; the subtotal is net of it. -->
          <div class="flex justify-between gap-3 text-xs text-muted-foreground">
            <span>{line.promotionName || 'Offer'}</span>
            <span class="tabular-nums">−{m(line.promotionMinor)}</span>
          </div>
        {/if}
        {#if line.lineDiscountMinor && line.lineDiscountMinor > 0n}
          <!-- QA-F1 (RCP-4): the line's own discount; the subtotal is net of it. -->
          <div
            class="flex justify-between gap-3 text-xs text-muted-foreground"
            data-receipt-line-discount
          >
            <span>Line discount</span>
            <span class="tabular-nums">−{m(line.lineDiscountMinor)}</span>
          </div>
        {/if}
        {#if taxInvoice && (line.hsn || line.taxRate !== undefined)}
          <!-- QA-F1 (RCP-1, CGST Rule 46): HSN/SAC and the GST rate charged. -->
          <span class="text-xs text-muted-foreground tabular-nums" data-receipt-hsn
            >{taxLine(line.hsn, line.taxRate, line.taxRule)}</span
          >
        {/if}
      </li>
    {/each}
  </ul>
  <dl class="flex flex-col gap-1">
    <div class="flex justify-between">
      <dt class="text-muted-foreground">Subtotal</dt>
      <dd class="tabular-nums">{m(receipt.subtotalMinor)}</dd>
    </div>
    {#each receipt.discounts as d, i (i)}
      <div class="flex justify-between">
        <dt class="text-muted-foreground">{d.label}</dt>
        <dd class="tabular-nums">−{m(d.amountMinor)}</dd>
      </div>
    {/each}
    {#if receipt.pointsDiscountMinor > 0n}
      <!-- Points are their own line, after the coupon or discount (D6). -->
      <div class="flex justify-between" data-receipt-points>
        <dt class="text-muted-foreground">
          Points redeemed{receipt.pointsRedeemed > 0
            ? ` (${formatPoints(receipt.pointsRedeemed, { locale: 'en-IN' })})`
            : ''}
        </dt>
        <dd class="tabular-nums">−{m(receipt.pointsDiscountMinor)}</dd>
      </div>
    {/if}
    {#if receipt.serviceChargeMinor > 0n}
      <div class="flex justify-between">
        <dt class="text-muted-foreground">Service charge</dt>
        <dd class="tabular-nums">{m(receipt.serviceChargeMinor)}</dd>
      </div>
    {/if}
    {#if receipt.taxInclusive && !receipt.taxNote}
      <!-- TAX-2: prices include GST; only GST on tax-exclusive lines is added here. -->
      {#if receipt.taxInclusive.taxAddedMinor > 0n}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">GST added</dt>
          <dd class="tabular-nums">{m(receipt.taxInclusive.taxAddedMinor)}</dd>
        </div>
      {/if}
    {:else}
      {#each receipt.taxLines as t (t.label)}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{t.label}</dt>
          <dd class="tabular-nums">{m(t.amountMinor)}</dd>
        </div>
      {/each}
    {/if}
    {#if receipt.taxNote}
      <!-- AG-03, s.9(5): placeholder wording, CA to confirm. -->
      <div class="flex justify-between gap-3 text-xs text-muted-foreground" data-receipt-tax-note>
        <dt>{receipt.taxNote}</dt>
        <dd class="shrink-0">No GST</dd>
      </div>
    {/if}
    <div class="mt-1 flex justify-between border-t border-dashed pt-2 text-base font-bold">
      <dt>Total</dt>
      <dd class="tabular-nums" data-receipt-total>{m(receipt.totalMinor)}</dd>
    </div>
    {#if receipt.youSavedMinor && receipt.youSavedMinor > 0n && !receipt.splitOf}
      <!-- CQ-16 (retail): what the MRPs saved. -->
      <div class="flex justify-between font-semibold" data-receipt-saved>
        <dt>You saved</dt>
        <dd class="tabular-nums">{m(receipt.youSavedMinor)}</dd>
      </div>
    {/if}
  </dl>
  {#if gstSummary.length && !receipt.taxNote}
    <!-- QA-F1 (RCP-1, CGST Rule 46): taxable value and each head's rate and amount, per rate. -->
    <dl class="flex flex-col gap-1 border-t border-dashed pt-3 text-xs" data-receipt-gst-summary>
      <div class="text-muted-foreground">
        {receipt.taxInclusive ? 'Prices include GST' : 'GST summary'}
      </div>
      {#each gstSummary as g (g.rate)}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">Taxable @ {percent(g.rate)}</dt>
          <dd class="tabular-nums">{m(g.taxableValueMinor)}</dd>
        </div>
        {#each g.components as c (c.name)}
          <div class="flex justify-between pl-3">
            <dt class="text-muted-foreground">{c.name} {percent(c.rate)}</dt>
            <dd class="tabular-nums">{m(c.amountMinor)}</dd>
          </div>
        {/each}
      {/each}
    </dl>
  {:else if receipt.taxInclusive && !receipt.taxNote}
    <!-- TAX-2: the GST inside the prices (CGST Rule 46: taxable value, then each head). -->
    <dl class="flex flex-col gap-1 border-t border-dashed pt-3 text-xs" data-receipt-tax-inclusive>
      <div class="text-muted-foreground">Prices include GST</div>
      <div class="flex justify-between">
        <dt class="text-muted-foreground">Taxable value</dt>
        <dd class="tabular-nums">{m(receipt.taxInclusive.taxableValueMinor)}</dd>
      </div>
      {#each receipt.taxLines as t (t.label)}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">{t.label}</dt>
          <dd class="tabular-nums">{m(t.amountMinor)}</dd>
        </div>
      {/each}
    </dl>
  {/if}
  {#if payments.length}
    <dl class="flex flex-col gap-1 border-t border-dashed pt-3">
      {#each payments as p (p.id)}
        <div class="flex justify-between">
          <dt class="text-muted-foreground">
            {isOnAccountMethod(p.method)
              ? method(p.method)
              : `Paid by ${method(p.method)}`}{p.reference ? ` · ${p.reference}` : ''}
          </dt>
          <dd class="tabular-nums">{m(p.amountMinor)}</dd>
        </div>
        {#if p.storedValue}
          <div class="flex justify-between text-xs" data-receipt-stored-value>
            <dt class="text-muted-foreground">
              {p.storedValue.voucherNumber
                ? `Voucher ${p.storedValue.voucherNumber}, left`
                : 'Store credit left'}
            </dt>
            <dd class="tabular-nums">{m(p.storedValue.leftMinor)}</dd>
          </div>
        {/if}
        {#if p.method === 'cash' && p.cashReceivedMinor !== null && p.cashReceivedMinor > p.amountMinor}
          <div class="flex justify-between text-xs">
            <dt class="text-muted-foreground">Cash {m(p.cashReceivedMinor)}, change</dt>
            <dd class="tabular-nums">{m(p.changeMinor ?? 0n)}</dd>
          </div>
        {/if}
        {#if p.tipMinor && p.tipMinor > 0n}
          <div class="flex justify-between text-xs">
            <dt class="text-muted-foreground">Tip</dt>
            <dd class="tabular-nums">{m(p.tipMinor)}</dd>
          </div>
        {/if}
      {/each}
    </dl>
  {/if}
  {#if receipt.dueDate && !receipt.splitOf}
    <!-- QA-F1 (RCP-3): put on the customer's account, not paid. -->
    <p class="text-sm font-semibold text-foreground" data-receipt-due>
      On account, due {receiptDueDate(receipt.dueDate)}
    </p>
  {/if}
  {#if receipt.loyalty && receipt.loyalty.pointsEarned > 0 && !receipt.splitOf}
    <!-- CQ-26: what this bill earned and the balance after (bills stay English). -->
    <dl class="flex flex-col gap-1 border-t border-dashed pt-2" data-receipt-loyalty>
      <div class="flex justify-between">
        <dt class="text-muted-foreground">Points earned</dt>
        <dd class="tabular-nums">
          {formatPoints(receipt.loyalty.pointsEarned, { locale: 'en-IN' })}
        </dd>
      </div>
      <div class="flex justify-between">
        <dt class="text-muted-foreground">Points balance</dt>
        <dd class="tabular-nums">
          {formatPoints(receipt.loyalty.pointsBalance, { locale: 'en-IN' })}
        </dd>
      </div>
    </dl>
  {/if}
  <p class="pt-1 text-center text-xs text-muted-foreground">Thank you</p>
  {#if receipt.invoiceBarcode && !receipt.splitOf}
    <!-- RX-19: scanned back at the return sheet. -->
    <div class="flex flex-col items-center gap-0.5 pt-2">
      <Code128Bars value={receipt.invoiceBarcode} />
      <span class="font-mono text-xs">{receipt.invoiceBarcode}</span>
    </div>
  {/if}
</article>
<!-- i18n-ignore-end -->

<script lang="ts">
  import { page } from '$app/state';
  import { invalidateAll } from '$app/navigation';
  import { Button, EmptyState, ErrorState, Icon, Img } from '@ocopus/ui';
  import {
    formatDateTime,
    receiptFssaiLine,
    receiptInvoiceDates,
    trackerPath,
    type TrackedReceiptLine,
  } from '@ocopus/client-core';
  import { localizedMenuName } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { cloudImage } from '$lib/media/image';
  import { storePath } from '$lib/guest-host';
  import HubLink from '$lib/store/HubLink.svelte';
  import { money } from '$lib/store/customer.svelte';
  import type { PageData } from './$types';

  /**
   * The printable receipt / tax invoice (CX4, consumer-pages-plan v2 §4.15):
   * one page that prints cleanly on A4 and on an 80 mm roll, and "Save as
   * PDF" from the browser's print dialog (the API's pdfmake can't shape
   * Devanagari; the browser can). Every amount is the server's stored figure
   * (`GET public/order/track/:token/receipt`); nothing is added up here. The
   * seller block is what a printed bill carries; no guest details at all.
   * In the guest's language, with each dish's Hindi / Marathi name under the
   * English one, as on the printed bill (i18n PR 3). Printing always uses the
   * light palette (ink on paper), whatever the screen's.
   */
  let { data }: { data: PageData } = $props();

  const token = page.params.token ?? '';
  const trackerHref = storePath(trackerPath(token));
  const r = $derived(data.receipt);
  const zone = $derived(r?.business.timezone ?? 'Asia/Kolkata');
  const fmt = (n: number) => money(n, r?.order.currency ?? 'INR');
  const dates = $derived(
    r?.order.invoice
      ? receiptInvoiceDates(
          {
            invoiceNumber: r.order.invoice.number,
            invoicedAt: r.order.invoice.invoicedAt,
            suppliedAt: r.order.invoice.suppliedAt,
          },
          zone,
        )
      : undefined,
  );

  const orderType = $derived.by(() => {
    if (!r) return '';
    if (r.order.orderType === 'delivery') return m.store_type_delivery();
    if (r.order.orderType === 'dine_in') {
      return r.order.tableNumber
        ? m.store_receipt_dine_in_table({ table: r.order.tableNumber })
        : m.store_receipt_dine_in();
    }
    return m.store_type_takeaway();
  });

  /** The dish's name in the guest's language, when it has one that differs. */
  function localLine(line: TrackedReceiptLine): string | null {
    if (i18n.locale === 'en') return null;
    const local = localizedMenuName(line, i18n.locale);
    return local && local !== line.name ? local : null;
  }

  function methodLabel(method: string): string {
    switch (method) {
      case 'cash':
        return m.finance_method_cash();
      case 'card':
        return m.finance_method_card();
      case 'upi':
        return m.finance_method_upi();
      case 'net_banking':
        return m.finance_method_net_banking();
      case 'wallet':
        return m.finance_method_wallet();
      case 'razorpay':
      case 'stripe':
      case 'dodo':
      case 'online':
        return m.store_receipt_method_online();
      default:
        return m.finance_method_other();
    }
  }

  // Ink on paper: print in the light palette even when the screen is dark.
  // Only the call that removed the class restores it (the button and
  // `beforeprint` both run for one print).
  let wasDark = false;
  function lightForPrint() {
    const root = document.documentElement;
    if (root.classList.contains('dark')) {
      wasDark = true;
      root.classList.remove('dark');
    }
  }
  function restoreAfterPrint() {
    if (wasDark) document.documentElement.classList.add('dark');
    wasDark = false;
  }
  function print() {
    lightForPrint();
    window.print();
  }
</script>

<svelte:window onbeforeprint={lightForPrint} onafterprint={restoreAfterPrint} />

<svelte:head>
  <title>
    {r
      ? m.store_receipt_page_title({ number: r.order.callNumber, name: r.business.name })
      : m.store_receipt_title()}
  </title>
  <meta name="robots" content="noindex" />
  <meta name="referrer" content="no-referrer" />
</svelte:head>

{#if !r}
  <main class="flex min-h-dvh items-center justify-center bg-background px-6">
    <h1 class="sr-only">{m.store_receipt_title()}</h1>
    <div class="w-full max-w-sm">
      {#if data.state === 'expired'}
        <EmptyState icon="history" title={m.store_track_closed()} description={m.store_receipt_closed_body()} level={2} />
      {:else if data.state === 'missing'}
        <EmptyState icon="not-found" title={m.store_track_not_found()} description={m.store_track_not_found_body()} level={2}>
          {#snippet actions()}<HubLink />{/snippet}
        </EmptyState>
      {:else if data.state === 'unavailable'}
        <EmptyState icon="suspend" title={m.store_track_unavailable()} description={m.store_track_unavailable_body()} level={2} />
      {:else}
        <ErrorState title={m.store_receipt_load_failed()} message={m.store_check_connection()} onRetry={() => invalidateAll()} level={2} />
      {/if}
    </div>
  </main>
{:else}
  <div class="receipt-desk min-h-dvh bg-muted/50 pb-10 print:bg-transparent print:pb-0">
    <nav
      class="mx-auto flex w-full max-w-[30rem] items-center justify-between gap-3 px-4 pt-4 print:hidden"
      aria-label={m.store_receipt_actions()}
    >
      <Button variant="ghost" href={trackerHref} class="-ml-2 h-11 gap-1.5 px-2">
        <Icon name="arrow-left" size={20} />
        {m.store_receipt_back()}
      </Button>
      <Button onclick={print} class="h-11 gap-2 rounded-full" data-testid="receipt-print">
        <Icon name="printer" size={20} />
        {m.store_receipt_print()}
      </Button>
    </nav>

    <main
      class="receipt-paper mx-auto mt-4 w-full max-w-[30rem] bg-background px-6 py-7 text-foreground sm:rounded-[1.25rem] sm:border sm:border-border print:mt-0 print:rounded-none print:border-0 print:px-0 print:py-0"
      data-testid="receipt"
    >
      <header class="flex flex-col items-center text-center">
        {#if r.business.logo}
          <Img image={cloudImage(r.business.logo, 'logo')} loading="eager" class="mb-3 size-12 rounded-xl object-cover" />
        {/if}
        <h1 class="font-heading text-xl leading-tight font-semibold">{r.business.name}</h1>
        {#if r.business.legalName && r.business.legalName !== r.business.name}
          <p class="mt-0.5 text-sm">{r.business.legalName}</p>
        {/if}
        {#if r.business.address}<p class="mt-1 max-w-[22rem] text-sm text-pretty text-muted-foreground">{r.business.address}</p>{/if}
        {#if r.business.phone}
          <p class="text-sm text-muted-foreground tabular-nums">{m.store_receipt_phone()} {r.business.phone}</p>
        {/if}
        {#if r.business.gstin}<p class="text-sm tabular-nums">GSTIN {r.business.gstin}</p>{/if}
        {#if r.business.fssai}<p class="text-sm tabular-nums" data-testid="receipt-fssai">{receiptFssaiLine(r.business.fssai)}</p>{/if}
        <p class="mt-4 text-base font-semibold" data-testid="receipt-kind">
          {r.order.invoice ? m.store_track_tax_invoice() : m.store_receipt_title()}
        </p>
      </header>

      <dl class="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 border-y border-dashed border-border py-3 text-sm">
        {#if r.order.invoice}
          <dt class="text-muted-foreground">{m.store_track_invoice_no()}</dt>
          <dd class="text-right tabular-nums">{r.order.invoice.number}</dd>
          <dt class="text-muted-foreground">{m.store_track_invoice_date()}</dt>
          <dd class="text-right tabular-nums">{dates?.invoiceDate}</dd>
          {#if dates?.supplyDate}
            <dt class="text-muted-foreground">{m.store_track_supply_date()}</dt>
            <dd class="text-right tabular-nums">{dates.supplyDate}</dd>
          {/if}
        {/if}
        <dt class="text-muted-foreground">{m.store_track_order_word()}</dt>
        <dd class="text-right tabular-nums">{r.order.callNumber} · {r.order.orderNumber}</dd>
        <dt class="text-muted-foreground">{m.store_receipt_placed()}</dt>
        <dd class="text-right tabular-nums">{formatDateTime(r.order.createdAt, { timeZone: zone })}</dd>
        <dt class="text-muted-foreground">{m.store_receipt_type()}</dt>
        <dd class="text-right">{orderType}</dd>
      </dl>

      {#if r.order.status === 'cancelled' || r.order.status === 'refunded'}
        <p class="mt-3 rounded-xl bg-muted px-3 py-2 text-center text-sm font-medium print:border print:border-border">
          {m.store_receipt_cancelled()}
        </p>
      {/if}

      <table class="mt-3 w-full text-sm">
        <thead>
          <tr class="text-left text-xs text-muted-foreground">
            <th scope="col" class="pb-1.5 font-medium">{m.store_receipt_item()}</th>
            <th scope="col" class="w-10 pb-1.5 text-right font-medium">{m.store_receipt_qty()}</th>
            <th scope="col" class="w-24 pb-1.5 text-right font-medium">{m.store_receipt_amount()}</th>
          </tr>
        </thead>
        <tbody class="align-top">
          {#each r.lines as line, i (i)}
            {@const local = localLine(line)}
            <tr class="receipt-row border-t border-border">
              <td class="py-2 pr-2">
                <span class="block font-medium">{line.name}</span>
                {#if local}<span class="block" lang={i18n.locale}>{local}</span>{/if}
                {#if line.options.length || line.removals.length}
                  <span class="block text-xs text-muted-foreground">
                    {[...line.options, ...line.removals.map((x) => m.store_receipt_without({ item: x }))].join(' · ')}
                  </span>
                {/if}
                {#if line.quantity > 1}
                  <span class="block text-xs text-muted-foreground tabular-nums">
                    {m.store_receipt_each({ price: fmt(line.unitPrice) })}
                  </span>
                {/if}
              </td>
              <td class="py-2 text-right tabular-nums">{line.quantity}</td>
              <td class="py-2 text-right tabular-nums">{fmt(line.totalPrice)}</td>
            </tr>
          {/each}
        </tbody>
      </table>

      <dl class="mt-2 flex flex-col gap-1 border-t border-dashed border-border pt-3 text-sm" data-testid="receipt-totals">
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">{m.store_bill_item_total()}</dt>
          <dd class="tabular-nums">{fmt(r.pricing.subtotal)}</dd>
        </div>
        {#if r.pricing.discountAmount > 0}
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">
              {r.pricing.couponCode ? m.store_bill_discount_code({ code: r.pricing.couponCode }) : m.store_bill_discount()}
            </dt>
            <dd class="tabular-nums">−{fmt(r.pricing.discountAmount)}</dd>
          </div>
        {/if}
        {#if r.pricing.pointsDiscount > 0}
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.store_receipt_points()}</dt>
            <dd class="tabular-nums">−{fmt(r.pricing.pointsDiscount)}</dd>
          </div>
        {/if}
        {#if r.pricing.serviceCharge > 0}
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.store_bill_service_charge()}</dt>
            <dd class="tabular-nums">{fmt(r.pricing.serviceCharge)}</dd>
          </div>
        {/if}
        {#if r.pricing.deliveryFee > 0}
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.store_bill_delivery_fee()}</dt>
            <dd class="tabular-nums">{fmt(r.pricing.deliveryFee)}</dd>
          </div>
        {/if}
        {#if r.pricing.taxNote}
          <div><dd class="text-xs text-muted-foreground">{r.pricing.taxNote}</dd></div>
        {:else if r.pricing.taxInclusive}
          <!-- TAX-2: prices include GST; only GST on other lines is added here. -->
          {#if r.pricing.taxInclusive.taxAdded > 0}
            <div class="flex justify-between gap-4">
              <dt class="text-muted-foreground">{m.store_bill_tax()}</dt>
              <dd class="tabular-nums">{fmt(r.pricing.taxInclusive.taxAdded)}</dd>
            </div>
          {/if}
        {:else if r.pricing.taxLines.length > 0}
          {#each r.pricing.taxLines as t (t.name)}
            <div class="flex justify-between gap-4">
              <dt class="text-muted-foreground">{t.name}</dt>
              <dd class="tabular-nums">{fmt(t.amount)}</dd>
            </div>
          {/each}
        {:else if r.pricing.taxAmount > 0}
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.store_bill_tax()}</dt>
            <dd class="tabular-nums">{fmt(r.pricing.taxAmount)}</dd>
          </div>
        {/if}
        <div class="mt-1 flex justify-between gap-4 border-t border-border pt-2 text-base font-semibold">
          <dt>{m.store_track_total()}</dt>
          <dd class="tabular-nums" data-testid="receipt-total">{fmt(r.pricing.total)}</dd>
        </div>
      </dl>
      {#if r.pricing.taxInclusive && !r.pricing.taxNote}
        <!-- TAX-2: the GST inside the prices (CGST Rule 46: taxable value, then each head). -->
        <dl class="mt-3 flex flex-col gap-1 border-t border-dashed border-border pt-3 text-xs" data-testid="receipt-tax-inclusive">
          <p class="text-muted-foreground">{m.store_bill_prices_include_gst()}</p>
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.store_bill_taxable_value()}</dt>
            <dd class="tabular-nums">{fmt(r.pricing.taxInclusive.taxableValue)}</dd>
          </div>
          {#each r.pricing.taxLines as t (t.name)}
            <div class="flex justify-between gap-4">
              <dt class="text-muted-foreground">{t.name}</dt>
              <dd class="tabular-nums">{fmt(t.amount)}</dd>
            </div>
          {/each}
        </dl>
      {/if}

      {#if r.payments.length > 0 || r.totals.balanceDue > 0 || r.refund}
        <dl class="mt-3 flex flex-col gap-1 border-t border-dashed border-border pt-3 text-sm">
          {#each r.payments as p, i (i)}
            <div class="flex justify-between gap-4">
              <dt class="text-muted-foreground">
                {m.store_receipt_paid_by({ method: methodLabel(p.method) })}
                <span class="tabular-nums">· {formatDateTime(p.paidAt, { timeZone: zone })}</span>
              </dt>
              <dd class="tabular-nums">{fmt(p.amount)}</dd>
            </div>
            {#if p.tipAmount > 0}
              <div class="flex justify-between gap-4">
                <dt class="text-muted-foreground">{m.store_receipt_tip()}</dt>
                <dd class="tabular-nums">{fmt(p.tipAmount)}</dd>
              </div>
            {/if}
          {/each}
          {#if r.totals.refunded > 0}
            <div class="flex justify-between gap-4">
              <dt class="text-muted-foreground">{m.store_receipt_refunded()}</dt>
              <dd class="tabular-nums">−{fmt(r.totals.refunded)}</dd>
            </div>
          {:else if r.refund}
            <div class="flex justify-between gap-4">
              <dt class="text-muted-foreground">{m.store_receipt_refund_started()}</dt>
              <dd class="tabular-nums">−{fmt(r.refund.amount)}</dd>
            </div>
          {/if}
          {#if r.totals.balanceDue > 0}
            <div class="flex justify-between gap-4 font-medium">
              <dt>{m.store_receipt_balance_due()}</dt>
              <dd class="tabular-nums">{fmt(r.totals.balanceDue)}</dd>
            </div>
          {/if}
        </dl>
      {/if}

      <footer class="mt-5 flex flex-col items-center gap-1 text-center text-xs text-muted-foreground">
        {#if !r.order.invoice && r.order.taxRegime !== 'ecom_9_5'}
          <p class="max-w-[22rem] text-pretty">{m.store_receipt_not_invoice()}</p>
        {/if}
        <p class="text-sm text-foreground">{m.store_receipt_thanks({ name: r.business.name })}</p>
      </footer>
    </main>
  </div>
{/if}

<style>
  /*
   * One page on A4 or an 80 mm roll: narrow margins, the receipt fills the
   * printable width up to a bill's width, and a row never splits across a
   * page. The rest of the page (the toolbar) is print:hidden.
   */
  @media print {
    @page {
      margin: 8mm;
    }
    .receipt-paper {
      max-width: 120mm;
      font-size: 10pt;
    }
    .receipt-row {
      break-inside: avoid;
    }
  }
</style>

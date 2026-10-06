<script lang="ts">
  import { TENDER_LABELS, formatDateTime, type PosReceipt } from '@ocopus/client-core';
  import { Button, Dialog, Icon, Kbd } from '@ocopus/ui';
  import { ORDER_TYPE_LABELS } from './access';
  import { money } from './money';
  import { printElement } from './print';

  /**
   * The receipt for a settled sale (PRD 03 POS-FR-49, -50), from the
   * per-order receipt (`GET …/orders/:id/receipt`): every line as stored,
   * the business GSTIN, the server's GST lines and every payment (a split
   * lists each part; cash shows what was handed over and the change). Print
   * sends only the receipt to the printer, 80 mm wide.
   */
  interface Props {
    receipt: PosReceipt | null;
    timezone: string;
    canPrintKot: boolean;
    printingKot: boolean;
    onPrintKot: () => void;
    onNewSale: () => void;
  }

  let { receipt, timezone, canPrintKot, printingKot, onPrintKot, onNewSale }: Props = $props();
  let newSale = $state<HTMLElement | null>(null);
  let article = $state<HTMLElement | null>(null);

  const m = (minor: bigint) => money(minor, receipt?.currency ?? 'INR');
  const method = (code: string) => TENDER_LABELS[code as keyof typeof TENDER_LABELS] ?? code;
  const payments = $derived(
    receipt?.payments.filter(
      (p) => p.status === 'completed' || p.status === 'partially_refunded',
    ) ?? [],
  );
</script>

<Dialog.Root
  open={receipt !== null}
  onOpenChange={(open) => {
    if (!open) onNewSale();
  }}
>
  <Dialog.Content
    class="max-w-md gap-0 p-0"
    closeLabel="Close receipt"
    onOpenAutoFocus={(e) => {
      // Enter starts the next sale (keyboard-only flow, POS-FR-57).
      e.preventDefault();
      newSale?.focus();
    }}
  >
    {#if receipt}
      <Dialog.Header class="gap-1 border-b px-6 pt-6 pr-14 pb-4">
        <Dialog.Title class="flex items-center gap-2">
          <Icon name="check-circle" variant="duotone" class="size-6 text-success" />
          Paid
        </Dialog.Title>
        <Dialog.Description>Order {receipt.orderNumber} is settled.</Dialog.Description>
      </Dialog.Header>

      <div class="max-h-[min(32rem,calc(100dvh-14rem))] overflow-y-auto px-6 py-5">
        <article
          bind:this={article}
          class="mx-auto flex max-w-[20rem] flex-col gap-3 text-sm"
          data-receipt
          aria-label="Receipt"
        >
          <header class="flex flex-col items-center gap-0.5 text-center">
            <p class="text-base font-semibold text-foreground">{receipt.business.name}</p>
            {#if receipt.business.address}
              <p class="text-xs text-muted-foreground">{receipt.business.address}</p>
            {/if}
            {#if receipt.business.gstin}
              <p class="text-xs text-muted-foreground">GSTIN {receipt.business.gstin}</p>
            {/if}
            <p class="pt-1 text-xs text-muted-foreground">
              {receipt.invoiceNumber
                ? `Invoice ${receipt.invoiceNumber} · `
                : ''}{receipt.orderNumber} ·
              {ORDER_TYPE_LABELS[receipt.orderType as keyof typeof ORDER_TYPE_LABELS] ??
                receipt.orderType}{receipt.tableNumber ? ` · Table ${receipt.tableNumber}` : ''}
            </p>
            <p class="text-xs text-muted-foreground">
              {formatDateTime(receipt.createdAt, { timeZone: timezone })}
            </p>
          </header>

          <ul class="flex flex-col gap-2 border-y border-dashed py-3">
            {#each receipt.lines as line, i (i)}
              <li class="flex flex-col">
                <div class="flex justify-between gap-3">
                  <span class="text-foreground">{line.quantity} × {line.name}</span>
                  <span class="text-foreground tabular-nums">{m(line.totalMinor)}</span>
                </div>
                {#if line.details.length}
                  <span class="text-xs text-muted-foreground">{line.details.join(', ')}</span>
                {/if}
                {#if line.quantity > 1}
                  <span class="text-xs text-muted-foreground tabular-nums"
                    >{m(line.unitMinor)} each</span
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
            {#if receipt.serviceChargeMinor > 0n}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">Service charge</dt>
                <dd class="tabular-nums">{m(receipt.serviceChargeMinor)}</dd>
              </div>
            {/if}
            {#if receipt.deliveryFeeMinor > 0n}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">Delivery</dt>
                <dd class="tabular-nums">{m(receipt.deliveryFeeMinor)}</dd>
              </div>
            {/if}
            {#each receipt.taxLines as t (t.label)}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{t.label}</dt>
                <dd class="tabular-nums">{m(t.amountMinor)}</dd>
              </div>
            {/each}
            <div class="mt-1 flex justify-between border-t pt-2 text-base font-semibold">
              <dt>Total</dt>
              <dd class="tabular-nums" data-receipt-total>{m(receipt.totalMinor)}</dd>
            </div>
          </dl>

          {#if payments.length}
            <dl class="flex flex-col gap-1 border-t border-dashed pt-3">
              {#each payments as p (p.id)}
                <div class="flex justify-between">
                  <dt class="text-muted-foreground">
                    {method(p.method)}{p.reference ? ` · ${p.reference}` : ''}
                  </dt>
                  <dd class="tabular-nums">{m(p.amountMinor)}</dd>
                </div>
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
          <p class="pt-1 text-center text-xs text-muted-foreground">Thank you</p>
        </article>
      </div>

      <div class="flex flex-wrap items-center gap-2 border-t px-6 py-4">
        <Button variant="outline" size="touch" onclick={() => printElement(article)}>
          <Icon name="printer" class="size-5" />Print
        </Button>
        {#if canPrintKot}
          <Button variant="ghost" size="touch" disabled={printingKot} onclick={onPrintKot}>
            <Icon name="kitchen" class="size-5" />Kitchen ticket
          </Button>
        {/if}
        <Button size="touch" class="ml-auto sm:min-w-40" bind:ref={newSale} onclick={onNewSale}>
          New sale <Kbd
            class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground"
            >Enter</Kbd
          >
        </Button>
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>

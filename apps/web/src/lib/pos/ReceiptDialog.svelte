<script lang="ts">
  import { TENDER_LABELS, formatDateTime, type PosOrder } from '@ocopus/client-core';
  import { Button, Dialog, Icon, Kbd } from '@ocopus/ui';
  import { ORDER_TYPE_LABELS } from './access';
  import { money } from './money';

  /**
   * The receipt for a settled sale (PRD 03 POS-FR-49, -50): the whole order
   * as the server stored it, with its GST lines and every payment (a split
   * lists each part, cash shows what was handed over and the change). Built
   * from `GET …/orders/:id` until the per-order receipt (BE-POS-07) lands.
   * Print sends only the receipt to the printer, 80 mm wide.
   */
  interface Props {
    order: PosOrder | null;
    businessName: string;
    timezone: string;
    onNewSale: () => void;
  }

  let { order, businessName, timezone, onNewSale }: Props = $props();
  let newSale = $state<HTMLElement | null>(null);

  const m = (minor: bigint) => money(minor, order?.currency ?? 'INR');
  const method = (code: string) => TENDER_LABELS[code as keyof typeof TENDER_LABELS] ?? code;
  const settled = $derived(
    order?.payments.filter((p) => p.status === 'completed' || p.status === 'partially_refunded') ??
      [],
  );

  function print() {
    const root = document.documentElement;
    root.classList.add('printing-receipt');
    const done = () => {
      root.classList.remove('printing-receipt');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    window.print();
    // Browsers that print synchronously have already finished here.
    setTimeout(done, 1000);
  }
</script>

<Dialog.Root
  open={order !== null}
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
    {#if order}
      <Dialog.Header class="gap-1 border-b px-6 pt-6 pr-14 pb-4">
        <Dialog.Title class="flex items-center gap-2">
          <Icon name="check-circle" variant="duotone" class="size-6 text-success" />
          Paid
        </Dialog.Title>
        <Dialog.Description>Order {order.orderNumber} is settled.</Dialog.Description>
      </Dialog.Header>

      <div class="max-h-[min(32rem,calc(100dvh-14rem))] overflow-y-auto px-6 py-5">
        <article
          class="pos-receipt mx-auto flex max-w-[20rem] flex-col gap-3 text-sm"
          data-receipt
          aria-label="Receipt"
        >
          <header class="flex flex-col items-center gap-0.5 text-center">
            <p class="text-base font-semibold text-foreground">{businessName}</p>
            <p class="text-xs text-muted-foreground">
              {order.orderNumber} · {ORDER_TYPE_LABELS[
                order.orderType as keyof typeof ORDER_TYPE_LABELS
              ] ?? order.orderType}{order.tableNumber ? ` · Table ${order.tableNumber}` : ''}
            </p>
            {#if order.createdAt}
              <p class="text-xs text-muted-foreground">
                {formatDateTime(order.createdAt, { timeZone: timezone })}
              </p>
            {/if}
          </header>

          <ul class="flex flex-col gap-2 border-y border-dashed py-3">
            {#each order.lines.filter((l) => !l.cancelled) as line, i (i)}
              <li class="flex flex-col">
                <div class="flex justify-between gap-3">
                  <span class="text-foreground">{line.quantity} × {line.name}</span>
                  <span class="text-foreground tabular-nums">{m(line.totalMinor)}</span>
                </div>
                {#if line.options.length}<span class="text-xs text-muted-foreground"
                    >{line.options.join(', ')}</span
                  >{/if}
              </li>
            {/each}
          </ul>

          <dl class="flex flex-col gap-1">
            <div class="flex justify-between">
              <dt class="text-muted-foreground">Subtotal</dt>
              <dd class="tabular-nums">{m(order.pricing.subtotalMinor)}</dd>
            </div>
            {#if order.pricing.discountMinor > 0n}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">Discount</dt>
                <dd class="tabular-nums">−{m(order.pricing.discountMinor)}</dd>
              </div>
            {/if}
            {#if order.pricing.serviceChargeMinor > 0n}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">Service charge</dt>
                <dd class="tabular-nums">{m(order.pricing.serviceChargeMinor)}</dd>
              </div>
            {/if}
            {#each order.pricing.taxLines as t (t.label)}
              <div class="flex justify-between">
                <dt class="text-muted-foreground">{t.label}</dt>
                <dd class="tabular-nums">{m(t.amountMinor)}</dd>
              </div>
            {/each}
            <div class="mt-1 flex justify-between border-t pt-2 text-base font-semibold">
              <dt>Total</dt>
              <dd class="tabular-nums" data-receipt-total>{m(order.pricing.totalMinor)}</dd>
            </div>
          </dl>

          {#if settled.length}
            <dl class="flex flex-col gap-1 border-t border-dashed pt-3">
              {#each settled as p (p.id)}
                <div class="flex justify-between">
                  <dt class="text-muted-foreground">
                    {method(p.method)}{p.reference ? ` · ${p.reference}` : ''}
                  </dt>
                  <dd class="tabular-nums">{m(p.amountMinor)}</dd>
                </div>
                {#if p.method === 'cash' && p.cashReceivedMinor !== null && p.cashReceivedMinor > p.amountMinor}
                  <div class="flex justify-between text-xs">
                    <dt class="text-muted-foreground">Cash {m(p.cashReceivedMinor)}, change</dt>
                    <dd class="tabular-nums">
                      {m(p.changeMinor ?? p.cashReceivedMinor - p.amountMinor)}
                    </dd>
                  </div>
                {/if}
              {/each}
            </dl>
          {/if}
          <p class="pt-1 text-center text-xs text-muted-foreground">Thank you</p>
        </article>
      </div>

      <div class="flex flex-col-reverse gap-2 border-t px-6 py-4 sm:flex-row sm:justify-between">
        <Button variant="outline" size="touch" onclick={print}
          ><Icon name="printer" class="size-5" />Print</Button
        >
        <Button size="touch" class="sm:min-w-44" bind:ref={newSale} onclick={onNewSale}>
          New sale <Kbd
            class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground"
            >Enter</Kbd
          >
        </Button>
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>

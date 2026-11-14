<script lang="ts">
  import { formatDateTime, type SalesReturn } from '@ocopus/client-core';
  import { QrCode } from '@ocopus/ui';
  import { apiMoney, shortCreditId } from './format';
  import { creditNoteSettlement } from './slip';

  /**
   * The 80 mm return slip (ORD-4/5): the bill it came from, its GST credit
   * note number(s), the lines and what they were worth, where the money
   * went and, for an exchange, the return credit with its QR. Printed bills
   * stay English (decision D1). Every figure is the server's.
   */
  let {
    salesReturn,
    businessName,
    timezone,
    ref = $bindable(null),
  }: {
    salesReturn: SalesReturn;
    businessName: string;
    timezone: string;
    ref?: HTMLElement | null;
  } = $props();

  const r = $derived(salesReturn);
  const cur = $derived(r.currency);
  const method = (code: string) =>
    code === 'exchange_credit' || code === 'return_credit'
      ? 'Return credit'
      : code === 'cash'
        ? 'Cash'
        : code === 'card'
          ? 'Card'
          : code === 'upi'
            ? 'UPI'
            : code === 'other'
              ? 'Other'
              : code;
  // One credit note for the whole return, whatever the refund rows (one per tender).
  const notes = $derived([
    ...new Set(r.refunds.map((x) => x.creditNoteNumber).filter((n): n is string => !!n)),
  ]);
  // CQ-16 (V-18): an exchange credit is one "Return credit" line, not one per
  // original tender; money back keeps a line per method.
  const settlement = $derived(creditNoteSettlement(r.refunds, cur));
</script>

<!-- i18n-ignore-start -->
<article
  bind:this={ref}
  class="mx-auto flex w-full max-w-[20rem] flex-col gap-3 text-sm"
  data-return-slip
  aria-label="Return slip"
>
  <header class="flex flex-col items-center gap-0.5 text-center">
    <p class="text-base font-semibold text-foreground">{businessName}</p>
    <p class="pt-1 text-lg font-semibold text-foreground">
      {r.creditAmount ? 'Exchange · Return credit' : 'Return'}
    </p>
    {#each notes as n (n)}<p class="text-xs text-foreground tabular-nums">Credit note {n}</p>{/each}
    <p class="text-xs text-muted-foreground">
      {r.invoiceNumber ? `Against invoice ${r.invoiceNumber}` : `Order ${r.orderNumber ?? ''}`}
    </p>
    <p class="text-xs text-muted-foreground">
      {formatDateTime(r.createdAt, { timeZone: timezone })}
    </p>
    {#if r.customer}
      <!-- CQ-16: the bill's customer, the last four phone digits only. -->
      <p class="text-xs text-muted-foreground" data-slip-customer>
        Customer: {r.customer.name}{r.customer.phoneLast4
          ? `, Ph ******${r.customer.phoneLast4}`
          : ''}
      </p>
    {/if}
  </header>
  <ul class="flex flex-col gap-1 border-y border-dashed py-2">
    {#each r.lines as l (l.id)}
      <li class="flex flex-col">
        <div class="flex justify-between gap-3">
          <span>{l.quantity} × {l.name}</span>
          <span class="tabular-nums">{apiMoney(l.totalValue, cur)}</span>
        </div>
        {#if l.hsn}
          <!-- CQ-16: the HSN/SAC as invoiced (CGST Rule 53: the credit note's goods). -->
          <span class="text-xs text-muted-foreground tabular-nums" data-slip-hsn
            >HSN {l.hsn} · GST {Number(l.taxRate)}%</span
          >
        {/if}
      </li>
    {/each}
  </ul>
  <div class="flex flex-col gap-0.5">
    <p class="flex justify-between text-muted-foreground">
      <span>Taxable value</span><span class="tabular-nums">{apiMoney(r.taxableValue, cur)}</span>
    </p>
    <p class="flex justify-between text-muted-foreground">
      <span>GST</span><span class="tabular-nums">{apiMoney(r.taxValue, cur)}</span>
    </p>
    <p class="flex justify-between font-semibold text-foreground">
      <span>Returned</span><span class="tabular-nums">{apiMoney(r.totalValue, cur)}</span>
    </p>
  </div>
  <ul class="flex flex-col gap-0.5 border-t border-dashed pt-2">
    {#each settlement as x (x.method)}
      <li class="flex justify-between gap-3" data-slip-settlement>
        <span
          >{x.method === 'exchange_credit' ? 'Return credit' : `Back by ${method(x.method)}`}</span
        >
        <span class="tabular-nums">{apiMoney(x.amount, cur)}</span>
      </li>
    {/each}
  </ul>
  {#if r.creditAmount}
    <div class="flex flex-col items-center gap-1 border-t border-dashed pt-3 text-center">
      <p class="font-semibold text-foreground">Return credit {apiMoney(r.creditBalance, cur)}</p>
      <QrCode value={r.id} label="Return credit" size={128} />
      <!-- CQ-16 (V-18): the short credit number the sheet shows; the QR holds the full id. -->
      <p class="font-mono text-xs text-foreground" data-slip-credit-no>
        Credit no. {shortCreditId(r.id)}
      </p>
      <p class="text-xs text-muted-foreground">
        Show this at the counter to pay for your exchange. Not exchangeable for cash.
      </p>
    </div>
  {/if}
</article>
<!-- i18n-ignore-end -->

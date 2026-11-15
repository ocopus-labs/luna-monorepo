<script lang="ts">
  import { businessVertical } from '$lib/i18n/vertical';
  import {
    fetchOrderReceipt,
    sendReceipt,
    callNumber,
    formatDate,
    formatPoints,
    onAccountMinor,
    toPresentedError,
    type PosCustomer,
    type PosOrder,
    type PosReceipt,
    type ReceiptChannel,
  } from '@ocopus/client-core';
  import { Button, Field, Icon, Input, Kbd, Sheet, Skeleton, Tooltip, toast } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { money } from './money';
  import { printElement } from './print';
  import { failureMessage, printReceiptOnDevice } from '$lib/print/till';
  import ReceiptDocument from './ReceiptDocument.svelte';
  import SplitReceipts from '$lib/payment/SplitReceipts.svelte';
  import { aggregatorPayee } from '@ocopus/domain/browser';
  import AppOrderChip from '$lib/orders/AppOrderChip.svelte';
  import AlterationDialog from '$lib/alterations/AlterationDialog.svelte';
  import { m } from '@ocopus/i18n/messages';

  /**
   * Paid, in the same place the payment was taken (pos-redesign-brief §9).
   * The change to give stays the biggest thing on screen until the next
   * order starts; nothing dismisses itself. Print, WhatsApp, email and the
   * kitchen ticket sit in one row. Enter, a tap on any item, or the search
   * starts the next order.
   */
  interface Props {
    order: PosOrder;
    businessId: string;
    changeMinor: bigint | null;
    /** Kept for the phase B WhatsApp receipt (bill_v1, WA-10). */
    customer: PosCustomer | null;
    timezone: string;
    canSend: boolean;
    canPrintKot: boolean;
    kotPrinted: boolean;
    printingKot: boolean;
    showKeys: boolean;
    onPrintKot: () => void;
    onNewOrder: () => void;
    /** RX-49: "Add alteration" (STAFF+, `alterations` on, online). */
    canAlter?: boolean;
    /** RX-49: the catalog's alteration services, for the charge. */
    serviceItems?: readonly { id: string; name: string; priceLabel: string }[];
    tenant?: string;
    businessName?: string;
  }

  let {
    order,
    businessId,
    changeMinor,
    timezone,
    canSend,
    canPrintKot,
    kotPrinted,
    printingKot,
    showKeys,
    onPrintKot,
    onNewOrder,
    canAlter = false,
    serviceItems = [],
    tenant = '',
    businessName = '',
  }: Props = $props();
  let alterOpen = $state(false);

  const client = browserStaffClient();
  const fmt = (minor: bigint) => money(minor, order.currency);
  const number = $derived(order.orderNumber);
  const short = $derived(callNumber(order));
  /** AG-05: "Paid to Swiggy" for an app order (the app collected the money). */
  const appName = $derived(order.channel ? aggregatorPayee(order.channel) : null);

  let receipt = $state.raw<PosReceipt | null>(null);
  /** QA-F1 (RCP-3): put on the customer's account (RX-31): settled, not paid. */
  const onAccount = $derived(onAccountMinor(order));
  const dueDate = $derived(order.dueDate ?? receipt?.dueDate ?? null);
  const dueLabel = $derived(
    dueDate ? formatDate(`${dueDate}T00:00:00.000Z`, { timeZone: 'UTC' }) : null,
  );
  let receiptError = $state<string | null>(null);
  let viewOpen = $state(false);
  let printRef = $state<HTMLElement | null>(null);
  let newRef = $state<HTMLElement | null>(null);
  let sendOpen = $state<ReceiptChannel | null>(null);
  let recipient = $state('');
  let sending = $state(false);

  onMount(() => {
    newRef?.focus();
    fetchOrderReceipt(client, businessId, order.id)
      .then((r) => (receipt = r))
      .catch((e) => (receiptError = toPresentedError(e).message));
  });

  let printingReceipt = $state(false);

  /** The receipt printer on this device when there is one, else the browser print. */
  async function printReceipt() {
    if (!receipt) return;
    printingReceipt = true;
    try {
      if (await printReceiptOnDevice(receipt, timezone)) {
        toast.success(m.pos_success_receipt_printing());
        return;
      }
    } catch (e) {
      toast.error(m.pos_success_print_failed(), { description: failureMessage(e) });
      return;
    } finally {
      printingReceipt = false;
    }
    printElement(printRef);
  }

  function openSend(channel: ReceiptChannel) {
    sendOpen = sendOpen === channel ? null : channel;
    recipient = '';
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!sendOpen || !recipient.trim()) return;
    sending = true;
    try {
      await sendReceipt(client, businessId, order.id, sendOpen, recipient.trim());
      toast.success(m.pos_success_receipt_emailed());
      sendOpen = null;
    } catch (e) {
      toast.error(m.pos_success_send_failed(), { description: toPresentedError(e).message });
    } finally {
      sending = false;
    }
  }
</script>

<div
  class="flex h-full min-h-0 animate-panel-in flex-col bg-canvas"
  role="region"
  aria-label={m.pos_success_region()}
>
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-8 sm:px-8">
    <div class="m-auto flex w-full max-w-xl flex-col gap-7">
      <div class="flex animate-rise flex-col items-center gap-3 text-center">
        <span
          class="flex size-20 animate-scale-in items-center justify-center rounded-full bg-success-soft text-success ring-8 ring-success-soft/40"
          aria-hidden="true"
        >
          <svg
            viewBox="0 0 24 24"
            class="size-10"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" stroke-dasharray="24" class="animate-draw" />
          </svg>
        </span>
        {#if onAccount > 0n}
          <!-- QA-F1 (RCP-3): a credit sale is not "Paid": say it went on account, and when it is due. -->
          <p class="mt-2 text-base font-medium text-foreground" data-success-on-account>
            {m.pos_success_on_account()}
            <span class="tabular-nums">{fmt(onAccount)}</span>
            {#if dueLabel}<span class="text-muted-foreground">
                · {m.pos_success_on_account_due({ date: dueLabel })}</span
              >{/if}
          </p>
        {:else}
          <p class="mt-2 text-base font-medium text-success">
            {appName ? m.pos_success_paid_to({ app: appName }) : m.pos_success_paid()}
            <span class="tabular-nums">{fmt(order.pricing.totalMinor)}</span>
          </p>
        {/if}
        <h2 class="text-[2rem] leading-10 font-bold tracking-tight text-foreground">
          {m.pos_order_short({ number: short })}
        </h2>
        <p class="text-sm text-muted-foreground">{m.pos_success_order_number({ number })}</p>
        {#if receipt?.loyalty && !receipt.splitOf}
          <!-- CQ-26: what the customer earned on this bill, and the balance now. -->
          <p class="flex items-center gap-1.5 text-sm text-foreground" data-success-points>
            <Icon name="loyalty" size={16} class="shrink-0 text-primary" />
            {m.pos_success_points({
              earned: formatPoints(receipt.loyalty.pointsEarned),
              balance: formatPoints(receipt.loyalty.pointsBalance),
            })}
          </p>
        {/if}
        {#if order.channel}
          <AppOrderChip channel={order.channel} externalOrderId={order.externalOrderId} />
        {/if}
      </div>

      {#if changeMinor !== null}
        <div
          class="flex flex-col items-center gap-1 rounded-3xl bg-success-soft px-6 py-6 text-center text-success-soft-foreground"
          aria-live="polite"
        >
          <span class="text-base font-medium">{m.pos_success_change()}</span>
          <span
            class="text-[3rem] leading-[3.5rem] font-bold tracking-tight tabular-nums"
            data-change>{fmt(changeMinor)}</span
          >
        </div>
      {/if}

      <div class="flex flex-col gap-3">
        <div class="grid grid-cols-2 gap-2 sm:auto-cols-fr sm:grid-flow-col">
          <Button
            variant="secondary"
            class="h-14 rounded-2xl"
            disabled={!receipt}
            loading={printingReceipt}
            onclick={printReceipt}
          >
            <Icon name="printer" size={20} />{m.common_print()}
          </Button>
          {#if canSend}
            <!-- WhatsApp receipts return with the bill_v1 template (WA-09/10). -->
            <Button
              variant="secondary"
              class="h-14 rounded-2xl"
              aria-expanded={sendOpen === 'email'}
              onclick={() => openSend('email')}
            >
              <Icon name="mail" size={20} />{m.pos_success_email()}
            </Button>
          {/if}
          {#if canAlter}
            <!-- RX-49: take a garment from this sale in for alteration. -->
            <Button
              variant="secondary"
              class="h-14 rounded-2xl"
              onclick={() => (alterOpen = true)}
              data-till-add-alteration
            >
              <Icon name="alterations" size={20} />{m.orders_alt_add()}
            </Button>
          {/if}
          {#if canPrintKot}
            <!-- CQ-22 (A-18): KOT kept (kitchens say it), explained on hover/focus. -->
            <Tooltip content={m.pos_kot_hint()}>
              {#snippet trigger(props)}
                <Button
                  {...props}
                  variant="secondary"
                  class="h-14 rounded-2xl"
                  disabled={printingKot}
                  onclick={onPrintKot}
                >
                  <Icon name="kitchen" size={20} />{kotPrinted
                    ? m.pos_kot_reprint()
                    : m.pos_kot_print()}
                </Button>
              {/snippet}
            </Tooltip>
          {/if}
        </div>
        {#if sendOpen}
          <form class="flex animate-rise items-end gap-2" onsubmit={send}>
            <Field.Root class="flex-1" required>
              <Field.Label
                >{sendOpen === 'whatsapp'
                  ? m.pos_success_whatsapp_number()
                  : m.pos_success_email_address()}</Field.Label
              >
              <Input
                bind:value={recipient}
                type={sendOpen === 'email' ? 'email' : 'tel'}
                inputmode={sendOpen === 'email' ? 'email' : 'tel'}
                autocomplete="off"
                class="h-12"
              />
            </Field.Root>
            <Button type="submit" class="h-12" disabled={sending || !recipient.trim()}
              >{sending ? m.pos_success_sending() : m.common_send()}</Button
            >
          </form>
        {/if}
        <Button
          variant="link"
          class="h-12 self-center px-0"
          disabled={!receipt && !receiptError}
          onclick={() => (viewOpen = true)}
        >
          {m.pos_success_view_receipt()}
        </Button>
        <!-- QA P2-1: a split bill also has each share's own receipt. -->
        {#if receipt}<SplitReceipts {receipt} {timezone} />{/if}
      </div>

      <Button
        bind:ref={newRef}
        class="h-16 justify-between rounded-2xl px-5 text-lg font-semibold shadow-sm"
        onclick={onNewOrder}
      >
        {m.pos_new_order({ vertical: businessVertical() })}
        {#if showKeys}<Kbd
            class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground"
            >{m.pos_key_enter()}</Kbd
          >{:else}<Icon name="arrow-right" size={20} />{/if}
      </Button>
      <p class="-mt-4 text-center text-sm text-muted-foreground">
        {m.pos_success_tap_next()}
      </p>
    </div>
  </div>
</div>

<!-- Off screen: what Print sends to the printer. -->
<div
  aria-hidden="true"
  class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
>
  {#if receipt}<ReceiptDocument {receipt} {timezone} bind:ref={printRef} />{/if}
</div>

{#if canAlter}
  <AlterationDialog
    bind:open={alterOpen}
    {client}
    {businessId}
    {businessName}
    {timezone}
    {tenant}
    order={{ id: order.id, customerId: order.customerId ?? null, lines: order.lines }}
    {serviceItems}
  />
{/if}

<Sheet.Root open={viewOpen} onOpenChange={(o) => (viewOpen = o)}>
  <Sheet.Content side="right" class="w-[min(24rem,100%-2rem)]">
    <Sheet.Header class="pr-12">
      <Sheet.Title>{m.pos_receipt_title()}</Sheet.Title>
      <Sheet.Description>{m.pos_order_short({ number: short })}</Sheet.Description>
    </Sheet.Header>
    {#if receipt}
      <ReceiptDocument {receipt} {timezone} />
    {:else if receiptError}
      <p class="text-sm text-muted-foreground">{receiptError}</p>
    {:else}
      <div class="flex flex-col gap-2" aria-busy="true">
        <Skeleton class="h-4 w-40" /><Skeleton class="h-32 w-full" />
      </div>
    {/if}
  </Sheet.Content>
</Sheet.Root>

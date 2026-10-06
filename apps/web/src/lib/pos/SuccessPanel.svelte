<script lang="ts">
  import {
    fetchOrderReceipt,
    sendReceipt,
    shortOrderNumber,
    toPresentedError,
    type PosCustomer,
    type PosOrder,
    type PosReceipt,
    type ReceiptChannel,
  } from '@ocopus/client-core';
  import { Button, Field, Icon, Input, Kbd, Sheet, Skeleton, toast } from '@ocopus/ui';
  import { onMount } from 'svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { money } from './money';
  import { printElement } from './print';
  import ReceiptDocument from './ReceiptDocument.svelte';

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
    customer: PosCustomer | null;
    timezone: string;
    canSend: boolean;
    canPrintKot: boolean;
    kotPrinted: boolean;
    printingKot: boolean;
    showKeys: boolean;
    onPrintKot: () => void;
    onNewOrder: () => void;
  }

  let {
    order,
    businessId,
    changeMinor,
    customer,
    timezone,
    canSend,
    canPrintKot,
    kotPrinted,
    printingKot,
    showKeys,
    onPrintKot,
    onNewOrder,
  }: Props = $props();

  const client = browserStaffClient();
  const m = (minor: bigint) => money(minor, order.currency);
  const number = $derived(order.orderNumber);
  const short = $derived(shortOrderNumber(number));
  const head = $derived(
    number.endsWith(short) ? number.slice(0, number.length - short.length) : '',
  );

  let receipt = $state.raw<PosReceipt | null>(null);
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

  function openSend(channel: ReceiptChannel) {
    sendOpen = sendOpen === channel ? null : channel;
    recipient = channel === 'whatsapp' ? (customer?.phone ?? '') : '';
  }

  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!sendOpen || !recipient.trim()) return;
    sending = true;
    try {
      await sendReceipt(client, businessId, order.id, sendOpen, recipient.trim());
      toast.success(sendOpen === 'whatsapp' ? 'Receipt sent on WhatsApp' : 'Receipt emailed');
      sendOpen = null;
    } catch (e) {
      toast.error("Couldn't send the receipt", { description: toPresentedError(e).message });
    } finally {
      sending = false;
    }
  }
</script>

<div
  class="flex h-full min-h-0 animate-panel-in flex-col bg-background"
  role="region"
  aria-label="Paid"
>
  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-8 sm:px-8">
    <div class="mx-auto flex max-w-xl flex-col gap-8">
      <div class="flex animate-rise flex-col gap-3">
        <span
          class="flex size-12 items-center justify-center rounded-full bg-success-soft text-success"
          aria-hidden="true"
        >
          <svg
            viewBox="0 0 24 24"
            class="size-7"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" stroke-dasharray="24" class="animate-draw" />
          </svg>
        </span>
        <h2 class="text-2xl font-semibold tracking-tight text-foreground">
          Paid <span class="tabular-nums">{m(order.pricing.totalMinor)}</span>
        </h2>
        <p class="font-mono text-base text-muted-foreground" aria-label="Order {short}">
          {head}<span class="text-2xl leading-8 font-semibold text-foreground">{short}</span>
        </p>
      </div>

      {#if changeMinor !== null}
        <div class="flex flex-col gap-1 border-y py-5" aria-live="polite">
          <span class="text-base text-muted-foreground">Change to give</span>
          <span
            class="text-[2.5rem] leading-[3rem] font-bold text-foreground tabular-nums"
            data-change>{m(changeMinor)}</span
          >
        </div>
      {/if}

      <div class="flex flex-col gap-3">
        <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Button class="h-14" disabled={!receipt} onclick={() => printElement(printRef)}>
            <Icon name="printer" size={20} />Print
          </Button>
          {#if canSend}
            <Button
              variant="outline"
              class="h-14"
              aria-expanded={sendOpen === 'whatsapp'}
              onclick={() => openSend('whatsapp')}
            >
              <Icon name="chat" size={20} />WhatsApp
            </Button>
            <Button
              variant="outline"
              class="h-14"
              aria-expanded={sendOpen === 'email'}
              onclick={() => openSend('email')}
            >
              <Icon name="mail" size={20} />Email
            </Button>
          {/if}
          {#if canPrintKot}
            <Button variant="outline" class="h-14" disabled={printingKot} onclick={onPrintKot}>
              <Icon name="kitchen" size={20} />{kotPrinted ? 'Reprint KOT' : 'Print KOT'}
            </Button>
          {/if}
        </div>
        {#if sendOpen}
          <form class="flex animate-rise items-end gap-2" onsubmit={send}>
            <Field.Root class="flex-1" required>
              <Field.Label
                >{sendOpen === 'whatsapp' ? 'WhatsApp number' : 'Email address'}</Field.Label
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
              >{sending ? 'Sending…' : 'Send'}</Button
            >
          </form>
        {/if}
        <Button
          variant="link"
          class="h-12 self-start px-0"
          disabled={!receipt && !receiptError}
          onclick={() => (viewOpen = true)}
        >
          View receipt
        </Button>
      </div>

      <Button
        variant="ghost"
        bind:ref={newRef}
        class="h-16 justify-between rounded-2xl border px-5 text-lg"
        onclick={onNewOrder}
      >
        New order
        {#if showKeys}<Kbd>Enter</Kbd>{:else}<Icon name="arrow-right" size={20} />{/if}
      </Button>
      <p class="-mt-5 text-sm text-muted-foreground">
        Or tap the next item to start straight away.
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

<Sheet.Root open={viewOpen} onOpenChange={(o) => (viewOpen = o)}>
  <Sheet.Content side="right" class="w-[min(24rem,100%-2rem)]">
    <Sheet.Header class="pr-12">
      <Sheet.Title>Receipt</Sheet.Title>
      <Sheet.Description>Order {short}</Sheet.Description>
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

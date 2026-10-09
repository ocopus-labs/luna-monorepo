<script lang="ts">
  import {
    fetchOrderReceipt,
    fetchReceiptDeliveries,
    sendReceipt,
    toPresentedError,
    type PolicyClient,
    type ReceiptChannel,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { Button, ErrorState, Field, Icon, Input, Skeleton, toast } from '@ocopus/ui';
  import { printElement } from '$lib/pos/print';
  import ReceiptDocument from '$lib/pos/ReceiptDocument.svelte';
  import { timeLabel } from '../format';

  /**
   * The order's receipt (ORD-FR-67, -68; POS-FR-49..51): the per-order
   * receipt listing every payment, printed in-page (no pop-up), or sent by
   * email or WhatsApp (`SendReceiptDto {channel, recipient}`), with what was
   * already sent. Reads are uncached. `autoPrint` (the order link's
   * `?print=true`) prints once when the receipt has loaded.
   */
  interface Props {
    businessId: string;
    orderId: string;
    client: PolicyClient;
    timezone: string;
    /** Settled money on the order: without it there is nothing to print. */
    hasPayment: boolean;
    canSend: boolean;
    autoPrint: boolean;
    onAutoPrinted: () => void;
  }
  let {
    businessId,
    orderId,
    client,
    timezone,
    hasPayment,
    canSend,
    autoPrint,
    onAutoPrinted,
  }: Props = $props();
  const queryClient = useQueryClient();

  const receiptKey = $derived(['biz', businessId, 'orders', 'receipt', orderId] as const);
  const deliveriesKey = $derived([
    'biz',
    businessId,
    'orders',
    'receipt-deliveries',
    orderId,
  ] as const);
  const receipt = createQuery(() => ({
    queryKey: receiptKey,
    queryFn: () => fetchOrderReceipt(client, businessId, orderId),
    enabled: hasPayment,
    staleTime: 0,
  }));
  const deliveries = createQuery(() => ({
    queryKey: deliveriesKey,
    queryFn: () => fetchReceiptDeliveries(client, businessId, orderId),
    enabled: hasPayment && canSend,
    staleTime: 0,
  }));

  let printRef = $state<HTMLElement | null>(null);
  function print() {
    if (!receipt.data) return;
    printElement(printRef);
  }

  // ?print=true: once, after the receipt is on the page.
  let autoDone = false;
  $effect(() => {
    if (!autoPrint || autoDone) return;
    if (!hasPayment) {
      autoDone = true;
      onAutoPrinted();
      toast.info('Nothing to print yet', {
        description: 'This order has no payment, so it has no receipt.',
      });
      return;
    }
    if (!receipt.data || !printRef) return;
    autoDone = true;
    onAutoPrinted();
    queueMicrotask(print);
  });

  let channel = $state<ReceiptChannel | null>(null);
  let recipient = $state('');
  let sending = $state(false);
  function choose(c: ReceiptChannel) {
    channel = channel === c ? null : c;
    recipient = '';
  }
  async function send(event: SubmitEvent) {
    event.preventDefault();
    if (!channel || !recipient.trim() || sending) return;
    sending = true;
    try {
      await sendReceipt(client, businessId, orderId, channel, recipient.trim());
      toast.success(channel === 'whatsapp' ? 'Receipt sent on WhatsApp' : 'Receipt emailed');
      channel = null;
      recipient = '';
    } catch (e) {
      toast.error("Couldn't send the receipt", { description: toPresentedError(e).message });
    } finally {
      sending = false;
      void queryClient.invalidateQueries({ queryKey: deliveriesKey });
    }
  }

  const CHANNEL = { email: 'Email', whatsapp: 'WhatsApp' } as Record<string, string>;
</script>

<section aria-labelledby="receipt-h" class="flex flex-col gap-3">
  <h2 id="receipt-h" class="border-b pb-3 text-base font-semibold text-foreground">Receipt</h2>
  {#if !hasPayment}
    <p class="text-sm text-muted-foreground">The receipt is ready once a payment is recorded.</p>
  {:else if receipt.isPending}
    <Skeleton class="h-12 w-full" />
  {:else if receipt.isError}
    <ErrorState
      level={3}
      title="Couldn't load the receipt"
      message={toPresentedError(receipt.error).message}
      onRetry={() => receipt.refetch()}
      class="items-start text-left"
    />
  {:else}
    <div class="grid grid-cols-3 gap-2">
      <Button variant="outline" size="touch" onclick={print}><Icon name="printer" />Print</Button>
      {#if canSend}
        <Button
          variant="outline"
          size="touch"
          aria-expanded={channel === 'whatsapp'}
          onclick={() => choose('whatsapp')}><Icon name="chat" />WhatsApp</Button
        >
        <Button
          variant="outline"
          size="touch"
          aria-expanded={channel === 'email'}
          onclick={() => choose('email')}><Icon name="mail" />Email</Button
        >
      {/if}
    </div>
    {#if channel}
      <form class="flex items-end gap-2" onsubmit={send}>
        <Field.Root class="flex-1" required>
          <Field.Label>{channel === 'whatsapp' ? 'WhatsApp number' : 'Email address'}</Field.Label>
          <Input
            bind:value={recipient}
            type={channel === 'email' ? 'email' : 'tel'}
            inputmode={channel === 'email' ? 'email' : 'tel'}
            autocomplete="off"
            maxlength={320}
            class="h-12"
          />
        </Field.Root>
        <Button type="submit" size="touch" disabled={sending || !recipient.trim()}
          >{sending ? 'Sending…' : 'Send'}</Button
        >
      </form>
    {/if}
    {#if canSend && deliveries.data && deliveries.data.length > 0}
      <ul
        class="flex flex-col divide-y text-[0.8125rem] text-muted-foreground"
        aria-label="Receipts sent"
      >
        {#each deliveries.data as d (d.id)}
          <li class="flex items-center justify-between gap-3 py-2">
            <span>{CHANNEL[d.channel] ?? d.channel} to {d.recipientHint}</span>
            <span class="tabular-nums"
              >{d.status === 'failed' ? 'Failed · ' : ''}{timeLabel(d.at, timezone)}</span
            >
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<!-- Off screen: what Print sends to the printer. -->
<div
  aria-hidden="true"
  class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
>
  {#if receipt.data}<ReceiptDocument receipt={receipt.data} {timezone} bind:ref={printRef} />{/if}
</div>

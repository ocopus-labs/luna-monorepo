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
  import { m } from '@ocopus/i18n/messages';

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
      toast.info(m.orders_receipt_nothing_to_print(), {
        description: m.orders_receipt_no_payment(),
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
      toast.success(m.orders_receipt_emailed());
      channel = null;
      recipient = '';
    } catch (e) {
      toast.error(m.orders_receipt_send_failed(), { description: toPresentedError(e).message });
    } finally {
      sending = false;
      void queryClient.invalidateQueries({ queryKey: deliveriesKey });
    }
  }

  const channelName = (c: string): string =>
    c === 'email' ? m.orders_receipt_email() : c === 'whatsapp' ? 'WhatsApp' : c;
</script>

<section aria-labelledby="receipt-h" class="flex flex-col gap-3">
  <h2 id="receipt-h" class="border-b pb-3 text-base font-semibold text-foreground">
    {m.orders_receipt_title()}
  </h2>
  {#if !hasPayment}
    <p class="text-sm text-muted-foreground">{m.orders_receipt_ready_after_payment()}</p>
  {:else if receipt.isPending}
    <Skeleton class="h-12 w-full" />
  {:else if receipt.isError}
    <ErrorState
      level={3}
      title={m.orders_receipt_load_failed()}
      message={toPresentedError(receipt.error).message}
      onRetry={() => receipt.refetch()}
      class="items-start text-left"
    />
  {:else}
    <!-- WhatsApp receipts are back with the bill_v1 template (WA-09/10). -->
    <div class={canSend ? 'grid grid-cols-2 gap-2' : 'grid gap-2'}>
      <Button variant="outline" size="touch" onclick={print}
        ><Icon name="printer" />{m.common_print()}</Button
      >
      {#if canSend}
        <Button
          variant="outline"
          size="touch"
          aria-expanded={channel === 'email'}
          onclick={() => choose('email')}><Icon name="mail" />{m.orders_receipt_email()}</Button
        >
      {/if}
    </div>
    {#if channel}
      <form class="flex items-end gap-2" onsubmit={send}>
        <Field.Root class="flex-1" required>
          <Field.Label
            >{channel === 'whatsapp'
              ? m.orders_receipt_whatsapp_number()
              : m.orders_receipt_email_address()}</Field.Label
          >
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
          >{sending ? m.orders_receipt_sending() : m.common_send()}</Button
        >
      </form>
    {/if}
    {#if canSend && deliveries.data && deliveries.data.length > 0}
      <ul
        class="flex flex-col divide-y text-[0.8125rem] text-muted-foreground"
        aria-label={m.orders_receipt_sent_list()}
      >
        {#each deliveries.data as d (d.id)}
          <li class="flex items-center justify-between gap-3 py-2">
            <span
              >{m.orders_receipt_sent_to({
                channel: channelName(d.channel),
                recipient: d.recipientHint,
              })}</span
            >
            <span class="tabular-nums"
              >{d.status === 'failed'
                ? m.orders_receipt_failed({ time: timeLabel(d.at, timezone) })
                : timeLabel(d.at, timezone)}</span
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

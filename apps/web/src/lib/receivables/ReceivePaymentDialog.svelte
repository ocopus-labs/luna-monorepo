<script lang="ts">
  import {
    createCustomerReceipt,
    toMinorUnits,
    toPresentedError,
    type CustomerReceiptResult,
    type PolicyClient,
  } from '@ocopus/client-core';
  import type {
    CustomerReceiptCashDestination,
    CustomerReceiptMethod,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Dialog,
    Field,
    Input,
    MoneyInput,
    SegmentedControl,
    Select,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { receiptMethodLabel, receiptMethodOptions } from './format';

  /**
   * Receive a payment against a customer's account (RX-31). The server
   * allocates it to the oldest bills first (what is left stays as an
   * advance) and checks every amount; cash may go into the till's open
   * drawer or cash in hand. One key per attempt, resent on a retry. Online
   * only (a receipt is never captured offline).
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    customerId: string;
    customerName: string;
    currency: string;
    /** QA-F3: offer "into the drawer" (not to the accountant). */
    drawer?: boolean;
    onRecorded: (result: CustomerReceiptResult) => void;
  }
  let {
    open = $bindable(false),
    client,
    businessId,
    customerId,
    customerName,
    currency,
    drawer = true,
    onRecorded,
  }: Props = $props();

  let amount = $state('');
  let method = $state<CustomerReceiptMethod>('upi');
  let into = $state<CustomerReceiptCashDestination>('cash_in_hand');
  let reference = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state('');

  $effect(() => {
    if (open) {
      amount = '';
      method = 'upi';
      into = 'cash_in_hand';
      reference = '';
      touched = false;
      error = null;
      attemptKey = crypto.randomUUID();
    }
  });

  const minor = $derived.by(() => {
    try {
      return amount.trim() ? toMinorUnits(amount, currency) : null;
    } catch {
      return null;
    }
  });
  const invalid = $derived(minor === null || minor <= 0n);
  const needsRef = $derived(method === 'cheque' && !reference.trim());

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || needsRef || busy) return;
    busy = true;
    error = null;
    try {
      const result = await createCustomerReceipt(client, businessId, {
        customerId,
        amount: Number(amount),
        method,
        ...(method === 'cash' ? { receivedInto: into } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        idempotencyKey: attemptKey,
      });
      open = false;
      onRecorded(result);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate data-receive-payment>
      <Dialog.Header>
        <Dialog.Title>{m.finance_recv_receive_title({ name: customerName })}</Dialog.Title>
        <Dialog.Description>{m.finance_recv_alloc_hint()}</Dialog.Description>
      </Dialog.Header>
      <Field.Root invalid={touched && invalid} required>
        <Field.Label>{m.finance_recv_amount()}</Field.Label>
        <MoneyInput bind:value={amount} {currency} class="h-12 text-lg" />
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.finance_recv_method()}</Field.Label>
        <Select
          aria-label={`${m.finance_recv_method()}: ${receiptMethodLabel(method)}`}
          value={method}
          options={receiptMethodOptions()}
          onValueChange={(v) => (method = v as CustomerReceiptMethod)}
        />
      </Field.Root>
      {#if method === 'cash' && drawer}
        <Field.Root>
          <Field.Label>{m.finance_recv_into()}</Field.Label>
          <SegmentedControl
            value={into}
            options={[
              { value: 'cash_in_hand', label: m.finance_recv_into_hand() },
              { value: 'cash_drawer', label: m.finance_recv_into_drawer() },
            ]}
            onValueChange={(v) => (into = v as CustomerReceiptCashDestination)}
            size="touch"
          />
        </Field.Root>
      {/if}
      <Field.Root invalid={touched && needsRef}>
        <Field.Label>{m.finance_recv_reference()}</Field.Label>
        <Input bind:value={reference} maxlength={64} autocomplete="off" class="h-12" />
      </Field.Root>
      {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" disabled={busy} aria-busy={busy}
          >{m.finance_recv_record()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

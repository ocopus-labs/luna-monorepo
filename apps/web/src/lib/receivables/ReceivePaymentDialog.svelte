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
    Switch,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { receiptMethodLabel, receiptMethodOptions } from './format';

  /**
   * Receive a payment against a customer's account (RX-31). The server
   * allocates it to the oldest bills first (what is left stays as an
   * advance) and checks every amount; cash may go into the till's open
   * drawer or cash in hand. One key per attempt, resent on a retry. Online
   * only (a receipt is never captured offline). RX-31b: it may be dated
   * back (never past the business's today; a closed month is refused by
   * the server with PERIOD_CLOSED) and kept as an advance (no allocation)
   * to apply to bills later.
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
    /** The business's today (`YYYY-MM-DD`, from the server): the latest date allowed. */
    today?: string;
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
    today,
    onRecorded,
  }: Props = $props();

  let amount = $state('');
  let method = $state<CustomerReceiptMethod>('upi');
  let into = $state<CustomerReceiptCashDestination>('cash_in_hand');
  let reference = $state('');
  let receivedOn = $state('');
  let advance = $state(false);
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
      receivedOn = '';
      advance = false;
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
  const intoDrawer = $derived(method === 'cash' && drawer && into === 'cash_drawer');
  const futureDate = $derived(!!receivedOn && !!today && receivedOn > today);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || needsRef || futureDate || busy) return;
    busy = true;
    error = null;
    try {
      const result = await createCustomerReceipt(client, businessId, {
        customerId,
        amount: Number(amount),
        method,
        ...(method === 'cash' ? { receivedInto: into } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        // Drawer cash is always today: a date picked before is not sent.
        ...(receivedOn && !intoDrawer ? { receivedOn } : {}),
        ...(advance ? { allocations: [] } : {}),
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
      <Field.Root invalid={touched && futureDate}>
        <Field.Label>{m.finance_recv_received_on()}</Field.Label>
        <Input
          type="date"
          value={intoDrawer ? '' : receivedOn}
          oninput={(e) => (receivedOn = e.currentTarget.value)}
          max={today}
          disabled={intoDrawer}
          class="h-12"
        />
        <Field.Description
          >{intoDrawer
            ? m.finance_recv_received_on_drawer()
            : m.finance_recv_received_on_help()}</Field.Description
        >
        <Field.Error
          message={touched && futureDate ? m.finance_recv_received_on_future() : undefined}
        />
      </Field.Root>
      <Field.Root orientation="horizontal" class="items-start justify-between gap-4">
        <div class="flex flex-col gap-1">
          <Field.Label>{m.finance_recv_keep_advance()}</Field.Label>
          <Field.Description>{m.finance_recv_keep_advance_help()}</Field.Description>
        </div>
        <Switch bind:checked={advance} />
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

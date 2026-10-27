<script lang="ts">
  import {
    topUpWallet,
    toMinorUnits,
    toPresentedError,
    type PolicyClient,
    type StoredValueFundingMethod,
    type WalletTopUpResult,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Field, Input, MoneyInput, SegmentedControl } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { FUNDING_METHODS, fundingMethodLabel } from './format';

  /**
   * Top up a customer's store credit (RX-48): money in at the counter, cash
   * into the open drawer, card or UPI with an optional reference. No GST: it
   * is stored value (the goods are taxed when it is spent). One key per
   * attempt, resent on a retry. Online only.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    customerId: string;
    customerName: string;
    currency: string;
    onDone: (result: WalletTopUpResult) => void;
  }
  let {
    open = $bindable(false),
    client,
    businessId,
    customerId,
    customerName,
    currency,
    onDone,
  }: Props = $props();

  let amount = $state('');
  let method = $state<StoredValueFundingMethod>('cash');
  let reference = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state('');

  $effect(() => {
    if (open) {
      amount = '';
      method = 'cash';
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
  const invalid = $derived(minor === null || minor < 100n);
  const badRef = $derived(!!reference.trim() && !/^[A-Za-z0-9/-]{1,64}$/.test(reference.trim()));

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || badRef || busy) return;
    busy = true;
    error = null;
    try {
      const result = await topUpWallet(client, businessId, customerId, {
        amount: Number(amount),
        method,
        ...(method !== 'cash' && reference.trim() ? { reference: reference.trim() } : {}),
        idempotencyKey: attemptKey,
      });
      open = false;
      onDone(result);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    <form class="flex flex-col gap-5" onsubmit={submit} novalidate data-wallet-top-up>
      <Dialog.Header>
        <Dialog.Title>{m.finance_sv_topup_title({ name: customerName })}</Dialog.Title>
        <Dialog.Description>{m.finance_sv_topup_desc()}</Dialog.Description>
      </Dialog.Header>
      <Field.Root invalid={touched && invalid} required>
        <Field.Label>{m.finance_sv_amount()}</Field.Label>
        <MoneyInput bind:value={amount} {currency} class="h-12 text-lg" />
        {#if touched && invalid}<Field.Error>{m.finance_sv_amount_invalid()}</Field.Error>{/if}
      </Field.Root>
      <Field.Root>
        <Field.Label>{m.finance_sv_method()}</Field.Label>
        <SegmentedControl
          value={method}
          options={FUNDING_METHODS.map((v) => ({ value: v, label: fundingMethodLabel(v) }))}
          onValueChange={(v) => (method = v as StoredValueFundingMethod)}
          size="touch"
        />
        {#if method === 'cash'}<Field.Description
            >{m.finance_sv_cash_drawer_hint()}</Field.Description
          >{/if}
      </Field.Root>
      {#if method !== 'cash'}
        <Field.Root invalid={touched && badRef}>
          <Field.Label>{m.finance_sv_reference()}</Field.Label>
          <Input bind:value={reference} maxlength={64} autocomplete="off" class="h-12" />
        </Field.Root>
      {/if}
      {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" disabled={busy} aria-busy={busy}
          >{m.finance_sv_topup_record()}</Button
        >
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>

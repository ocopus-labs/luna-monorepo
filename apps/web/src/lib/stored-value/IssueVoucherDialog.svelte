<script lang="ts">
  import {
    issueGiftVoucher,
    toMinorUnits,
    toPresentedError,
    type IssuedGiftVoucher,
    type PolicyClient,
    type StoredValueFundingMethod,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Field, Input, MoneyInput, SegmentedControl } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { FUNDING_METHODS, fundingMethodLabel } from './format';
  import VoucherCodePanel from './VoucherCodePanel.svelte';

  /**
   * Sell a gift voucher (RX-48): its value, how it was paid (cash into the
   * open drawer, card or UPI) and an optional last day. No GST at sale: a
   * voucher is an actionable claim (CBIC Circular 243/37/2024-GST); the goods
   * are taxed when it is spent. The code comes back once and is shown with
   * Print and Copy; a replay of a lost response has no code (replace it from
   * the voucher's page). One key per attempt. Online only.
   */
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    businessName: string;
    currency: string;
    timezone: string;
    onIssued?: (result: IssuedGiftVoucher) => void;
  }
  let {
    open = $bindable(false),
    client,
    businessId,
    businessName,
    currency,
    timezone,
    onIssued,
  }: Props = $props();

  let amount = $state('');
  let method = $state<StoredValueFundingMethod>('cash');
  let reference = $state('');
  let expiresOn = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let attemptKey = $state('');
  let issued = $state.raw<IssuedGiftVoucher | null>(null);

  $effect(() => {
    if (open) {
      amount = '';
      method = 'cash';
      reference = '';
      expiresOn = '';
      touched = false;
      error = null;
      issued = null;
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
  const today = new Date().toISOString().slice(0, 10);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || badRef || busy) return;
    busy = true;
    error = null;
    try {
      issued = await issueGiftVoucher(client, businessId, {
        amount: Number(amount),
        method,
        ...(method !== 'cash' && reference.trim() ? { reference: reference.trim() } : {}),
        ...(expiresOn ? { expiresOn } : {}),
        idempotencyKey: attemptKey,
      });
      onIssued?.(issued);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-md">
    {#if issued}
      <div class="flex flex-col gap-5" data-voucher-issued>
        <Dialog.Header>
          <Dialog.Title>{m.finance_sv_issued_title({ number: issued.voucher.number })}</Dialog.Title
          >
        </Dialog.Header>
        {#if issued.code}
          <VoucherCodePanel voucher={issued.voucher} code={issued.code} {businessName} {timezone} />
        {:else}
          <Alert tone="warning" role="status">{m.finance_sv_issued_no_code()}</Alert>
        {/if}
        <Dialog.Footer>
          <Button size="touch" onclick={() => (open = false)}>{m.common_done()}</Button>
        </Dialog.Footer>
      </div>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate data-issue-voucher>
        <Dialog.Header>
          <Dialog.Title>{m.finance_sv_issue_title()}</Dialog.Title>
          <Dialog.Description>{m.finance_sv_issue_desc()}</Dialog.Description>
        </Dialog.Header>
        <Field.Root invalid={touched && invalid} required>
          <Field.Label>{m.finance_sv_voucher_value()}</Field.Label>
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
        <Field.Root>
          <Field.Label>{m.finance_sv_expires_on()}</Field.Label>
          <Input type="date" bind:value={expiresOn} min={today} class="h-12 w-full sm:w-56" />
          <Field.Description>{m.finance_sv_expires_on_hint()}</Field.Description>
        </Field.Root>
        {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={() => (open = false)}
            >{m.common_cancel()}</Button
          >
          <Button type="submit" size="touch" disabled={busy} aria-busy={busy} data-issue-submit
            >{m.finance_sv_issue_submit()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

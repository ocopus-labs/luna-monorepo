<script lang="ts">
  import {
    ApiError,
    RefundAttemptLockedError,
    fromMinorUnits,
    outcomeUnknown,
    refundAttempts,
    refundPayment,
    toMinorUnits,
    toPresentedError,
    type PaymentView,
    type PolicyClient,
    type RefundMethod,
  } from '@ocopus/client-core';
  import { Alert, Button, Dialog, Field, MoneyInput, Spinner, TenderTiles, cn, type TenderOption } from '@ocopus/ui';
  import { money } from '$lib/pos/money';
  import { tenderLabel } from '$lib/pos/tenders';
  import ReasonField from '../ReasonField.svelte';

  /**
   * Refund one payment (orders-kds-brief §8.2; ORD-FR-31..36). Step 1: the
   * amount (prefilled with, and capped at, what's left), where the money goes
   * and an optional reason. Step 2 names the method and what happens next,
   * then sends. One idempotency key per attempt from the shared store, resent
   * on every retry; after an unknown outcome the dialog stays on "Checking
   * refund…" and retries the same key, and reopening resumes it. A pending
   * gateway refund closes the dialog and the payment shows it as pending.
   */
  interface Props {
    open: boolean;
    payment: PaymentView;
    remainingMinor: bigint;
    /** Prefill (e.g. a "Refund ₹x due" excess). */
    suggestedMinor?: bigint | null;
    businessId: string;
    client: PolicyClient;
    onDone: () => void;
  }
  let { open = $bindable(false), payment, remainingMinor, suggestedMinor = null, businessId, client, onDone }: Props =
    $props();

  const currency = $derived(payment.currency);
  const gateway = $derived(payment.gateway === 'razorpay' || payment.gateway === 'stripe' ? payment.gateway : null);
  const methodOptions = $derived<TenderOption[]>([
    ...(gateway
      ? [{ value: 'original', label: `Back to ${gateway === 'stripe' ? 'card' : 'Razorpay'}`, icon: 'refund' as const }]
      : []),
    { value: 'cash', label: 'Cash', icon: 'cash' },
    { value: 'upi', label: 'UPI', icon: 'qr' },
    { value: 'card', label: 'Card', icon: 'card' },
    { value: 'other', label: 'Other', icon: 'more' },
  ]);

  let step = $state<'form' | 'confirm' | 'checking'>('form');
  let amountText = $state('');
  let method = $state<RefundMethod>('cash');
  let reason = $state('');
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const amountMinor = $derived.by(() => {
    try {
      return amountText.trim() ? toMinorUnits(amountText, currency) : 0n;
    } catch {
      return 0n;
    }
  });
  const amountError = $derived(
    amountMinor <= 0n
      ? 'Enter an amount.'
      : amountMinor > remainingMinor
        ? `Up to ${money(remainingMinor, currency)} can be refunded.`
        : null,
  );

  // Reset or resume when the dialog opens.
  $effect(() => {
    if (!open) return;
    const pending = refundAttempts.get(payment.id);
    if (pending?.unknown) {
      amountText = fromMinorUnits(pending.amountMinor, currency);
      method = pending.method as RefundMethod;
      reason = pending.reason;
      step = 'checking';
      void send();
      return;
    }
    const start = suggestedMinor && suggestedMinor > 0n && suggestedMinor <= remainingMinor ? suggestedMinor : remainingMinor;
    amountText = fromMinorUnits(start, currency);
    method = gateway ? 'original' : 'cash';
    reason = '';
    step = 'form';
    failure = null;
  });
  $effect(() => () => {
    if (retryTimer) clearTimeout(retryTimer);
  });

  const methodName = $derived(
    method === 'original'
      ? `back to the customer's ${gateway === 'stripe' ? 'card' : 'account'}`
      : method === 'other'
        ? 'another way'
        : method === 'cash'
          ? 'in cash'
          : `by ${tenderLabel(method)}`,
  );
  const nextStep = $derived(
    method === 'original'
      ? 'It goes back through the gateway. The customer usually sees it in 5–7 working days.'
      : method === 'cash'
        ? `Hand ${money(amountMinor, currency)} in cash to the customer.`
        : `Send ${money(amountMinor, currency)} to the customer, then keep the reference for your records.`,
  );

  let backoff = 1000;
  async function send() {
    if (busy) return;
    let attempt;
    try {
      attempt = refundAttempts.begin({ paymentId: payment.id, amountMinor, method, reason: reason.trim() });
    } catch (e) {
      if (e instanceof RefundAttemptLockedError) {
        step = 'checking';
        return;
      }
      throw e;
    }
    busy = true;
    failure = null;
    try {
      await refundPayment(client, businessId, {
        paymentId: payment.id,
        amountMinor: attempt.amountMinor,
        currency,
        method: attempt.method as RefundMethod,
        gateway,
        reason: attempt.reason,
        idempotencyKey: attempt.key,
      });
      refundAttempts.settle(payment.id);
      backoff = 1000;
      open = false;
      onDone();
      const { toast } = await import('@ocopus/ui');
      toast.success(`Refunded ${money(attempt.amountMinor, currency)} ${methodName}`);
    } catch (e) {
      if (outcomeUnknown(e)) {
        refundAttempts.markUnknown(payment.id);
        step = 'checking';
        retryTimer = setTimeout(() => {
          busy = false;
          void send();
        }, backoff);
        backoff = Math.min(backoff * 2, 15_000);
        return;
      }
      if (e instanceof ApiError && (e.code === 'GATEWAY_REFUND_PENDING' || e.code === 'REFUND_IN_PROGRESS')) {
        refundAttempts.settle(payment.id);
        open = false;
        onDone();
        return;
      }
      if (e instanceof ApiError && e.status === 429) {
        failure = `Too many refunds at once. Try again in ${e.retryAfterSeconds ?? 2} s.`;
        step = 'confirm';
        return;
      }
      refundAttempts.settle(payment.id);
      step = 'confirm';
      failure =
        e instanceof ApiError && e.code === 'GATEWAY_REFUND_FAILED'
          ? `Nothing was refunded: ${toPresentedError(e).message}`
          : toPresentedError(e).message;
      onDone();
    } finally {
      if (step !== 'checking') busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg" showClose={step !== 'checking' || !busy}>
    {#if step === 'checking'}
      <Dialog.Header>
        <Dialog.Title>Checking refund…</Dialog.Title>
        <Dialog.Description>
          We didn't hear back about refunding {money(amountMinor, currency)}. Checking again with the same request, so it
          can't be refunded twice.
        </Dialog.Description>
      </Dialog.Header>
      <p class="flex items-center gap-3 text-sm text-muted-foreground"><Spinner class="size-5" />Still checking</p>
    {:else if step === 'confirm'}
      <Dialog.Header>
        <Dialog.Title>Refund {money(amountMinor, currency)} {methodName}</Dialog.Title>
        <Dialog.Description>{nextStep}</Dialog.Description>
      </Dialog.Header>
      <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <dt class="text-muted-foreground">Payment</dt>
        <dd class="tabular-nums">{tenderLabel(payment.method)} · {money(payment.amountMinor, currency)}</dd>
        {#if reason.trim()}<dt class="text-muted-foreground">Reason</dt><dd>{reason.trim()}</dd>{/if}
      </dl>
      {#if failure}<Alert tone="destructive" title={failure} />{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" disabled={busy} onclick={() => (step = 'form')}>Back</Button>
        <Button variant="destructive" size="touch" disabled={busy} aria-busy={busy} onclick={send}>
          {busy ? 'Refunding…' : `Refund ${money(amountMinor, currency)}`}
        </Button>
      </Dialog.Footer>
    {:else}
      <Dialog.Header>
        <Dialog.Title>Refund {tenderLabel(payment.method)} payment</Dialog.Title>
        <Dialog.Description>
          Paid {money(payment.amountMinor, currency)}{payment.amountMinor > remainingMinor
            ? ` · ${money(payment.amountMinor - remainingMinor, currency)} already refunded`
            : ''}
        </Dialog.Description>
      </Dialog.Header>
      <form
        class="flex flex-col gap-5"
        onsubmit={(e) => {
          e.preventDefault();
          if (!amountError) step = 'confirm';
        }}
      >
        <Field.Root invalid={!!amountError && amountText !== ''}>
          <div class="flex items-baseline justify-between">
            <Field.Label>Amount</Field.Label>
            <span class="text-[0.8125rem] text-muted-foreground tabular-nums">Up to {money(remainingMinor, currency)}</span>
          </div>
          <div class="flex gap-2">
            <MoneyInput bind:value={amountText} {currency} class="h-12 flex-1 text-lg" />
            <Button
              variant="outline"
              size="touch"
              class={cn(amountMinor === remainingMinor && 'bg-accent')}
              onclick={() => (amountText = fromMinorUnits(remainingMinor, currency))}>Full</Button
            >
          </div>
          {#if amountError && amountText !== ''}<Field.Error>{amountError}</Field.Error>{/if}
        </Field.Root>
        <div class="flex flex-col gap-2">
          <p class="text-sm font-medium text-foreground" aria-hidden="true">Refund to</p>
          <TenderTiles
            aria-label="Refund to"
            options={methodOptions}
            value={method}
            onValueChange={(v) => (method = v as RefundMethod)}
          />
        </div>
        <ReasonField
          bind:value={reason}
          chips={['Wrong item', 'Overcharged', 'Customer complaint', 'Order cancelled']}
          max={1000}
        />
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={() => (open = false)}>Cancel</Button>
          <Button type="submit" size="touch" disabled={!!amountError}>Review refund</Button>
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

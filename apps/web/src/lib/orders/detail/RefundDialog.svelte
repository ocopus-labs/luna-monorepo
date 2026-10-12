<script lang="ts">
  import {
    ApiError,
    RefundAttemptLockedError,
    fromMinorUnits,
    outcomeUnknown,
    countKeys,
    fetchRestockable,
    refundAttempts,
    refundPayment,
    toMinorUnits,
    toPresentedError,
    type PaymentView,
    type PolicyClient,
    type RefundMethod,
  } from '@ocopus/client-core';
  import { createQuery } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    Field,
    Icon,
    MoneyInput,
    QuantityStepper,
    Skeleton,
    Spinner,
    TenderTiles,
    cn,
    type TenderOption,
  } from '@ocopus/ui';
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
    /**
     * "Return to stock" (inventory-brief §8, BE-INV-19): the order's stock
     * items can go back on the shelf with the refund. Inventory on and
     * MANAGER+ only; ticked by default for retail items.
     */
    restockOrderId?: string | null;
    /**
     * Payment gateway settings, for owners only. When the business has no
     * gateway keys of its own (`GATEWAY_NOT_CONFIGURED`, BE-RZP-20) an owner
     * is sent there; everyone else is told to refund another way.
     */
    credentialsHref?: string | null;
  }
  let {
    open = $bindable(false),
    payment,
    remainingMinor,
    suggestedMinor = null,
    businessId,
    client,
    onDone,
    restockOrderId = null,
    credentialsHref = null,
  }: Props = $props();

  const restockable = createQuery(() => ({
    queryKey: countKeys.restockable(businessId, restockOrderId ?? ''),
    queryFn: () => fetchRestockable(client, businessId, restockOrderId!),
    enabled: open && !!restockOrderId,
    staleTime: 0,
  }));
  /** A dot separator that keeps its spaces next to an interpolation. */
  const SEP = ' · ';
  const restockLines = $derived((restockable.data ?? []).filter((l) => l.maxQty > 0));
  let restock = $state<Record<string, number>>({});
  let restockSeeded = $state(false);
  $effect(() => {
    if (!open) restockSeeded = false;
    else if (!restockSeeded && restockable.data) {
      restock = Object.fromEntries(
        restockLines.filter((l) => l.defaultOn).map((l) => [l.orderLineId, l.maxQty]),
      );
      restockSeeded = true;
    }
  });
  const restockBody = $derived(
    Object.entries(restock)
      .filter(([, q]) => q > 0)
      .map(([orderLineId, qty]) => ({ orderLineId, qty })),
  );

  const currency = $derived(payment.currency);
  const gateway = $derived(
    payment.gateway === 'razorpay' || payment.gateway === 'stripe' ? payment.gateway : null,
  );
  const gatewayName = $derived(gateway === 'stripe' ? 'Stripe' : 'Razorpay');
  /** AG-05: money paid to Swiggy/Zomato goes back through the app, never the drawer. */
  const toApp = $derived(payment.method === 'aggregator');
  const methodOptions = $derived<TenderOption[]>(
    toApp
      ? [{ value: 'aggregator', label: 'Back to the app', icon: 'refund' as const }]
      : [
    ...(gateway
      ? [
          {
            value: 'original',
            label: `Back to ${gateway === 'stripe' ? 'card' : 'Razorpay'}`,
            icon: 'refund' as const,
          },
        ]
      : []),
    { value: 'cash', label: 'Cash', icon: 'cash' },
    { value: 'upi', label: 'UPI', icon: 'qr' },
    { value: 'card', label: 'Card', icon: 'card' },
    { value: 'other', label: 'Other', icon: 'more' },
        ],
  );

  let step = $state<'form' | 'confirm' | 'checking'>('form');
  let amountText = $state('');
  let method = $state<RefundMethod>('cash');
  let reason = $state('');
  let busy = $state(false);
  let failure = $state<string | null>(null);
  /** The refund needs a gateway this business hasn't connected. */
  let notConnected = $state(false);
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
    const start =
      suggestedMinor && suggestedMinor > 0n && suggestedMinor <= remainingMinor
        ? suggestedMinor
        : remainingMinor;
    amountText = fromMinorUnits(start, currency);
    method = toApp ? 'aggregator' : gateway ? 'original' : 'cash';
    reason = '';
    step = 'form';
    failure = null;
    notConnected = false;
  });
  $effect(() => () => {
    if (retryTimer) clearTimeout(retryTimer);
  });

  const methodName = $derived(
    method === 'aggregator'
      ? 'back to the app'
      : method === 'original'
      ? `back to the customer's ${gateway === 'stripe' ? 'card' : 'account'}`
      : method === 'other'
        ? 'another way'
        : method === 'cash'
          ? 'in cash'
          : `by ${tenderLabel(method)}`,
  );
  const nextStep = $derived(
    method === 'aggregator'
      ? 'The app refunds its customer and pays you less in its next payout. No cash leaves the drawer.'
      : method === 'original'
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
      attempt = refundAttempts.begin({
        paymentId: payment.id,
        amountMinor,
        method,
        reason: reason.trim(),
        restock: restockBody,
      });
    } catch (e) {
      if (e instanceof RefundAttemptLockedError) {
        step = 'checking';
        return;
      }
      throw e;
    }
    busy = true;
    failure = null;
    notConnected = false;
    try {
      await refundPayment(client, businessId, {
        paymentId: payment.id,
        amountMinor: attempt.amountMinor,
        currency,
        method: attempt.method as RefundMethod,
        gateway,
        reason: attempt.reason,
        idempotencyKey: attempt.key,
        restock: attempt.restock,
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
      if (
        e instanceof ApiError &&
        (e.code === 'GATEWAY_REFUND_PENDING' || e.code === 'REFUND_IN_PROGRESS')
      ) {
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
      notConnected = e instanceof ApiError && e.code === 'GATEWAY_NOT_CONFIGURED';
      failure = notConnected
        ? 'Nothing was refunded'
        : e instanceof ApiError && e.code === 'GATEWAY_REFUND_FAILED'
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
          We didn't hear back about refunding {money(amountMinor, currency)}. Checking again with
          the same request, so it can't be refunded twice.
        </Dialog.Description>
      </Dialog.Header>
      <p class="flex items-center gap-3 text-sm text-muted-foreground">
        <Spinner class="size-5" />Still checking
      </p>
    {:else if step === 'confirm'}
      <Dialog.Header>
        <Dialog.Title>Refund {money(amountMinor, currency)} {methodName}</Dialog.Title>
        <Dialog.Description>{nextStep}</Dialog.Description>
      </Dialog.Header>
      <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <dt class="text-muted-foreground">Payment</dt>
        <dd class="tabular-nums">
          {tenderLabel(payment.method)} · {money(payment.amountMinor, currency)}
        </dd>
        {#if reason.trim()}<dt class="text-muted-foreground">Reason</dt>
          <dd>{reason.trim()}</dd>{/if}
        {#if restockBody.length}
          <dt class="text-muted-foreground">Back to stock</dt>
          <dd>
            {restockBody
              .map(
                (r) =>
                  `${r.qty} × ${restockLines.find((l) => l.orderLineId === r.orderLineId)?.name ?? 'item'}`,
              )
              .join(', ')}
          </dd>
        {/if}
      </dl>
      {#if failure && notConnected && credentialsHref}
        <Alert tone="destructive" title={failure}>
          {gatewayName} isn't connected to this business, so the money can't go back the way it was
          paid. Connect your {gatewayName} account in Settings, or go back and refund in cash or UPI.
          {#snippet actions()}
            <Button variant="outline" size="sm" href={credentialsHref}>Connect {gatewayName}</Button>
          {/snippet}
        </Alert>
      {:else if failure && notConnected}
        <Alert tone="destructive" title={failure}>
          {gatewayName} isn't connected to this business, so the money can't go back the way it was
          paid. Go back and refund in cash or UPI, or ask an owner to connect {gatewayName}.
        </Alert>
      {:else if failure}<Alert tone="destructive" title={failure} />{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" disabled={busy} onclick={() => (step = 'form')}
          >Back</Button
        >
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
          if (!amountError) {
            failure = null;
            notConnected = false;
            step = 'confirm';
          }
        }}
      >
        <Field.Root invalid={!!amountError && amountText !== ''}>
          <div class="flex items-baseline justify-between">
            <Field.Label>Amount</Field.Label>
            <span class="text-[0.8125rem] text-muted-foreground tabular-nums"
              >Up to {money(remainingMinor, currency)}</span
            >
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
        {#if toApp}
          <p class="flex items-center gap-2 border-y py-3 text-sm text-foreground" data-refund-to-app>
            <Icon name="refund" size={20} class="text-muted-foreground" />Back to the app. Nothing
            leaves the cash drawer.
          </p>
        {:else}
          <div class="flex flex-col gap-2">
            <p class="text-sm font-medium text-foreground" aria-hidden="true">Refund to</p>
            <TenderTiles
              aria-label="Refund to"
              options={methodOptions}
              value={method}
              onValueChange={(v) => (method = v as RefundMethod)}
            />
          </div>
        {/if}
        {#if restockOrderId && restockable.isPending}
          <div class="flex flex-col gap-2 border-t pt-4" aria-busy="true">
            <span class="sr-only">Loading what can go back to stock…</span>
            <Skeleton class="h-4 w-32" /><Skeleton class="h-12 w-full" />
          </div>
        {:else if restockOrderId && restockable.isError}
          <Alert tone="warning" title="Couldn’t load what can go back to stock">
            {#snippet actions()}<Button
                variant="outline"
                size="sm"
                onclick={() => restockable.refetch()}>Retry</Button
              >{/snippet}
          </Alert>
        {:else if restockOrderId && restockLines.length}
          <div class="border-t pt-4">
            <fieldset class="flex flex-col gap-1">
              <legend class="mb-1 text-sm font-medium text-foreground">Return to stock</legend>
              <p class="mb-2 text-[0.8125rem] text-muted-foreground">
                Put sealed items back on the shelf. Cooked food stays used.
              </p>
              <ul class="divide-y">
                {#each restockLines as l (l.orderLineId)}
                  {@const on = (restock[l.orderLineId] ?? 0) > 0}
                  <li class="flex min-h-12 items-center justify-between gap-3 py-1">
                    <Field.Root orientation="horizontal" class="items-center gap-3">
                      <Checkbox
                        checked={on}
                        onCheckedChange={(v) =>
                          (restock = { ...restock, [l.orderLineId]: v === true ? l.maxQty : 0 })}
                      />
                      <Field.Label class="font-normal"
                        >{l.name}<span class="text-muted-foreground tabular-nums"
                          >{SEP}{l.maxQty} can go back{l.restockedQty
                            ? ` (${l.restockedQty} already)`
                            : ''}</span
                        ></Field.Label
                      >
                    </Field.Root>
                    {#if on && l.maxQty > 1}
                      <QuantityStepper
                        value={restock[l.orderLineId] ?? 1}
                        min={1}
                        max={l.maxQty}
                        label="Return {l.name} to stock"
                        onValueChange={(v) => (restock = { ...restock, [l.orderLineId]: v })}
                      />
                    {/if}
                  </li>
                {/each}
              </ul>
            </fieldset>
          </div>
        {/if}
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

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
  import { defaultRefundMethod, refundGateway } from './refund-method';
  import { m } from '@ocopus/i18n/messages';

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
     * The refund went through (not a pending gateway refund, not a failure):
     * the cancel flow (CQ-5) carries on from here.
     */
    onRefunded?: () => void;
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
    onRefunded,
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
  const gateway = $derived(refundGateway(payment));
  const gatewayName = $derived(gateway === 'stripe' ? 'Stripe' : 'Razorpay');
  /** AG-05: money paid to Swiggy/Zomato goes back through the app, never the drawer. */
  const toApp = $derived(payment.method === 'aggregator');
  /**
   * RX-48: stored value is never turned into money. Store credit goes back to
   * the wallet; a voucher payment back onto its voucher, or to the bill's
   * customer's store credit (the server needs a customer, and refuses a
   * voucher that has closed or expired).
   */
  const storedValueOptions = $derived<TenderOption[] | null>(
    payment.method === 'store_credit'
      ? [{ value: 'store_credit', label: m.pos_tender_store_credit(), icon: 'payments' }]
      : payment.method === 'gift_voucher'
        ? [
            { value: 'gift_voucher', label: m.orders_refund_to_voucher(), icon: 'gift' },
            { value: 'store_credit', label: m.pos_tender_store_credit(), icon: 'payments' },
          ]
        : null,
  );
  const methodOptions = $derived<TenderOption[]>(
    storedValueOptions
      ? storedValueOptions
      : toApp
        ? [{ value: 'aggregator', label: m.orders_refund_to_app(), icon: 'refund' as const }]
        : [
            ...(gateway
              ? [
                  {
                    value: 'original',
                    label:
                      gateway === 'stripe'
                        ? m.orders_refund_to_card()
                        : m.orders_refund_to_razorpay(),
                    icon: 'refund' as const,
                  },
                ]
              : []),
            { value: 'cash', label: m.orders_tender_cash(), icon: 'cash' },
            { value: 'upi', label: m.pos_tender_upi(), icon: 'qr' },
            { value: 'card', label: m.orders_tender_card(), icon: 'card' },
            { value: 'other', label: m.orders_tender_other(), icon: 'more' },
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
  /**
   * QA P2-13: card / UPI (any non-cash) money handed back in cash comes out
   * of the drawer for a sale that never put cash in it: warn, and a reason is
   * required (the server refuses it without one).
   */
  const cashForNonCash = $derived(method === 'cash' && payment.method !== 'cash' && !toApp);
  const reasonMissing = $derived(cashForNonCash && !reason.trim());
  const amountError = $derived(
    amountMinor <= 0n
      ? m.orders_refund_enter_amount()
      : amountMinor > remainingMinor
        ? m.orders_refund_up_to_error({ amount: money(remainingMinor, currency) })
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
    // CQ-5 (A-6): back the way it came; cash for UPI or card is a choice.
    method = defaultRefundMethod(payment);
    reason = '';
    step = 'form';
    failure = null;
    notConnected = false;
  });
  $effect(() => () => {
    if (retryTimer) clearTimeout(retryTimer);
  });

  /** "Refund ₹200 in cash" (`done` false) or "Refunded ₹200 in cash": one sentence per method. */
  function refundSentence(amount: bigint, done: boolean): string {
    const a = { amount: money(amount, currency) };
    if (method === 'aggregator')
      return done ? m.orders_refunded_app(a) : m.orders_refund_title_app(a);
    if (method === 'original') {
      if (gateway === 'stripe')
        return done ? m.orders_refunded_card(a) : m.orders_refund_title_card(a);
      return done ? m.orders_refunded_account(a) : m.orders_refund_title_account(a);
    }
    if (method === 'other')
      return done ? m.orders_refunded_other(a) : m.orders_refund_title_other(a);
    if (method === 'cash') return done ? m.orders_refunded_cash(a) : m.orders_refund_title_cash(a);
    const by = { ...a, method: tenderLabel(method) };
    return done ? m.orders_refunded_by(by) : m.orders_refund_title_by(by);
  }
  const nextStep = $derived(
    method === 'store_credit' || method === 'gift_voucher'
      ? m.orders_refund_next_stored_value()
      : method === 'aggregator'
        ? m.orders_refund_next_app()
        : method === 'original'
          ? m.orders_refund_next_gateway()
          : method === 'cash'
            ? m.orders_refund_next_cash({ amount: money(amountMinor, currency) })
            : m.orders_refund_next_other({ amount: money(amountMinor, currency) }),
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
      onRefunded?.();
      const { toast } = await import('@ocopus/ui');
      toast.success(refundSentence(attempt.amountMinor, true));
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
        failure = m.orders_refund_too_many({ seconds: e.retryAfterSeconds ?? 2 });
        step = 'confirm';
        return;
      }
      refundAttempts.settle(payment.id);
      step = 'confirm';
      notConnected = e instanceof ApiError && e.code === 'GATEWAY_NOT_CONFIGURED';
      failure = notConnected
        ? m.orders_refund_nothing()
        : e instanceof ApiError && e.code === 'GATEWAY_REFUND_FAILED'
          ? m.orders_refund_nothing_because({ reason: toPresentedError(e).message })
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
        <Dialog.Title>{m.orders_refund_checking()}</Dialog.Title>
        <Dialog.Description>
          {m.orders_refund_checking_body({ amount: money(amountMinor, currency) })}
        </Dialog.Description>
      </Dialog.Header>
      <p class="flex items-center gap-3 text-sm text-muted-foreground">
        <Spinner class="size-5" />{m.orders_refund_still_checking()}
      </p>
    {:else if step === 'confirm'}
      <Dialog.Header>
        <Dialog.Title>{refundSentence(amountMinor, false)}</Dialog.Title>
        <Dialog.Description>{nextStep}</Dialog.Description>
      </Dialog.Header>
      <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
        <dt class="text-muted-foreground">{m.orders_refund_payment()}</dt>
        <dd class="tabular-nums">
          {tenderLabel(payment.method)} · {money(payment.amountMinor, currency)}
        </dd>
        {#if reason.trim()}<dt class="text-muted-foreground">{m.common_reason()}</dt>
          <dd>{reason.trim()}</dd>{/if}
        {#if restockBody.length}
          <dt class="text-muted-foreground">{m.orders_refund_back_to_stock()}</dt>
          <dd>
            {restockBody
              .map(
                (r) =>
                  `${r.qty} × ${restockLines.find((l) => l.orderLineId === r.orderLineId)?.name ?? m.orders_refund_item_fallback()}`,
              )
              .join(', ')}
          </dd>
        {/if}
      </dl>
      {#if cashForNonCash}
        <Alert tone="warning" title={m.orders_refund_cash_for_non_cash_title()}>
          {m.orders_refund_cash_for_non_cash_body({ method: tenderLabel(payment.method) })}
        </Alert>
      {/if}
      {#if failure && notConnected && credentialsHref}
        <Alert tone="destructive" title={failure}>
          {m.orders_refund_not_connected_owner({ gateway: gatewayName })}
          {#snippet actions()}
            <Button variant="outline" size="sm" href={credentialsHref}
              >{m.orders_refund_connect({ gateway: gatewayName })}</Button
            >
          {/snippet}
        </Alert>
      {:else if failure && notConnected}
        <Alert tone="destructive" title={failure}>
          {m.orders_refund_not_connected({ gateway: gatewayName })}
        </Alert>
      {:else if failure}<Alert tone="destructive" title={failure} />{/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" disabled={busy} onclick={() => (step = 'form')}
          >{m.common_back()}</Button
        >
        <Button variant="destructive" size="touch" disabled={busy} aria-busy={busy} onclick={send}>
          {busy
            ? m.orders_refunding()
            : m.orders_refund_amount_button({ amount: money(amountMinor, currency) })}
        </Button>
      </Dialog.Footer>
    {:else}
      <Dialog.Header>
        <Dialog.Title
          >{m.orders_refund_payment_title({ method: tenderLabel(payment.method) })}</Dialog.Title
        >
        <Dialog.Description>
          {payment.amountMinor > remainingMinor
            ? m.orders_refund_paid_refunded({
                amount: money(payment.amountMinor, currency),
                refunded: money(payment.amountMinor - remainingMinor, currency),
              })
            : m.orders_refund_paid({ amount: money(payment.amountMinor, currency) })}
        </Dialog.Description>
      </Dialog.Header>
      <form
        class="flex flex-col gap-5"
        onsubmit={(e) => {
          e.preventDefault();
          if (!amountError && !reasonMissing) {
            failure = null;
            notConnected = false;
            step = 'confirm';
          }
        }}
      >
        <Field.Root invalid={!!amountError && amountText !== ''}>
          <div class="flex items-baseline justify-between">
            <Field.Label>{m.orders_refund_amount()}</Field.Label>
            <span class="text-[0.8125rem] text-muted-foreground tabular-nums"
              >{m.orders_refund_up_to({ amount: money(remainingMinor, currency) })}</span
            >
          </div>
          <div class="flex gap-2">
            <MoneyInput bind:value={amountText} {currency} class="h-12 flex-1 text-lg" />
            <Button
              variant="outline"
              size="touch"
              class={cn(amountMinor === remainingMinor && 'bg-accent')}
              onclick={() => (amountText = fromMinorUnits(remainingMinor, currency))}
              >{m.orders_refund_full()}</Button
            >
          </div>
          {#if amountError && amountText !== ''}<Field.Error>{amountError}</Field.Error>{/if}
        </Field.Root>
        {#if toApp}
          <p
            class="flex items-center gap-2 border-y py-3 text-sm text-foreground"
            data-refund-to-app
          >
            <Icon
              name="refund"
              size={20}
              class="text-muted-foreground"
            />{m.orders_refund_to_app_note()}
          </p>
        {:else}
          <div class="flex flex-col gap-2">
            <p class="text-sm font-medium text-foreground" aria-hidden="true">
              {m.orders_refund_to()}
            </p>
            <TenderTiles
              aria-label={m.orders_refund_to()}
              options={methodOptions}
              value={method}
              onValueChange={(v) => (method = v as RefundMethod)}
            />
          </div>
          {#if cashForNonCash}
            <div data-refund-cash-warning>
              <Alert tone="warning" title={m.orders_refund_cash_for_non_cash_title()}>
                {m.orders_refund_cash_for_non_cash_body({ method: tenderLabel(payment.method) })}
              </Alert>
            </div>
          {/if}
        {/if}
        {#if restockOrderId && restockable.isPending}
          <div class="flex flex-col gap-2 border-t pt-4" aria-busy="true">
            <span class="sr-only">{m.orders_refund_loading_stock()}</span>
            <Skeleton class="h-4 w-32" /><Skeleton class="h-12 w-full" />
          </div>
        {:else if restockOrderId && restockable.isError}
          <Alert tone="warning" title={m.orders_refund_stock_failed()}>
            {#snippet actions()}<Button
                variant="outline"
                size="sm"
                onclick={() => restockable.refetch()}>{m.common_retry()}</Button
              >{/snippet}
          </Alert>
        {:else if restockOrderId && restockLines.length}
          <div class="border-t pt-4">
            <fieldset class="flex flex-col gap-1">
              <legend class="mb-1 text-sm font-medium text-foreground">
                {m.orders_refund_return_stock()}
              </legend>
              <p class="mb-2 text-[0.8125rem] text-muted-foreground">
                {m.orders_refund_return_stock_hint()}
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
                          >{SEP}{l.restockedQty
                            ? m.orders_refund_can_go_back_already({
                                count: l.maxQty,
                                already: l.restockedQty,
                              })
                            : m.orders_refund_can_go_back({ count: l.maxQty })}</span
                        ></Field.Label
                      >
                    </Field.Root>
                    {#if on && l.maxQty > 1}
                      <QuantityStepper
                        value={restock[l.orderLineId] ?? 1}
                        min={1}
                        max={l.maxQty}
                        label={m.orders_refund_return_item({ name: l.name })}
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
          label={cashForNonCash ? m.orders_refund_reason_required() : undefined}
          chips={[
            m.orders_refund_chip_wrong(),
            m.orders_refund_chip_overcharged(),
            m.orders_refund_chip_complaint(),
            m.orders_refund_chip_cancelled(),
          ]}
          max={1000}
        />
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={() => (open = false)}
            >{m.common_cancel()}</Button
          >
          <Button type="submit" size="touch" disabled={!!amountError || reasonMissing}
            >{m.orders_refund_review()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

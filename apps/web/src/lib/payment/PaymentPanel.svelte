<script lang="ts">
  import {
    ApiError,
    ORDERS_API,
    changeDue,
    fetchGatewayAttempt,
    fetchPosOrder,
    gatewayAttemptKey,
    fromMinorUnits,
    generateUpiQr,
    keypadEntry,
    newAttemptKey,
    outcomeUnknown,
    quickCashAmounts,
    recordPayment,
    recordSplitPayment,
    callNumber,
    splitEvenly,
    splitProblems,
    toMinorUnits,
    toPresentedError,
    type ManualTender,
    type PosOrder,
  } from '@ocopus/client-core';
  import {
    Alert,
    Button,
    Field,
    Icon,
    Input,
    Keypad,
    Kbd,
    MoneyInput,
    QrCode,
    QuantityStepper,
    SegmentedControl,
    Spinner,
    TenderTiles,
    cn,
    type KeypadKeyValue,
  } from '@ocopus/ui';
  import { createQuery } from '@ocopus/client-core/svelte';
  import { cardReferenceSchema, firstIssue, upiReferenceSchema } from '@ocopus/validation';
  import { untrack } from 'svelte';
  import GatewayGuard from './GatewayGuard.svelte';
  import { ORDER_TYPE_LABELS } from '$lib/pos/access';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { money } from '$lib/pos/money';
  import { tenderLabel, tenderOptions, type TenderChoice } from '$lib/pos/tenders';

  /**
   * Taking payment, in the menu's place (pos-redesign-brief §8). It always
   * charges the created order's `balanceDue`. One idempotency key per
   * attempt, resent unchanged on a retry (POS-FR-36). Cash is typed on the
   * keypad register-style (paise in from the right, `00` for round rupees);
   * Enter with nothing typed records exact cash. UPI shows the business's QR
   * large. Split is by amount only (equal or custom), one key for the lot.
   */
  interface Props {
    order: PosOrder;
    businessId: string;
    tenders: readonly ManualTender[];
    initialTender: TenderChoice;
    upiQr: boolean;
    businessName: string;
    /** The last quote's total, to say when the order came out different (POS-FR-20). */
    quotedTotalMinor: bigint | null;
    tenant: string;
    showKeys: boolean;
    /** Business timezone, for the guard's start time. */
    timezone?: string;
    onUpdate: (order: PosOrder) => void;
    onPaid: (order: PosOrder, changeMinor: bigint | null) => void;
    onPayLater: (order: PosOrder) => void;
    /**
     * A payment with a cash part was recorded: the till kicks the drawer on
     * this device's receipt printer (tauri-offline-brief §3.10).
     */
    onCashTendered?: () => void;
  }

  let {
    order,
    businessId,
    tenders,
    initialTender,
    upiQr,
    businessName,
    quotedTotalMinor,
    tenant,
    showKeys,
    timezone = 'Asia/Kolkata',
    onUpdate,
    onPaid,
    onPayLater,
    onCashTendered,
  }: Props = $props();

  const client = browserStaffClient();
  const countdown = new RetryCountdown();
  const currency = $derived(order.currency);
  const balance = $derived(order.balanceDueMinor);
  const m = (minor: bigint) => money(minor, currency);
  const MAX = 99_999_999n;

  // svelte-ignore state_referenced_locally
  let method = $state<TenderChoice>(
    tenders.includes(initialTender as ManualTender) || initialTender === 'split'
      ? initialTender
      : (tenders[0] ?? 'cash'),
  );
  /** A part payment: the amount being paid now, when not the whole balance. */
  let partialMinor = $state<bigint | null>(null);
  let keypadTarget = $state<'cash' | 'amount'>('cash');
  let tenderedMinor = $state<bigint | null>(null);
  let reference = $state('');
  let tipMinor = $state<bigint>(0n);
  let tipOpen = $state(false);
  let tipCustom = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let unknown = $state(false);
  let attempt: { key: string; fingerprint: string } | null = null;

  const amountMinor = $derived(partialMinor ?? balance);
  const change = $derived(
    method === 'cash' && tenderedMinor !== null ? changeDue(tenderedMinor, amountMinor) : null,
  );
  const quick = $derived(quickCashAmounts(amountMinor, currency));
  const selfReport = $derived(order.payments.find((p) => p.status === 'pending') ?? null);

  // The server's "don't charge again" guard for this order (BE-POS-06,
  // POS-FR-44/45): while a card/online charge may have taken the money, no
  // tender is offered on any device. Cleared by a manager from the order page.
  const attemptQ = createQuery(() => ({
    queryKey: gatewayAttemptKey(businessId, order.id),
    queryFn: () => fetchGatewayAttempt(client, businessId, order.id),
    enabled: ORDERS_API.gatewayAttempt,
  }));
  const guard = $derived(attemptQ.data ?? null);
  const blocked = $derived(!!selfReport || !!guard);
  async function guardChanged() {
    void attemptQ.refetch();
    const fresh = await fetchPosOrder(client, businessId, order.id).catch(() => null);
    if (fresh) finish(fresh, null);
  }
  const totalChanged = $derived(
    quotedTotalMinor !== null &&
      order.payments.length === 0 &&
      order.pricing.totalMinor !== quotedTotalMinor,
  );
  const options = $derived(tenderOptions(tenders));

  // ── Split (by amount) ──────────────────────────────────────────────────
  let splitMode = $state<'equal' | 'custom'>('equal');
  let parts = $state(2);
  interface Row {
    id: number;
    method: ManualTender;
    amount: string;
    reference: string;
  }
  let seq = 0;
  const splitOrder = $derived([
    ...tenders.filter((t) => t === 'cash'),
    ...tenders.filter((t) => t !== 'cash'),
  ]);
  function evenRows(n: number): Row[] {
    return splitEvenly(balance, n).map((a, i) => ({
      id: ++seq,
      method: splitOrder[Math.min(i, splitOrder.length - 1)] ?? 'cash',
      amount: fromMinorUnits(a, currency),
      reference: '',
    }));
  }
  let rows = $state<Row[]>([]);
  $effect.pre(() => {
    // Re-split when the balance or the count changes in Equal mode.
    if (splitMode !== 'equal') return;
    const n = parts;
    void balance;
    const prev = untrack(() => rows);
    rows = untrack(() => evenRows(n)).map((r, i) => ({
      ...r,
      method: prev[i]?.method ?? r.method,
    }));
  });
  const toMinor = (v: string): bigint | null => {
    if (!v.trim()) return null;
    try {
      return toMinorUnits(v, currency);
    } catch {
      return null;
    }
  };
  const drafts = $derived(
    rows.map((r) => ({
      method: r.method,
      amountMinor: toMinor(r.amount),
      cashReceivedMinor: null,
      reference: r.reference,
    })),
  );
  const problems = $derived(splitProblems(drafts, balance));
  const assigned = $derived(drafts.reduce((s, d) => s + (d.amountMinor ?? 0n), 0n));

  // ── UPI QR ─────────────────────────────────────────────────────────────
  let qr = $state<{ amount: bigint; value: string } | null>(null);
  let qrError = $state<string | null>(null);
  let qrLoading = $state(false);
  async function loadQr() {
    if (!upiQr || amountMinor <= 0n || qr?.amount === amountMinor) return;
    qrLoading = true;
    qrError = null;
    try {
      const r = await generateUpiQr(
        client,
        businessId,
        amountMinor,
        currency,
        `Order ${callNumber(order)}`,
      );
      qr = { amount: amountMinor, value: r.upiString };
    } catch (e) {
      qr = null;
      qrError = toPresentedError(e).message;
    } finally {
      qrLoading = false;
    }
  }
  $effect(() => {
    if (method === 'upi') void loadQr();
  });

  function key(fingerprint: string): string {
    if (attempt && attempt.fingerprint === fingerprint) return attempt.key;
    attempt = { key: newAttemptKey(), fingerprint };
    return attempt.key;
  }

  function choose(v: string) {
    method = v as TenderChoice;
    error = null;
    attempt = null;
    reference = '';
    keypadTarget = 'cash';
  }

  function press(k: KeypadKeyValue) {
    if (keypadTarget === 'amount') {
      const next = keypadEntry(partialMinor ?? 0n, k, balance);
      partialMinor = next;
    } else {
      tenderedMinor = keypadEntry(tenderedMinor ?? 0n, k, MAX);
      if (tenderedMinor === 0n) tenderedMinor = null;
    }
  }

  async function settle(run: () => Promise<void>) {
    busy = true;
    error = null;
    try {
      await run();
      attempt = null;
      unknown = false;
    } catch (failure) {
      if (outcomeUnknown(failure)) {
        unknown = true;
        error = "The till didn't hear back. Retry records this payment once, never twice.";
      } else {
        attempt = null;
        unknown = false;
        const p = toPresentedError(failure);
        if (p.retryAfterSeconds) countdown.start(p.retryAfterSeconds);
        error =
          failure instanceof ApiError && failure.code === 'GATEWAY_METHOD_NOT_MANUAL'
            ? 'Use the gateway option for this method.'
            : failure instanceof ApiError && failure.code === 'GATEWAY_ATTEMPT_PENDING'
              ? null
              : p.message;
        // Another device's card/online charge is pending: show its guard.
        if (failure instanceof ApiError && failure.code === 'GATEWAY_ATTEMPT_PENDING') {
          void attemptQ.refetch();
        }
        // Already paid, more than the balance: the order moved on; refetch it.
        if (failure instanceof ApiError && failure.status === 400) {
          const fresh = await fetchPosOrder(client, businessId, order.id).catch(() => null);
          if (fresh) finish(fresh, null);
        }
      }
    } finally {
      busy = false;
    }
  }

  function finish(fresh: PosOrder, changeMinor: bigint | null) {
    partialMinor = null;
    tenderedMinor = null;
    tipMinor = 0n;
    tipOpen = false;
    if (fresh.balanceDueMinor <= 0n || fresh.paymentStatus === 'paid') onPaid(fresh, changeMinor);
    else onUpdate(fresh);
  }

  async function pay() {
    if (busy || countdown.active || blocked) return;
    if (method === 'split') {
      if (problems.length > 0) {
        error = problems.some((p) => p.kind === 'sum' || p.kind === 'too-few')
          ? 'The parts need to add up to the amount due.'
          : 'Fix the part marked above.';
        return;
      }
      const list = drafts.map((d) => ({
        method: d.method,
        amountMinor: d.amountMinor!,
        reference: d.reference,
      }));
      const k = key(
        `split|${order.id}|${list.map((p) => `${p.method}:${p.amountMinor}`).join(',')}`,
      );
      await settle(async () => {
        await recordSplitPayment(client, businessId, order.id, list, k, currency);
        if (list.some((p) => p.method === 'cash')) onCashTendered?.();
        finish(await fetchPosOrder(client, businessId, order.id), null);
      });
      return;
    }
    if (amountMinor <= 0n) {
      error = 'Enter the amount being paid';
      return;
    }
    const cashIn = method === 'cash' ? (tenderedMinor ?? amountMinor) : null;
    if (cashIn !== null && cashIn < amountMinor) {
      error = `That's less than ${m(amountMinor)}. Type what was handed over, or press Exact.`;
      return;
    }
    const issue =
      method === 'card'
        ? firstIssue(cardReferenceSchema, reference)
        : method === 'upi' || method === 'wallet'
          ? firstIssue(upiReferenceSchema, reference)
          : null;
    if (issue) {
      error = issue;
      return;
    }
    const tip = method === 'cash' ? 0n : tipMinor;
    const k = key(`${method}|${order.id}|${amountMinor}|${tip}`);
    await settle(async () => {
      const r = await recordPayment(
        client,
        businessId,
        {
          orderId: order.id,
          method: method as ManualTender,
          amountMinor,
          cashReceivedMinor: cashIn,
          reference,
          tipMinor: tip,
          idempotencyKey: k,
        },
        currency,
      );
      const changeMinor = r.changeMinor ?? (cashIn !== null ? cashIn - amountMinor : null);
      if (method === 'cash') onCashTendered?.();
      reference = '';
      const fresh = await fetchPosOrder(client, businessId, order.id).catch(() => ({
        ...order,
        balanceDueMinor: r.remainingMinor,
        paymentStatus: r.orderPaymentStatus,
      }));
      finish(
        fresh,
        changeMinor !== null && changeMinor > 0n ? changeMinor : changeMinor === 0n ? 0n : null,
      );
    });
  }

  function payLater() {
    if (busy) return;
    countdown.stop();
    onPayLater(order);
  }

  function isText(el: EventTarget | null) {
    return (
      el instanceof HTMLElement &&
      (el.isContentEditable || ['INPUT', 'TEXTAREA'].includes(el.tagName))
    );
  }

  function keys(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.altKey && /^[1-5]$/.test(event.key)) {
      const o = options[Number(event.key) - 1];
      if (o) {
        event.preventDefault();
        choose(o.value);
      }
      return;
    }
    if (event.key === 'Escape') {
      if (document.querySelector('[role="dialog"]')) return;
      event.preventDefault();
      payLater();
      return;
    }
    if (isText(event.target)) {
      if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
        event.preventDefault();
        void pay();
      }
      return;
    }
    if (event.key === 'Enter') {
      const t = event.target as HTMLElement;
      if (t.tagName === 'BUTTON' || t.getAttribute('role') === 'radio') return;
      event.preventDefault();
      void pay();
    } else if ((method === 'cash' || keypadTarget === 'amount') && /^\d$/.test(event.key)) {
      event.preventDefault();
      press(event.key as KeypadKeyValue);
    } else if ((method === 'cash' || keypadTarget === 'amount') && event.key === 'Backspace') {
      event.preventDefault();
      press('back');
    }
  }

  const recordLabel = $derived(
    method === 'split'
      ? `Record ${m(balance)} split`
      : method === 'upi'
        ? `Received ${m(amountMinor)}`
        : method === 'card'
          ? `Record card ${m(amountMinor)}`
          : method === 'cash'
            ? `Record ${m(amountMinor)} cash`
            : `Record ${m(amountMinor)}`,
  );
  const pad4 = $derived((4 - (quick.length % 4)) % 4);
  const pad3 = $derived((3 - (quick.length % 3)) % 3);
</script>

<svelte:window onkeydown={keys} />

<div
  class="@container flex h-full min-h-0 animate-panel-in flex-col bg-canvas"
  role="region"
  aria-label="Take payment"
>
  <header class="flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-6">
    <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">
      Take payment
      <span class="font-normal text-muted-foreground">
        · Order <span class="font-mono font-semibold text-foreground">{callNumber(order)}</span>
        · {ORDER_TYPE_LABELS[order.orderType as keyof typeof ORDER_TYPE_LABELS] ??
          order.orderType}{order.tableNumber ? ` · Table ${order.tableNumber}` : ''}
      </span>
    </h2>
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
    <div class="mx-auto grid max-w-5xl gap-x-6 gap-y-5 @[42rem]:grid-cols-2 @[64rem]:gap-x-8">
      <div class="flex min-w-0 flex-col gap-5">
        <div class="flex flex-col gap-1">
          <span class="text-sm text-muted-foreground"
            >{partialMinor !== null ? 'Paying now' : 'Due'}</span
          >
          <span
            class="text-[2.5rem] leading-[3rem] font-bold tracking-tight text-foreground tabular-nums"
            data-balance-due
          >
            {m(amountMinor)}
          </span>
          {#if partialMinor !== null}
            <span class="text-sm text-muted-foreground tabular-nums"
              >of {m(balance)} due · {m(balance - amountMinor)} stays on the bill</span
            >
          {:else if order.payments.length > 0}
            <span class="text-sm text-muted-foreground tabular-nums"
              >{m(order.pricing.totalMinor)} total · {m(order.pricing.totalMinor - balance)} paid</span
            >
          {:else if totalChanged}
            <span class="text-sm font-medium text-foreground"
              >Total updated to {m(order.pricing.totalMinor)}</span
            >
          {/if}
        </div>

        {#if selfReport}
          <Alert tone="warning" title="Customer reported a payment" role="alert">
            They reported paying {m(selfReport.amountMinor)}. Confirm or reject it on the order page
            before taking another payment.
            {#snippet actions()}
              <Button variant="outline" size="sm" href="{tenant}/orders/{order.id}"
                >Open order</Button
              >
            {/snippet}
          </Alert>
        {:else if guard}
          <GatewayGuard
            attempt={guard}
            {businessId}
            {client}
            {timezone}
            canClear={false}
            size="touch"
            onChanged={guardChanged}
          />
          <p class="text-[0.8125rem] text-muted-foreground">
            A manager can clear it from the <a
              class="font-medium text-foreground underline underline-offset-2"
              href="{tenant}/orders/{order.id}">order page</a
            > once the gateway shows no charge.
          </p>
        {:else if tenders.length === 0}
          <Alert tone="warning" role="status"
            >No payment methods are turned on. An owner can choose them in Settings.</Alert
          >
        {:else}
          <TenderTiles value={method} {options} onValueChange={choose} />

          {#if method === 'cash'}
            <div class="flex flex-col gap-3">
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-sm text-muted-foreground">Cash received</span>
                <span
                  class={cn(
                    'text-[2rem] leading-10 font-semibold tabular-nums',
                    tenderedMinor === null ? 'text-muted-foreground' : 'text-foreground',
                  )}
                  aria-live="polite"
                  data-tendered
                >
                  {tenderedMinor === null ? m(amountMinor) : m(tenderedMinor)}
                </span>
              </div>
              <div
                class="grid grid-cols-3 gap-2 @[42rem]:grid-cols-4"
                role="group"
                aria-label="Cash handed over"
              >
                {#each quick as q, i (q)}
                  <Button
                    variant="outline"
                    class={cn(
                      'h-16 rounded-2xl border-transparent bg-card text-base font-semibold tabular-nums shadow-xs ring-1 ring-border/60',
                      tenderedMinor === q &&
                        'bg-accent text-accent-foreground shadow-none ring-primary/30',
                    )}
                    aria-pressed={tenderedMinor === q}
                    onclick={() => {
                      tenderedMinor = q;
                      keypadTarget = 'cash';
                    }}
                  >
                    {i === 0 ? 'Exact' : m(q).replace(/\.00$/, '')}
                  </Button>
                {/each}
                {#each Array.from({ length: pad3 }) as _, i (i)}<span
                    class="@[42rem]:hidden"
                    aria-hidden="true"
                  ></span>{/each}
                {#each Array.from({ length: pad4 }) as _, i (i)}<span
                    class="hidden @[42rem]:block"
                    aria-hidden="true"
                  ></span>{/each}
              </div>
              <div
                class={cn(
                  'flex items-center justify-between gap-3 rounded-2xl px-5 py-4 transition-colors',
                  change !== null && change > 0n
                    ? 'bg-success-soft text-success-soft-foreground'
                    : 'bg-card text-foreground shadow-xs ring-1 ring-border/60',
                )}
                aria-live="polite"
              >
                <span class="text-base font-semibold">Change to give</span>
                <span
                  class={cn(
                    'text-[2.5rem] leading-[3rem] font-bold tracking-tight tabular-nums',
                    tenderedMinor !== null && change === null && 'text-destructive',
                  )}
                  data-change
                >
                  {change !== null ? m(change) : tenderedMinor !== null ? 'Not enough' : m(0n)}
                </span>
              </div>
            </div>
          {:else if method === 'upi'}
            <div class="flex flex-col items-center gap-3">
              <p class="text-[2rem] leading-10 font-semibold text-foreground tabular-nums">
                {m(amountMinor)}
              </p>
              {#if qrError}
                <Alert tone="info" role="status" class="w-full max-w-sm">
                  {qrError}. Ask them to pay to the business's UPI ID, then record it here.
                </Alert>
              {:else if upiQr}
                <div
                  class="flex size-[17rem] items-center justify-center rounded-2xl border bg-scan-paper p-4"
                >
                  {#if qrLoading}
                    <Spinner class="size-6 text-muted-foreground" label="Making the QR" />
                  {:else if qr && qr.amount === amountMinor}
                    <QrCode
                      value={qr.value}
                      label="UPI QR for {m(qr.amount)} to {businessName}"
                      size={240}
                    />
                  {:else}
                    <Button variant="outline" size="sm" onclick={loadQr}>Show QR</Button>
                  {/if}
                </div>
              {/if}
              <p class="text-center text-sm text-muted-foreground">
                Record it once their app shows the payment went through.
              </p>
              <Field.Root class="w-full max-w-xs">
                <Field.Label>UTR (optional)</Field.Label>
                <Input
                  bind:value={reference}
                  maxlength={255}
                  autocomplete="off"
                  inputmode="numeric"
                  class="h-12"
                />
              </Field.Root>
            </div>
          {:else if method === 'card'}
            <Field.Root required>
              <Field.Label>Card slip reference</Field.Label>
              <Input
                bind:value={reference}
                maxlength={255}
                autocomplete="off"
                class="h-12 text-base"
                placeholder="Approval code or last 4 digits"
              />
            </Field.Root>
          {:else if method === 'wallet'}
            <Field.Root>
              <Field.Label>Reference (optional)</Field.Label>
              <Input bind:value={reference} maxlength={255} autocomplete="off" class="h-12" />
            </Field.Root>
          {:else}
            <div class="flex flex-col gap-3">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <SegmentedControl
                  aria-label="Split"
                  bind:value={splitMode}
                  size="touch"
                  options={[
                    { value: 'equal', label: 'Equal' },
                    { value: 'custom', label: 'Custom' },
                  ]}
                />
                {#if splitMode === 'equal'}
                  <span class="flex items-center gap-2 text-sm text-muted-foreground">
                    Split into <QuantityStepper
                      value={parts}
                      label="parts"
                      min={2}
                      max={6}
                      size="compact"
                      onValueChange={(v) => (parts = v)}
                    />
                  </span>
                {/if}
              </div>
              <ul class="flex flex-col divide-y border-y" aria-label="Payment parts">
                {#each rows as row, i (row.id)}
                  {@const problem = problems.find((p) => p.kind === 'row' && p.index === i)}
                  <li class="flex flex-col gap-2 py-3">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-sm font-medium text-foreground"
                        >Part {i + 1} · {tenderLabel(row.method)}</span
                      >
                      {#if splitMode === 'equal'}
                        <span class="text-base font-semibold text-foreground tabular-nums"
                          >{m(toMinor(row.amount) ?? 0n)}</span
                        >
                      {/if}
                    </div>
                    <TenderTiles
                      aria-label="Part {i + 1} method"
                      value={row.method}
                      options={tenderOptions(tenders).filter((o) => o.value !== 'split')}
                      onValueChange={(v) =>
                        (rows = rows.map((r) =>
                          r.id === row.id ? { ...r, method: v as ManualTender } : r,
                        ))}
                    />
                    {#if splitMode === 'custom'}
                      <MoneyInput
                        aria-label="Part {i + 1} amount"
                        value={row.amount}
                        {currency}
                        oninput={(e) =>
                          (rows = rows.map((r) =>
                            r.id === row.id ? { ...r, amount: e.currentTarget.value } : r,
                          ))}
                        class="[&_input]:h-12"
                      />
                    {/if}
                    {#if row.method === 'card'}
                      <Input
                        aria-label="Part {i + 1} card slip reference"
                        value={row.reference}
                        maxlength={255}
                        autocomplete="off"
                        placeholder="Card slip reference"
                        class="h-12"
                        oninput={(e) =>
                          (rows = rows.map((r) =>
                            r.id === row.id ? { ...r, reference: e.currentTarget.value } : r,
                          ))}
                      />
                    {/if}
                    {#if problem && problem.kind === 'row'}<p class="text-sm text-destructive">
                        {problem.message}
                      </p>{/if}
                  </li>
                {/each}
              </ul>
              {#if splitMode === 'custom'}
                <Button
                  variant="outline"
                  class="h-12 self-start"
                  onclick={() =>
                    (rows = [
                      ...rows,
                      {
                        id: ++seq,
                        method: splitOrder[0] ?? 'cash',
                        amount: fromMinorUnits(
                          balance - assigned > 0n ? balance - assigned : 0n,
                          currency,
                        ),
                        reference: '',
                      },
                    ])}
                >
                  <Icon name="plus" />Add part
                </Button>
              {/if}
              <p
                class={cn(
                  'text-sm font-medium tabular-nums',
                  assigned === balance ? 'text-success' : 'text-warning-soft-foreground',
                )}
                aria-live="polite"
              >
                {assigned === balance
                  ? `${m(0n)} left`
                  : assigned < balance
                    ? `${m(balance - assigned)} left to assign`
                    : `${m(assigned - balance)} too much`}
              </p>
            </div>
          {/if}

          {#if method !== 'split'}
            <div class="flex flex-wrap gap-x-4">
              <Button
                variant="link"
                class="h-12 px-0"
                aria-pressed={keypadTarget === 'amount'}
                onclick={() => {
                  if (keypadTarget === 'amount') {
                    keypadTarget = 'cash';
                    partialMinor = null;
                  } else {
                    keypadTarget = 'amount';
                    partialMinor = 0n;
                  }
                }}
              >
                {keypadTarget === 'amount' ? 'Pay the full amount' : 'Pay a different amount'}
              </Button>
              {#if method === 'card' || method === 'upi'}
                <Button
                  variant="link"
                  class="h-12 px-0"
                  aria-expanded={tipOpen}
                  onclick={() => (tipOpen = !tipOpen)}
                >
                  {tipMinor > 0n ? `Tip ${m(tipMinor)}` : 'Add tip'}
                </Button>
              {/if}
            </div>
            {#if tipOpen}
              <div class="flex flex-wrap items-center gap-2" role="group" aria-label="Tip">
                {#each [2000n, 5000n, 10000n] as t (t)}
                  <Button
                    variant="outline"
                    class={cn(
                      'h-12 shadow-none',
                      tipMinor === t && 'border-transparent bg-accent text-accent-foreground',
                    )}
                    aria-pressed={tipMinor === t}
                    onclick={() => (tipMinor = tipMinor === t ? 0n : t)}
                  >
                    {m(t).replace(/\.00$/, '')}
                  </Button>
                {/each}
                <MoneyInput
                  aria-label="Custom tip"
                  bind:value={tipCustom}
                  {currency}
                  class="w-32 [&_input]:h-12"
                  oninput={() => (tipMinor = toMinor(tipCustom) ?? 0n)}
                />
              </div>
            {/if}
          {/if}
        {/if}
      </div>

      {#if !blocked && tenders.length > 0 && (method === 'cash' || keypadTarget === 'amount')}
        <div
          class="flex flex-col gap-3 @[42rem]:self-start @[42rem]:rounded-3xl @[42rem]:bg-muted/50 @[42rem]:p-4"
        >
          <span class="text-sm text-muted-foreground">
            {keypadTarget === 'amount' ? 'Type the amount paying now' : 'Type what was handed over'}
          </span>
          <Keypad label={keypadTarget === 'amount' ? 'Amount' : 'Cash received'} onKey={press} />
        </div>
      {/if}
    </div>
  </div>

  <footer
    class="flex shrink-0 flex-col gap-2 border-t border-border/70 bg-card px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-6"
  >
    {#if error}
      <Alert tone={unknown ? 'warning' : 'destructive'} role="alert">{error}</Alert>
    {/if}
    {#if guard}
      <!-- POS-FR-44: no Pay button while the charge may have gone through; the
           order stays open and the guard shows wherever it is opened. -->
      <Button variant="outline" class="h-14 w-full rounded-2xl text-base" onclick={payLater}
        >Leave for now</Button
      >
    {:else}
      <div class="flex flex-col-reverse gap-2 @[30rem]:flex-row">
        <Button variant="ghost" class="h-14 @[30rem]:w-36" onclick={payLater} disabled={busy}
          >Pay later</Button
        >
        <Button
          class="h-14 w-full min-w-0 justify-between rounded-2xl px-5 text-base font-semibold shadow-sm @[30rem]:w-auto @[30rem]:flex-1"
          disabled={busy || countdown.active || blocked || tenders.length === 0}
          onclick={pay}
          aria-keyshortcuts="Enter"
        >
          <span class="flex min-w-0 items-center gap-2 truncate">
            {#if busy}<Spinner class="size-4" label="" /> Recording…
            {:else if countdown.active}Try again in {countdown.remaining}s
            {:else if unknown}Retry
            {:else}{recordLabel}{/if}
          </span>
          {#if showKeys && !busy}<Kbd
              class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground"
              >Enter</Kbd
            >{/if}
        </Button>
      </div>
    {/if}
  </footer>
</div>

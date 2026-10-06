<script lang="ts">
  import {
    ApiError,
    TENDER_LABELS,
    changeDue,
    fetchPosOrder,
    fromMinorUnits,
    generateUpiQr,
    newAttemptKey,
    outcomeUnknown,
    quickCashAmounts,
    recordPayment,
    recordSplitPayment,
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
    Dialog,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    QrCode,
    SegmentedControl,
    Spinner,
    cn,
  } from '@ocopus/ui';
  import { cardReferenceSchema, firstIssue, upiReferenceSchema } from '@ocopus/validation';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { money } from './money';

  /**
   * Taking payment for a created order (PRD 03 §5.9). It always charges the
   * order's server `balanceDue`, never the cart. One idempotency key per
   * attempt (method + amount + order), resent unchanged on a retry until a
   * definitive answer, so a timeout can't record the money twice
   * (POS-FR-36). Cash shows change from what was handed over; card needs
   * the slip reference; UPI shows the business's QR and takes an optional
   * UTR; a split is two or more tenders that add up to the balance exactly,
   * sent with one key. A part payment keeps the dialog open on the new
   * balance (POS-FR-39). Closing with a balance left saves the order unpaid.
   */
  interface Props {
    order: PosOrder | null;
    businessId: string;
    tenders: readonly ManualTender[];
    upiQr: boolean;
    businessName: string;
    onUpdate: (order: PosOrder) => void;
    onPaid: (order: PosOrder) => void;
    onClose: (order: PosOrder) => void;
  }

  let { order, businessId, tenders, upiQr, businessName, onUpdate, onPaid, onClose }: Props =
    $props();
  const client = browserStaffClient();
  const countdown = new RetryCountdown();

  type Method = ManualTender | 'split';
  const currency = $derived(order?.currency ?? 'INR');
  const balance = $derived(order?.balanceDueMinor ?? 0n);
  const m = (minor: bigint) => money(minor, currency);
  const toMinor = (v: string): bigint | null => {
    if (!v.trim()) return null;
    try {
      return toMinorUnits(v, currency);
    } catch {
      return null;
    }
  };
  const decimal = (minor: bigint) => fromMinorUnits(minor, currency);

  // Seeded from the order each time its balance changes; editable after.
  let method = $state<Method>('cash');
  let amount = $derived(order ? decimal(order.balanceDueMinor) : '');
  let tendered = $derived('');
  let reference = $state('');
  let tip = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let unknown = $state(false);
  let attempt: { key: string; fingerprint: string } | null = null;
  let submitButton = $state<HTMLElement | null>(null);

  interface Row {
    id: number;
    method: ManualTender;
    amount: string;
    cashReceived: string;
    reference: string;
  }
  let rowSeq = 0;
  // Cash first, then the first other tender: the usual "part cash, part UPI/card".
  const splitOrder = $derived([
    ...tenders.filter((t) => t === 'cash'),
    ...tenders.filter((t) => t !== 'cash'),
  ]);
  const defaultSplitMethod = (i: number): ManualTender =>
    splitOrder[Math.min(i, splitOrder.length - 1)] ?? 'cash';
  const evenRows = (n: number, total: bigint): Row[] =>
    splitEvenly(total, n).map((a, i) => ({
      id: ++rowSeq,
      method: defaultSplitMethod(i),
      amount: decimal(a),
      cashReceived: '',
      reference: '',
    }));
  let rows = $derived<Row[]>(order ? evenRows(2, order.balanceDueMinor) : []);

  const amountMinor = $derived(toMinor(amount));
  const tenderedMinor = $derived(toMinor(tendered));
  const change = $derived(
    method === 'cash' && amountMinor !== null && tenderedMinor !== null
      ? changeDue(tenderedMinor, amountMinor)
      : null,
  );
  const quick = $derived(quickCashAmounts(amountMinor ?? balance, currency));
  const drafts = $derived(
    rows.map((r) => ({
      method: r.method,
      amountMinor: toMinor(r.amount),
      cashReceivedMinor: toMinor(r.cashReceived),
      reference: r.reference,
    })),
  );
  const problems = $derived(splitProblems(drafts, balance));
  const assigned = $derived(drafts.reduce((s, d) => s + (d.amountMinor ?? 0n), 0n));

  const methodOptions = $derived([
    ...tenders.map((t) => ({ value: t, label: TENDER_LABELS[t], icon: tenderIcon(t) })),
    ...(tenders.length > 0 ? [{ value: 'split', label: 'Split', icon: 'split' as const }] : []),
  ]);

  function tenderIcon(t: ManualTender) {
    return t === 'cash'
      ? ('cash' as const)
      : t === 'card'
        ? ('card' as const)
        : t === 'upi'
          ? ('qr' as const)
          : ('payments' as const);
  }

  // The UPI QR for the amount being paid (fetched when UPI is chosen).
  let qr = $state<{ amount: bigint; value: string } | null>(null);
  let qrError = $state<string | null>(null);
  let qrLoading = $state(false);
  async function loadQr() {
    if (!order || !upiQr || amountMinor === null || amountMinor <= 0n) return;
    if (qr?.amount === amountMinor) return;
    qrLoading = true;
    qrError = null;
    try {
      const r = await generateUpiQr(
        client,
        businessId,
        amountMinor,
        currency,
        `Order ${order.orderNumber}`,
      );
      qr = { amount: amountMinor, value: r.upiString };
    } catch (e) {
      qr = null;
      qrError = toPresentedError(e).message;
    } finally {
      qrLoading = false;
    }
  }

  function key(fingerprint: string): string {
    if (attempt && attempt.fingerprint === fingerprint) return attempt.key;
    attempt = { key: newAttemptKey(), fingerprint };
    return attempt.key;
  }

  function validateSingle(): string | null {
    if (amountMinor === null || amountMinor <= 0n) return 'Enter the amount being paid';
    if (amountMinor > balance) return `That's more than the ${m(balance)} due`;
    if (method === 'cash' && tenderedMinor !== null && tenderedMinor < amountMinor) {
      return 'Cash received is less than the amount';
    }
    if (method === 'card') return firstIssue(cardReferenceSchema, reference);
    if (method === 'upi' || method === 'wallet') return firstIssue(upiReferenceSchema, reference);
    return null;
  }

  async function settle(after: () => Promise<void>) {
    busy = true;
    error = null;
    try {
      await after();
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
            : p.message;
        // A 400 (already paid, more than the balance) may mean the order moved on.
        if (failure instanceof ApiError && failure.status === 400 && order) {
          const fresh = await fetchPosOrder(client, businessId, order.id).catch(() => null);
          if (fresh) finish(fresh);
        }
      }
    } finally {
      busy = false;
    }
  }

  function finish(fresh: PosOrder) {
    if (fresh.balanceDueMinor <= 0n || fresh.paymentStatus === 'paid') onPaid(fresh);
    else onUpdate(fresh);
  }

  async function pay(event: SubmitEvent) {
    event.preventDefault();
    if (!order || busy || countdown.active) return;
    if (method === 'split') {
      if (problems.length > 0) {
        error = problems.some((p) => p.kind === 'sum' || p.kind === 'too-few')
          ? 'The parts need to add up to the amount due.'
          : 'Fix the part marked above.';
        return;
      }
      const parts = drafts.map((d) => ({
        method: d.method,
        amountMinor: d.amountMinor!,
        cashReceivedMinor: d.cashReceivedMinor,
        reference: d.reference,
      }));
      const k = key(
        `split|${order.id}|${parts.map((p) => `${p.method}:${p.amountMinor}`).join(',')}`,
      );
      await settle(async () => {
        await recordSplitPayment(client, businessId, order.id, parts, k, currency);
        finish(await fetchPosOrder(client, businessId, order.id));
      });
      return;
    }
    const problem = validateSingle();
    if (problem) {
      error = problem;
      return;
    }
    const tipMinor = method === 'cash' ? null : toMinor(tip);
    const k = key(`${method}|${order.id}|${amountMinor}|${tipMinor ?? 0n}`);
    await settle(async () => {
      const r = await recordPayment(
        client,
        businessId,
        {
          orderId: order.id,
          method: method as ManualTender,
          amountMinor: amountMinor!,
          cashReceivedMinor: method === 'cash' ? (tenderedMinor ?? amountMinor) : null,
          reference,
          tipMinor,
          idempotencyKey: k,
        },
        currency,
      );
      reference = '';
      tip = '';
      finish(
        await fetchPosOrder(client, businessId, order.id).catch(() => ({
          ...order,
          balanceDueMinor: r.remainingMinor,
          paymentStatus: r.orderPaymentStatus,
        })),
      );
    });
  }

  function close(open: boolean) {
    if (open || !order) return;
    // Never close mid-request: the answer decides what the till shows next.
    if (busy) return;
    countdown.stop();
    attempt = null;
    error = null;
    unknown = false;
    onClose(order);
  }

  function setMethod(v: string) {
    method = v as Method;
    error = null;
    attempt = null;
    if (method === 'upi') void loadQr();
  }
</script>

<Dialog.Root open={order !== null} onOpenChange={close}>
  <Dialog.Content
    class="max-w-xl gap-0 p-0"
    closeLabel="Close and pay later"
    onOpenAutoFocus={(e) => {
      // Enter records the exact balance in the default tender (keyboard sale, POS-FR-57).
      e.preventDefault();
      submitButton?.focus();
    }}
  >
    {#if order}
      <Dialog.Header class="gap-1 border-b px-6 pt-6 pr-14 pb-4">
        <Dialog.Title>Take payment</Dialog.Title>
        <Dialog.Description>
          Order {order.orderNumber}
          {#if order.payments.length > 0}· {m(order.pricing.totalMinor)} total, {m(
              order.pricing.totalMinor - balance,
            )} paid{/if}
        </Dialog.Description>
      </Dialog.Header>

      <form class="flex flex-col gap-5 px-6 py-5" onsubmit={pay} novalidate>
        <div class="flex items-baseline justify-between gap-3">
          <span class="text-sm text-muted-foreground">Due now</span>
          <span
            class="text-3xl font-semibold tracking-tight text-foreground tabular-nums"
            data-balance-due>{m(balance)}</span
          >
        </div>

        {#if tenders.length === 0}
          <Alert tone="warning" role="status"
            >No payment methods are turned on for this business. An owner can choose them in
            Settings.</Alert
          >
        {:else}
          <SegmentedControl
            aria-label="Payment method"
            block
            size="touch"
            value={method}
            onValueChange={setMethod}
            options={methodOptions}
          />

          {#if method !== 'split'}
            <Field.Root required>
              <Field.Label>Amount</Field.Label>
              <MoneyInput
                bind:value={amount}
                {currency}
                class="[&_input]:h-12 [&_input]:text-lg"
                oninput={() => (attempt = null)}
              />
              {#if amountMinor !== null && amountMinor < balance && amountMinor > 0n}
                <Field.Description
                  >Part payment: {m(balance - amountMinor)} stays due.</Field.Description
                >
              {/if}
            </Field.Root>
          {/if}

          {#if method === 'cash'}
            <div class="flex flex-col gap-3">
              <div class="flex flex-wrap gap-2" role="group" aria-label="Cash handed over">
                {#each quick as q, i (q)}
                  <Button
                    variant="outline"
                    size="touch"
                    class="tabular-nums"
                    aria-pressed={tenderedMinor === q}
                    onclick={() => (tendered = decimal(q))}
                  >
                    {i === 0 ? `Exact` : m(q)}
                  </Button>
                {/each}
              </div>
              <Field.Root>
                <Field.Label>Cash received</Field.Label>
                <MoneyInput
                  bind:value={tendered}
                  {currency}
                  placeholder={decimal(amountMinor ?? balance)}
                  class="[&_input]:h-12 [&_input]:text-lg"
                />
              </Field.Root>
              <div class="flex items-baseline justify-between border-t pt-3" aria-live="polite">
                <span class="text-sm text-muted-foreground">Change to give</span>
                <span class="text-xl font-semibold text-foreground tabular-nums" data-change>
                  {change !== null ? m(change) : tenderedMinor !== null ? 'Not enough' : m(0n)}
                </span>
              </div>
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
            <Field.Root>
              <Field.Label>Tip</Field.Label>
              <MoneyInput bind:value={tip} {currency} />
            </Field.Root>
          {:else if method === 'upi'}
            <div class="flex flex-col items-start gap-4 sm:flex-row">
              {#if upiQr}
                <div
                  class="flex size-48 shrink-0 items-center justify-center rounded-xl border bg-scan-paper p-2"
                >
                  {#if qrLoading}
                    <Spinner class="size-6 text-muted-foreground" label="Making the QR" />
                  {:else if qr && qr.amount === amountMinor}
                    <QrCode
                      value={qr.value}
                      label="UPI QR for {m(qr.amount)} to {businessName}"
                      size={176}
                    />
                  {:else}
                    <Button
                      variant="outline"
                      size="sm"
                      onclick={loadQr}
                      disabled={amountMinor === null}>Show QR</Button
                    >
                  {/if}
                </div>
              {/if}
              <div class="flex min-w-0 flex-1 flex-col gap-3">
                {#if qrError}<p class="text-sm text-muted-foreground">{qrError}</p>{/if}
                <p class="text-sm text-muted-foreground">
                  Ask the customer to scan and pay {amountMinor !== null ? m(amountMinor) : ''}.
                  Record it once their app shows success.
                </p>
                <Field.Root>
                  <Field.Label>UTR (optional)</Field.Label>
                  <Input
                    bind:value={reference}
                    maxlength={255}
                    autocomplete="off"
                    inputmode="numeric"
                  />
                </Field.Root>
              </div>
            </div>
          {:else if method === 'wallet'}
            <Field.Root>
              <Field.Label>Reference (optional)</Field.Label>
              <Input bind:value={reference} maxlength={255} autocomplete="off" />
            </Field.Root>
          {:else}
            <div class="flex flex-col gap-3">
              <ul class="flex flex-col divide-y border-y" aria-label="Payment parts">
                {#each rows as row, i (row.id)}
                  {@const problem = problems.find((p) => p.kind === 'row' && p.index === i)}
                  <li class="flex flex-col gap-2 py-3">
                    <div class="flex items-center gap-2">
                      <span class="w-14 shrink-0 text-sm text-muted-foreground">Part {i + 1}</span>
                      <SegmentedControl
                        aria-label="Part {i + 1} method"
                        value={row.method}
                        onValueChange={(v) =>
                          (rows = rows.map((r) =>
                            r.id === row.id ? { ...r, method: v as ManualTender } : r,
                          ))}
                        options={tenders.map((t) => ({ value: t, label: TENDER_LABELS[t] }))}
                        class="min-w-0"
                      />
                      {#if rows.length > 2}
                        <IconButton
                          label="Remove part {i + 1}"
                          icon="close"
                          size="sm"
                          class="ml-auto"
                          onclick={() => (rows = rows.filter((r) => r.id !== row.id))}
                        />
                      {/if}
                    </div>
                    <div class="grid gap-2 sm:grid-cols-2">
                      <MoneyInput
                        aria-label="Part {i + 1} amount"
                        value={row.amount}
                        {currency}
                        oninput={(e) =>
                          (rows = rows.map((r) =>
                            r.id === row.id ? { ...r, amount: e.currentTarget.value } : r,
                          ))}
                      />
                      {#if row.method === 'cash'}
                        <MoneyInput
                          aria-label="Part {i + 1} cash received"
                          value={row.cashReceived}
                          {currency}
                          placeholder="Cash received"
                          oninput={(e) =>
                            (rows = rows.map((r) =>
                              r.id === row.id ? { ...r, cashReceived: e.currentTarget.value } : r,
                            ))}
                        />
                      {:else}
                        <Input
                          aria-label="Part {i + 1} reference"
                          value={row.reference}
                          maxlength={255}
                          autocomplete="off"
                          placeholder={row.method === 'card'
                            ? 'Card slip reference'
                            : 'Reference (optional)'}
                          oninput={(e) =>
                            (rows = rows.map((r) =>
                              r.id === row.id ? { ...r, reference: e.currentTarget.value } : r,
                            ))}
                        />
                      {/if}
                    </div>
                    {#if problem && problem.kind === 'row'}<p class="text-sm text-destructive">
                        {problem.message}
                      </p>{/if}
                  </li>
                {/each}
              </ul>
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onclick={() =>
                      (rows = [
                        ...rows,
                        {
                          id: ++rowSeq,
                          method: tenders[0] ?? 'cash',
                          amount: '',
                          cashReceived: '',
                          reference: '',
                        },
                      ])}
                  >
                    <Icon name="plus" />Add part
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onclick={() =>
                      (rows = evenRows(rows.length, balance).map((r, i) => ({
                        ...r,
                        method: rows[i]?.method ?? r.method,
                      })))}
                  >
                    Split evenly
                  </Button>
                </div>
                <span
                  class={cn(
                    'text-sm tabular-nums',
                    assigned === balance
                      ? 'text-muted-foreground'
                      : 'font-medium text-warning-soft-foreground',
                  )}
                  aria-live="polite"
                >
                  {assigned === balance
                    ? 'Adds up'
                    : assigned < balance
                      ? `${m(balance - assigned)} left to assign`
                      : `${m(assigned - balance)} too much`}
                </span>
              </div>
            </div>
          {/if}
        {/if}

        {#if error}
          <Alert tone={unknown ? 'warning' : 'destructive'} role="alert">{error}</Alert>
        {/if}

        <div class="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-between">
          <Button variant="ghost" size="touch" onclick={() => close(false)} disabled={busy}
            >Pay later</Button
          >
          <Button
            bind:ref={submitButton}
            type="submit"
            size="touch"
            class="sm:min-w-56"
            disabled={busy || countdown.active || tenders.length === 0}
          >
            {#if busy}
              <Spinner class="size-4" label="" /> Recording…
            {:else if countdown.active}
              Try again in {countdown.remaining}s
            {:else if unknown}
              Retry
            {:else if method === 'split'}
              Record {m(balance)} split
            {:else}
              Record {amountMinor !== null && amountMinor > 0n ? m(amountMinor) : ''}
              {TENDER_LABELS[method].toLowerCase()}
            {/if}
          </Button>
        </div>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

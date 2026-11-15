<script lang="ts">
  import {
    ApiError,
    ORDERS_API,
    changeDue,
    drawerClosedRefusal,
    fetchGatewayAttempt,
    fetchOrderReceipt,
    fetchPosOrder,
    gatewayAttemptKey,
    fromMinorUnits,
    generateUpiQr,
    keypadEntry,
    newAttemptKey,
    outcomeUnknown,
    quickCashAmounts,
    recordPayment,
    recordReturnCreditPayment,
    recordOnAccountPayment,
    invalidateReceivables,
    recordStoredValuePayment,
    invalidateStoredValue,
    recordSplitPayment,
    toApiAmount,
    callNumber,
    splitEvenly,
    splitProblems,
    toMinorUnits,
    toPresentedError,
    type BillSplitRequest,
    type ManualTender,
    type PosOrder,
    type PosReceipt,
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
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { cardReferenceSchema, firstIssue, upiReferenceSchema } from '@ocopus/validation';
  import { untrack } from 'svelte';
  import GatewayGuard from './GatewayGuard.svelte';
  import SplitBillSection from './SplitBillSection.svelte';
  import SplitReceipts from './SplitReceipts.svelte';
  import { m } from '@ocopus/i18n/messages';
  import { orderTypeLabel } from '$lib/i18n/labels';
  import RichText from '$lib/i18n/RichText.svelte';
  import { slot } from '$lib/i18n/rich';
  import { RetryCountdown } from '$lib/session/retry-countdown.svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import { money } from '$lib/pos/money';
  import { tenderLabel, tenderOptions, type TenderChoice } from '$lib/pos/tenders';
  import { track } from '$lib/analytics/gate';
  import { offlineState } from '$lib/offline/status.svelte';
  import ReturnCreditTender from '$lib/returns/ReturnCreditTender.svelte';
  import OnAccountTender from '$lib/receivables/OnAccountTender.svelte';
  import StoreCreditTender from '$lib/stored-value/StoreCreditTender.svelte';
  import GiftVoucherTender from '$lib/stored-value/GiftVoucherTender.svelte';
  import DrawerOpenSheet from '$lib/pos/DrawerOpenSheet.svelte';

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
    /** ORD-5: offer "Return credit" as a payment (online only). */
    returnCredit?: boolean;
    /** Opened from an exchange: this credit is looked up straight away. */
    initialCreditId?: string | null;
    /** A return credit paid part or all of the bill. */
    onReturnCreditUsed?: () => void;
    /**
     * RX-31: offer "On account" (online only, the caller may). `customer` is
     * the bill's customer (null asks for one).
     */
    onAccount?: { customer: { id: string; name: string } | null } | null;
    /**
     * RX-48: offer "Store credit" (the bill's customer's wallet) and "Gift
     * voucher" as payments (online only).
     */
    storedValue?: {
      customer: { id: string; name: string } | null;
      wallet: boolean;
      voucher: boolean;
      timeZone?: string;
    } | null;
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
    returnCredit = false,
    initialCreditId = null,
    onReturnCreditUsed,
    onAccount = null,
    storedValue = null,
  }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const countdown = new RetryCountdown();
  const currency = $derived(order.currency);
  const balance = $derived(order.balanceDueMinor);
  const fmt = (minor: bigint) => money(minor, currency);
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
  /**
   * QA P0-3: cash refused because no drawer is open. Managers may record it
   * as late cash in the last drawer session (the server says who may).
   */
  let drawerClosed = $state<{ canRecordLate: boolean } | null>(null);
  /** CQ-3 (RE-5): the inline "Open the drawer" sheet; the payment retries after. */
  let drawerSheet = $state(false);
  let unknown = $state(false);
  let attempt: { key: string; fingerprint: string } | null = null;

  // ── Split bill (QA P2-1): one guest's share as its own payment ─────────
  let splitOpen = $state(false);
  let billShare = $state.raw<{
    request: BillSplitRequest;
    totalMinor: bigint;
    label: string;
  } | null>(null);
  /** The order's receipt after a share was paid: each share's own receipt. */
  let shareReceipt = $state.raw<PosReceipt | null>(null);
  function toggleSplit() {
    splitOpen = !splitOpen;
    billShare = null;
    partialMinor = null;
    keypadTarget = 'cash';
    tenderedMinor = null;
    attempt = null;
    error = null;
    if (splitOpen && method === 'split') method = tenders[0] ?? 'cash';
  }

  const amountMinor = $derived(
    splitOpen ? (billShare?.totalMinor ?? 0n) : (partialMinor ?? balance),
  );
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
    drawerClosed = null;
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
    drawerClosed = null;
    try {
      await run();
      attempt = null;
      unknown = false;
    } catch (failure) {
      if (outcomeUnknown(failure)) {
        unknown = true;
        error = m.pay_unknown_outcome();
      } else {
        drawerClosed = drawerClosedRefusal(failure);
        // CQ-3: refused before anything was written, and the same payment is
        // retried once the drawer is open: keep its key. Any other refusal
        // starts a new attempt.
        if (!drawerClosed) attempt = null;
        unknown = false;
        const p = toPresentedError(failure);
        if (p.retryAfterSeconds) countdown.start(p.retryAfterSeconds);
        error = drawerClosed
          ? null
          : failure instanceof ApiError && failure.code === 'GATEWAY_METHOD_NOT_MANUAL'
            ? m.pay_use_gateway()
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

  async function pay(opts: { lateCash?: boolean } = {}) {
    if (busy || countdown.active || blocked) return;
    const lateCash = opts.lateCash === true;
    if (method === 'split') {
      if (problems.length > 0) {
        error = problems.some((p) => p.kind === 'sum' || p.kind === 'too-few')
          ? m.pay_split_sum()
          : m.pay_split_fix_part();
        return;
      }
      const list = drafts.map((d) => ({
        method: d.method,
        amountMinor: d.amountMinor!,
        reference: d.reference,
      }));
      const k = key(
        `split|${order.id}|${list.map((p) => `${p.method}:${p.amountMinor}`).join(',')}|${lateCash}`,
      );
      await settle(async () => {
        await recordSplitPayment(client, businessId, order.id, list, k, currency, { lateCash });
        track('pos_payment_completed', { method: 'split' });
        if (list.some((p) => p.method === 'cash')) onCashTendered?.();
        finish(await fetchPosOrder(client, businessId, order.id), null);
      });
      return;
    }
    if (splitOpen && !billShare) {
      error = m.pay_split_pick_items();
      return;
    }
    if (amountMinor <= 0n) {
      error = m.pay_amount_required();
      return;
    }
    const cashIn = method === 'cash' ? (tenderedMinor ?? amountMinor) : null;
    if (cashIn !== null && cashIn < amountMinor) {
      error = m.pay_cash_short({ amount: fmt(amountMinor) });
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
    const split = splitOpen && billShare ? billShare.request : null;
    const k = key(
      `${method}|${order.id}|${amountMinor}|${tip}|${lateCash}|${split ? JSON.stringify(split) : ''}`,
    );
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
          lateCash,
          split,
        },
        currency,
      );
      track('pos_payment_completed', { method });
      const changeMinor = r.changeMinor ?? (cashIn !== null ? cashIn - amountMinor : null);
      if (method === 'cash') onCashTendered?.();
      reference = '';
      if (split) {
        billShare = null;
        void fetchOrderReceipt(client, businessId, order.id)
          .then((r) => (shareReceipt = r))
          .catch(() => {});
      }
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

  /**
   * ORD-5: a return credit as its own payment on this bill, up to what is
   * due; the server checks the balance again under its lock and what is
   * left stays on the credit. One key per attempt, resent on a retry.
   */
  /** Bumped after a credit payment: the tender starts afresh (its balance is spent). */
  let creditRound = $state(0);
  async function payWithCredit(c: { creditId: string; amountMinor: bigint }) {
    if (busy || countdown.active || blocked) return;
    const k = key(`credit|${order.id}|${c.creditId}|${c.amountMinor}`);
    await settle(async () => {
      await recordReturnCreditPayment(client, businessId, {
        orderId: order.id,
        creditId: c.creditId,
        amount: toApiAmount(c.amountMinor, currency),
        idempotencyKey: k,
      });
      track('pos_payment_completed', { method: 'return_credit' });
      onReturnCreditUsed?.();
      creditRound += 1;
      finish(await fetchPosOrder(client, businessId, order.id), null);
    });
  }

  /**
   * RX-31: what is due goes on the customer's account; the server checks the
   * credit limit under the customer's lock. One key per attempt.
   */
  async function payOnAccount(dueMinor: bigint) {
    if (busy || countdown.active || blocked || dueMinor <= 0n) return;
    const k = key(`on_account|${order.id}|${dueMinor}`);
    await settle(async () => {
      await recordOnAccountPayment(client, businessId, {
        orderId: order.id,
        amount: toApiAmount(dueMinor, currency),
        idempotencyKey: k,
      });
      track('pos_payment_completed', { method: 'on_account' });
      void invalidateReceivables(queryClient, businessId);
      finish(await fetchPosOrder(client, businessId, order.id), null);
    });
  }

  /**
   * RX-48: store credit or a gift voucher as its own payment on this bill,
   * up to what is due; the server checks the balance again under its lock
   * and what is left stays there. One key per attempt, resent on a retry.
   */
  let storedValueRound = $state(0);
  async function payWithStoredValue(
    spend:
      | { method: 'store_credit'; amountMinor: bigint }
      | { method: 'gift_voucher'; amountMinor: bigint; code: string },
  ) {
    if (busy || countdown.active || blocked || spend.amountMinor <= 0n) return;
    const k = key(`${spend.method}|${order.id}|${spend.amountMinor}`);
    await settle(async () => {
      const amount = toApiAmount(spend.amountMinor, currency);
      await recordStoredValuePayment(
        client,
        businessId,
        spend.method === 'store_credit'
          ? { method: 'store_credit', orderId: order.id, amount, idempotencyKey: k }
          : {
              method: 'gift_voucher',
              orderId: order.id,
              amount,
              voucherCode: spend.code,
              idempotencyKey: k,
            },
      );
      track('pos_payment_completed', { method: spend.method });
      void invalidateStoredValue(queryClient, businessId);
      storedValueRound += 1;
      finish(await fetchPosOrder(client, businessId, order.id), null);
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
    splitOpen && billShare
      ? m.pay_record_share({ share: billShare.label, amount: fmt(amountMinor) })
      : method === 'split'
        ? m.pay_record_split({ amount: fmt(balance) })
        : method === 'upi'
          ? m.pay_record_upi({ amount: fmt(amountMinor) })
          : method === 'card'
            ? m.pay_record_card({ amount: fmt(amountMinor) })
            : method === 'cash'
              ? m.pay_record_cash({ amount: fmt(amountMinor) })
              : m.pay_record({ amount: fmt(amountMinor) }),
  );
  const pad4 = $derived((4 - (quick.length % 4)) % 4);
  const pad3 = $derived((3 - (quick.length % 3)) % 3);
</script>

<svelte:window onkeydown={keys} />

<div
  class="@container flex h-full min-h-0 animate-panel-in flex-col bg-canvas"
  role="region"
  aria-label={m.pay_title()}
>
  <header class="flex shrink-0 items-center justify-between gap-3 px-4 py-3 sm:px-6">
    <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">
      {m.pay_title()}
      <span class="font-normal text-muted-foreground">
        <RichText
          text={order.tableNumber
            ? m.pay_header_order_table({
                number: slot('number'),
                type: orderTypeLabel(order.orderType),
                table: order.tableNumber,
              })
            : m.pay_header_order({ number: slot('number'), type: orderTypeLabel(order.orderType) })}
        >
          {#snippet part()}<span class="font-mono font-semibold text-foreground"
              >{callNumber(order)}</span
            >{/snippet}
        </RichText>
      </span>
    </h2>
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
    <div class="mx-auto grid max-w-5xl gap-x-6 gap-y-5 @[42rem]:grid-cols-2 @[64rem]:gap-x-8">
      <div class="flex min-w-0 flex-col gap-5">
        <div class="flex flex-col gap-1">
          <span class="text-sm text-muted-foreground"
            >{splitOpen
              ? (billShare?.label ?? m.pay_split_bill())
              : partialMinor !== null
                ? m.pay_paying_now()
                : m.pay_due()}</span
          >
          <span
            class="text-[2.5rem] leading-[3rem] font-bold tracking-tight text-foreground tabular-nums"
            data-balance-due
          >
            {fmt(amountMinor)}
          </span>
          {#if splitOpen}
            <span class="text-sm text-muted-foreground tabular-nums"
              >{m.pay_partial_of_due({ due: fmt(balance), rest: fmt(balance - amountMinor) })}</span
            >
          {:else if partialMinor !== null}
            <span class="text-sm text-muted-foreground tabular-nums"
              >{m.pay_partial_of_due({ due: fmt(balance), rest: fmt(balance - amountMinor) })}</span
            >
          {:else if order.payments.length > 0}
            <span class="text-sm text-muted-foreground tabular-nums"
              >{m.pay_total_paid({
                total: fmt(order.pricing.totalMinor),
                paid: fmt(order.pricing.totalMinor - balance),
              })}</span
            >
          {:else if totalChanged}
            <span class="text-sm font-medium text-foreground"
              >{m.pay_total_updated({ amount: fmt(order.pricing.totalMinor) })}</span
            >
          {/if}
        </div>

        {#if selfReport}
          <Alert tone="warning" title={m.pay_self_report_title()} role="alert">
            {m.pay_self_report_body({ amount: fmt(selfReport.amountMinor) })}
            {#snippet actions()}
              <Button variant="outline" size="sm" href="{tenant}/orders/{order.id}"
                >{m.pay_open_order()}</Button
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
            <RichText text={m.pay_guard_manager_clears({ link: slot('link') })}>
              {#snippet part()}<a
                  class="font-medium text-foreground underline underline-offset-2"
                  href="{tenant}/orders/{order.id}">{m.pay_order_page()}</a
                >{/snippet}
            </RichText>
          </p>
        {:else if tenders.length === 0}
          <Alert tone="warning" role="status">{m.pay_no_methods()}</Alert>
        {:else}
          {#if returnCredit && !splitOpen && method !== 'split'}
            {#key creditRound}
              <ReturnCreditTender
                {businessId}
                {currency}
                dueMinor={balance}
                offline={offlineState.active}
                {initialCreditId}
                customerId={order.customerId ?? null}
                {busy}
                onApply={(c) => void payWithCredit(c)}
              />
            {/key}
          {/if}
          {#if storedValue && !splitOpen && method !== 'split'}
            {#key storedValueRound}
              {#if storedValue.wallet}
                <StoreCreditTender
                  {businessId}
                  {currency}
                  customer={storedValue.customer}
                  dueMinor={balance}
                  offline={offlineState.active}
                  {busy}
                  onApply={(w) =>
                    void payWithStoredValue({ method: 'store_credit', amountMinor: w.amountMinor })}
                />
              {/if}
              {#if storedValue.voucher}
                <GiftVoucherTender
                  {businessId}
                  {currency}
                  timeZone={storedValue.timeZone}
                  dueMinor={balance}
                  offline={offlineState.active}
                  {busy}
                  onApply={(v) =>
                    void payWithStoredValue({
                      method: 'gift_voucher',
                      amountMinor: v.amountMinor,
                      code: v.code,
                    })}
                />
              {/if}
            {/key}
          {/if}
          {#if onAccount && !splitOpen && method !== 'split'}
            <OnAccountTender
              {businessId}
              {currency}
              customer={onAccount.customer}
              dueMinor={balance}
              offline={offlineState.active}
              {busy}
              onPut={(due) => void payOnAccount(due)}
            />
          {/if}
          {#if order.orderType === 'dine_in' || order.payments.length > 0 || splitOpen}
            <Button
              variant={splitOpen ? 'secondary' : 'outline'}
              class="h-12 self-start rounded-xl shadow-none"
              aria-pressed={splitOpen}
              onclick={toggleSplit}
              data-split-toggle
            >
              <Icon name="split" size={20} />{splitOpen
                ? m.pay_split_bill_close()
                : m.pay_split_bill()}
            </Button>
          {/if}
          {#if splitOpen}
            <SplitBillSection
              {client}
              {businessId}
              orderId={order.id}
              {currency}
              version={`${balance}`}
              onShare={(s) => (billShare = s)}
            />
          {/if}
          {#if shareReceipt}
            <SplitReceipts receipt={shareReceipt} {timezone} />
          {/if}
          <TenderTiles
            value={method}
            options={splitOpen ? options.filter((o) => o.value !== 'split') : options}
            onValueChange={choose}
          />

          {#if method === 'cash'}
            <div class="flex flex-col gap-3">
              <div class="flex items-baseline justify-between gap-3">
                <span class="text-sm text-muted-foreground">{m.pay_cash_received()}</span>
                <span
                  class={cn(
                    'text-[2rem] leading-10 font-semibold tabular-nums',
                    tenderedMinor === null ? 'text-muted-foreground' : 'text-foreground',
                  )}
                  aria-live="polite"
                  data-tendered
                >
                  {tenderedMinor === null ? fmt(amountMinor) : fmt(tenderedMinor)}
                </span>
              </div>
              <div
                class="grid grid-cols-3 gap-2 @[42rem]:grid-cols-4"
                role="group"
                aria-label={m.pay_cash_handed()}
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
                    {i === 0 ? m.pay_exact() : fmt(q).replace(/\.00$/, '')}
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
                <span class="text-base font-semibold">{m.pos_success_change()}</span>
                <span
                  class={cn(
                    'text-[2.5rem] leading-[3rem] font-bold tracking-tight tabular-nums',
                    tenderedMinor !== null && change === null && 'text-destructive',
                  )}
                  data-change
                >
                  {change !== null
                    ? fmt(change)
                    : tenderedMinor !== null
                      ? m.pay_not_enough()
                      : fmt(0n)}
                </span>
              </div>
            </div>
          {:else if method === 'upi'}
            <div class="flex flex-col items-center gap-3">
              <p class="text-[2rem] leading-10 font-semibold text-foreground tabular-nums">
                {fmt(amountMinor)}
              </p>
              {#if qrError}
                <Alert tone="info" role="status" class="w-full max-w-sm">
                  {m.pay_upi_qr_failed({ error: qrError })}
                </Alert>
              {:else if upiQr}
                <div
                  class="flex size-[17rem] items-center justify-center rounded-2xl border bg-scan-paper p-4"
                >
                  {#if qrLoading}
                    <Spinner class="size-6 text-muted-foreground" label={m.pay_making_qr()} />
                  {:else if qr && qr.amount === amountMinor}
                    <QrCode
                      value={qr.value}
                      label={m.pay_upi_qr_label({ amount: fmt(qr.amount), business: businessName })}
                      size={240}
                    />
                  {:else}
                    <Button variant="outline" size="sm" onclick={loadQr}>{m.pay_show_qr()}</Button>
                  {/if}
                </div>
              {/if}
              <p class="text-center text-sm text-muted-foreground">
                {m.pay_upi_record_hint()}
              </p>
              <Field.Root class="w-full max-w-xs">
                <Field.Label>{m.pay_utr_optional()}</Field.Label>
                <Input
                  bind:value={reference}
                  maxlength={255}
                  autocomplete="off"
                  inputmode="numeric"
                  class="h-12"
                />
                <!-- CQ-22 (A-18): what a UTR is. -->
                <Field.Description>{m.pay_utr_hint()}</Field.Description>
              </Field.Root>
            </div>
          {:else if method === 'card'}
            <Field.Root required>
              <Field.Label>{m.pay_card_slip()}</Field.Label>
              <Input
                bind:value={reference}
                maxlength={255}
                autocomplete="off"
                class="h-12 text-base"
                placeholder={m.pay_card_slip_placeholder()}
              />
            </Field.Root>
          {:else if method === 'wallet'}
            <Field.Root>
              <Field.Label>{m.pay_reference_optional()}</Field.Label>
              <Input bind:value={reference} maxlength={255} autocomplete="off" class="h-12" />
            </Field.Root>
          {:else}
            <div class="flex flex-col gap-3">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <SegmentedControl
                  aria-label={m.pay_split()}
                  bind:value={splitMode}
                  size="touch"
                  options={[
                    { value: 'equal', label: m.pay_split_equal() },
                    { value: 'custom', label: m.pay_split_custom() },
                  ]}
                />
                {#if splitMode === 'equal'}
                  <span class="flex items-center gap-2 text-sm text-muted-foreground">
                    <RichText text={m.pay_split_into({ parts: slot('parts') })}>
                      {#snippet part()}<QuantityStepper
                          value={parts}
                          label={m.pay_split_parts()}
                          min={2}
                          max={6}
                          size="compact"
                          onValueChange={(v) => (parts = v)}
                        />{/snippet}
                    </RichText>
                  </span>
                {/if}
              </div>
              <ul class="flex flex-col divide-y border-y" aria-label={m.pay_payment_parts()}>
                {#each rows as row, i (row.id)}
                  {@const problem = problems.find((p) => p.kind === 'row' && p.index === i)}
                  <li class="flex flex-col gap-2 py-3">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-sm font-medium text-foreground"
                        >{m.pay_part({ n: i + 1, method: tenderLabel(row.method) })}</span
                      >
                      {#if splitMode === 'equal'}
                        <span class="text-base font-semibold text-foreground tabular-nums"
                          >{fmt(toMinor(row.amount) ?? 0n)}</span
                        >
                      {/if}
                    </div>
                    <TenderTiles
                      aria-label={m.pay_part_method({ n: i + 1 })}
                      value={row.method}
                      options={tenderOptions(tenders).filter((o) => o.value !== 'split')}
                      onValueChange={(v) =>
                        (rows = rows.map((r) =>
                          r.id === row.id ? { ...r, method: v as ManualTender } : r,
                        ))}
                    />
                    {#if splitMode === 'custom'}
                      <MoneyInput
                        aria-label={m.pay_part_amount({ n: i + 1 })}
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
                        aria-label={m.pay_part_card_slip({ n: i + 1 })}
                        value={row.reference}
                        maxlength={255}
                        autocomplete="off"
                        placeholder={m.pay_card_slip()}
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
                  <Icon name="plus" />{m.pay_add_part()}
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
                  ? m.pay_left({ amount: fmt(0n) })
                  : assigned < balance
                    ? m.pay_left_to_assign({ amount: fmt(balance - assigned) })
                    : m.pay_too_much({ amount: fmt(assigned - balance) })}
              </p>
            </div>
          {/if}

          {#if method !== 'split'}
            <div class="flex flex-wrap gap-x-4">
              <Button
                variant="link"
                class={cn('h-12 px-0', splitOpen && 'hidden')}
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
                {keypadTarget === 'amount' ? m.pay_full_amount() : m.pay_different_amount()}
              </Button>
              {#if method === 'card' || method === 'upi'}
                <Button
                  variant="link"
                  class="h-12 px-0"
                  aria-expanded={tipOpen}
                  onclick={() => (tipOpen = !tipOpen)}
                >
                  {tipMinor > 0n ? m.pay_tip_amount({ amount: fmt(tipMinor) }) : m.pay_add_tip()}
                </Button>
              {/if}
            </div>
            {#if tipOpen}
              <div class="flex flex-wrap items-center gap-2" role="group" aria-label={m.pay_tip()}>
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
                    {fmt(t).replace(/\.00$/, '')}
                  </Button>
                {/each}
                <MoneyInput
                  aria-label={m.pay_custom_tip()}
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
            {keypadTarget === 'amount' ? m.pay_type_amount_now() : m.pay_type_handed()}
          </span>
          <Keypad
            label={keypadTarget === 'amount' ? m.pay_amount() : m.pay_cash_received()}
            onKey={press}
          />
        </div>
      {/if}
    </div>
  </div>

  <footer
    class="flex shrink-0 flex-col gap-2 border-t border-border/70 bg-card px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-6"
  >
    {#if drawerClosed}
      <Alert tone="warning" title={m.pay_drawer_closed_title()}>
        {drawerClosed.canRecordLate
          ? m.pay_drawer_closed_body_manager()
          : m.pay_drawer_closed_body()}
        {#snippet actions()}
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onclick={() => (drawerSheet = true)}
            data-open-drawer-inline>{m.pay_drawer_open()}</Button
          >
          {#if drawerClosed?.canRecordLate}
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onclick={() => pay({ lateCash: true })}>{m.pay_drawer_record_late()}</Button
            >
          {/if}
        {/snippet}
      </Alert>
    {/if}
    {#if error}
      <Alert tone={unknown ? 'warning' : 'destructive'} role="alert">{error}</Alert>
    {/if}
    {#if guard}
      <!-- POS-FR-44: no Pay button while the charge may have gone through; the
           order stays open and the guard shows wherever it is opened. -->
      <Button variant="outline" class="h-14 w-full rounded-2xl text-base" onclick={payLater}
        >{m.pay_leave_for_now()}</Button
      >
    {:else}
      <div class="flex flex-col-reverse gap-2 @[30rem]:flex-row">
        <Button variant="ghost" class="h-14 @[30rem]:w-36" onclick={payLater} disabled={busy}
          >{m.pay_later()}</Button
        >
        <Button
          class="h-14 w-full min-w-0 justify-between rounded-2xl px-5 text-base font-semibold shadow-sm @[30rem]:w-auto @[30rem]:flex-1"
          disabled={busy || countdown.active || blocked || tenders.length === 0}
          onclick={() => pay()}
          aria-keyshortcuts="Enter"
        >
          <span class="flex min-w-0 items-center gap-2 truncate">
            {#if busy}<Spinner class="size-4" label="" /> {m.pay_recording()}
            {:else if countdown.active}{m.pay_try_again_in({ seconds: countdown.remaining })}
            {:else if unknown}{m.common_retry()}
            {:else}{recordLabel}{/if}
          </span>
          {#if showKeys && !busy}<Kbd
              class="border-primary-foreground/30 bg-primary-foreground/15 text-primary-foreground"
              >{m.pos_key_enter()}</Kbd
            >{/if}
        </Button>
      </div>
    {/if}
  </footer>
</div>

{#if drawerClosed}
  <!-- Mounted only with the refusal on screen (it is the only way in). -->
  <DrawerOpenSheet
    bind:open={drawerSheet}
    {businessId}
    {currency}
    onReady={() => {
      // The drawer is open: the same payment again, under the same key.
      drawerClosed = null;
      void pay();
    }}
  />
{/if}

<script lang="ts">
  import {
    changeDue,
    formatMoney,
    fromMinorUnits,
    generateUpiQr,
    keypadEntry,
    quickCashAmounts,
    saleTenderProblems,
    splitEvenly,
    toMinorUnits,
    toPresentedError,
    type ManualTender,
    type SaleTenderDraft,
    type StoredValueSpendDraft,
  } from '@ocopus/client-core';
  import {
    CARD_APPROVAL_CODE_PATTERN,
    CARD_LAST4_PATTERN,
    INSTANT_SALE_MAX_TENDERS,
    UPI_REFERENCE_PATTERN,
    offlineCashDrawerWarning,
    offlineTenderCapCheck,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Field,
    Icon,
    IconButton,
    Input,
    Kbd,
    Keypad,
    MoneyInput,
    QrCode,
    Spinner,
    TenderTiles,
    cn,
    type KeypadKeyValue,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { untrack } from 'svelte';
  import { browserStaffClient } from '$lib/session/staff';
  import ReturnCreditTender from '$lib/returns/ReturnCreditTender.svelte';
  import OnAccountTender from '$lib/receivables/OnAccountTender.svelte';
  import StoreCreditTender from '$lib/stored-value/StoreCreditTender.svelte';
  import GiftVoucherTender from '$lib/stored-value/GiftVoucherTender.svelte';
  import DrawerOpenSheet from './DrawerOpenSheet.svelte';
  import { money } from './money';
  import { tenderLabel, tenderOptions, type TenderChoice } from './tenders';

  /**
   * ORD-3b: "Pay now" for a counter sale, in the menu's place. Unlike the
   * payment panel there is no order yet: the cashier picks the tenders for
   * the bill's total (cash with change, card, UPI, or a split of up to 8),
   * and the till sends them with the create as one instant sale (online) or
   * one outbox command (offline). The server prices the bill again; when its
   * total differs (409), the till passes its figure in as `mismatch` and the
   * cashier confirms again. Staff see only the bill they are charging.
   */
  interface Props {
    /** The bill to settle, minor units: the quote, the offline estimate, or the server's figure. */
    totalMinor: bigint;
    currency: string;
    /** Online: the business's manual tenders. Offline: the ones this person's grant allows. */
    tenders: readonly ManualTender[];
    initialTender: TenderChoice;
    mode: 'online' | 'offline';
    businessId: string;
    businessName: string;
    upiQr: boolean;
    busy: boolean;
    error: string | null;
    /** The outcome of the last send is unknown: only a retry with the same tenders is offered. */
    unknown: boolean;
    /** The server's total differed from the tenders (409 `INSTANT_SALE_TOTAL_MISMATCH`). */
    mismatch: { expectedMinor: bigint; tenderedMinor: bigint } | null;
    /**
     * QA P0-3: no drawer open; a manager may record it as late cash. CQ-3
     * (RE-5): "Open the drawer" opens it here and sends the same sale again.
     */
    drawerClosed: { canRecordLate: boolean } | null;
    /**
     * CQ-3, offline: the grant's drawer rule and the drawer state the till
     * last read online (null = unknown); cash taken with none open is warned.
     */
    offlineDrawer?: { required: boolean; open: boolean | null } | null;
    /** Offline caps (OFF-06 D13); `null` online. Totals here are never shown to staff. */
    offlineCaps: {
      manager: boolean;
      limits: { cashPerPeriod: number; upiPerTxn: number } | null;
      usedThisPeriod: number;
    } | null;
    /** Other verticals may still open the sale and take payment later (never a restaurant). */
    canPayLater: boolean;
    /**
     * The sale went through on an earlier try (its key already holds it):
     * nothing more may be charged; the cashier starts the next sale.
     */
    wentThrough?: boolean;
    onStartNext?: () => void;
    showKeys: boolean;
    /**
     * ORD-5: offer "Return credit" (online only). The credit is sent with
     * the sale as its own tender; the rest is paid as usual.
     */
    returnCredit?: boolean;
    /** Opened from an exchange: this credit is looked up straight away. */
    initialCreditId?: string | null;
    /** CQ-14: the sale's customer (their exchange credits are listed). */
    customerId?: string | null;
    /**
     * RX-31: offer "On account" (online only, the caller may). `customer` is
     * the bill's customer (null asks for one).
     */
    onAccount?: { customer: { id: string; name: string } | null } | null;
    /**
     * RX-48: offer "Store credit" (the bill's customer's wallet) and "Gift
     * voucher" (online only). Each is sent with the sale as its own tender.
     */
    storedValue?: {
      customer: { id: string; name: string } | null;
      wallet: boolean;
      voucher: boolean;
      timeZone?: string;
    } | null;
    onSubmit: (
      rows: SaleTenderDraft[],
      opts: {
        lateCash: boolean;
        credit: { creditId: string; amountMinor: bigint } | null;
        /** RX-31: what is still due goes on the customer's account. */
        onAccountMinor?: bigint;
        /** RX-48: what the wallet and a gift voucher pay. */
        storedValue?: StoredValueSpendDraft;
      },
    ) => void;
    onBack: () => void;
    onPayLater: () => void;
  }

  let {
    totalMinor: billMinor,
    currency,
    tenders,
    initialTender,
    mode,
    businessId,
    businessName,
    upiQr,
    busy,
    error,
    unknown,
    mismatch,
    drawerClosed,
    offlineDrawer = null,
    offlineCaps,
    canPayLater,
    wentThrough = false,
    onStartNext,
    showKeys,
    onSubmit,
    onBack,
    onPayLater,
    returnCredit = false,
    initialCreditId = null,
    customerId = null,
    onAccount = null,
    storedValue = null,
  }: Props = $props();

  // ── Return credit (ORD-5) ──────────────────────────────────────────────
  let credit = $state.raw<{ creditId: string; balanceMinor: bigint } | null>(null);
  /** What the credit pays: its balance, at most the bill (re-clamped when the bill changes). */
  const creditMinor = $derived(
    credit ? (credit.balanceMinor < billMinor ? credit.balanceMinor : billMinor) : 0n,
  );
  // ── Store credit and gift vouchers (RX-48) ─────────────────────────────
  let walletBalance = $state<bigint | null>(null);
  let voucher = $state.raw<{ code: string; number: string; amountMinor: bigint } | null>(null);
  /** The wallet pays its balance, at most what the credit leaves. */
  const walletMinor = $derived.by(() => {
    if (walletBalance === null) return 0n;
    const left = billMinor - creditMinor;
    return walletBalance < left ? walletBalance : left > 0n ? left : 0n;
  });
  /** The voucher pays what the cashier took, at most what is left. */
  const voucherMinor = $derived.by(() => {
    if (!voucher) return 0n;
    const left = billMinor - creditMinor - walletMinor;
    return voucher.amountMinor < left ? voucher.amountMinor : left > 0n ? left : 0n;
  });
  /** Credit, wallet and voucher already settle part (or all) of the bill. */
  const prepaidMinor = $derived(creditMinor + walletMinor + voucherMinor);
  /** Each is a tender of its own: fewer parts left for a split. */
  const maxParts = $derived(
    INSTANT_SALE_MAX_TENDERS -
      (creditMinor > 0n ? 1 : 0) -
      (walletMinor > 0n ? 1 : 0) -
      (voucherMinor > 0n ? 1 : 0),
  );
  /** What is left to pay with the other tenders. */
  const totalMinor = $derived(billMinor - prepaidMinor);
  /** Credit / stored value covers the whole bill: nothing else is tendered. */
  const prepaidCovers = $derived(prepaidMinor > 0n && totalMinor === 0n);
  const storedValueDraft = $derived<StoredValueSpendDraft>({
    walletMinor,
    voucher:
      voucher && voucherMinor > 0n ? { code: voucher.code, amountMinor: voucherMinor } : null,
  });

  const client = browserStaffClient();
  const fmt = (minor: bigint) => money(minor, currency);
  const MAX = 99_999_999n;
  const options = $derived(tenders.length > 0 ? tenderOptions(tenders) : []);

  // svelte-ignore state_referenced_locally
  let method = $state<TenderChoice>(
    tenders.includes(initialTender as ManualTender) ||
      (initialTender === 'split' && tenders.length > 0)
      ? initialTender
      : (tenders[0] ?? 'cash'),
  );
  let tenderedMinor = $state<bigint | null>(null);
  let reference = $state('');
  let cardLast4 = $state('');
  let approvalCode = $state('');
  let upiReference = $state('');
  let localError = $state<string | null>(null);

  // ── Split ──────────────────────────────────────────────────────────────
  interface Row {
    id: number;
    method: ManualTender;
    amount: string;
    reference: string;
    cardLast4: string;
    approvalCode: string;
    upiReference: string;
  }
  let seq = 0;
  const splitOrder = $derived([
    ...tenders.filter((t) => t === 'cash'),
    ...tenders.filter((t) => t !== 'cash'),
  ]);
  const blankRow = (methodFor: ManualTender, amountMinor: bigint): Row => ({
    id: ++seq,
    method: methodFor,
    amount: fromMinorUnits(amountMinor, currency),
    reference: '',
    cardLast4: '',
    approvalCode: '',
    upiReference: '',
  });
  function evenRows(n: number, prev: readonly Row[]): Row[] {
    return splitEvenly(totalMinor, n).map((a, i) => ({
      ...(prev[i] ?? blankRow(splitOrder[Math.min(i, splitOrder.length - 1)] ?? 'cash', a)),
      amount: fromMinorUnits(a, currency),
    }));
  }
  let rows = $state<Row[]>([]);

  // The bill changed (a 409 with the server's figure): take the payment
  // again from the new total, keeping the chosen methods. Cash handed and
  // card/UPI references were for the old figure, so they are entered again.
  // svelte-ignore state_referenced_locally
  let shownTotal = totalMinor;
  $effect.pre(() => {
    const t = totalMinor;
    if (t === shownTotal && untrack(() => rows.length) > 0) return;
    const changed = t !== shownTotal;
    shownTotal = t;
    untrack(() => {
      if (changed) {
        tenderedMinor = null;
        reference = '';
        cardLast4 = '';
        approvalCode = '';
        upiReference = '';
        rows = evenRows(Math.max(2, rows.length), []).map((r, i) => ({
          ...r,
          method: rows[i]?.method ?? r.method,
        }));
      } else {
        rows = evenRows(Math.max(2, rows.length), rows);
      }
    });
  });

  const toMinor = (v: string): bigint | null => {
    if (!v.trim()) return null;
    try {
      return toMinorUnits(v, currency);
    } catch {
      return null;
    }
  };

  /** What would be sent, as the tender drafts client-core checks. */
  const drafts = $derived.by((): SaleTenderDraft[] => {
    // The credit covers the whole bill: nothing else is tendered.
    if (prepaidCovers) return [];
    if (method === 'split') {
      return rows.map((r) => ({
        method: r.method,
        amountMinor: toMinor(r.amount),
        cashReceivedMinor: null,
        reference: r.reference,
        cardLast4: r.cardLast4,
        approvalCode: r.approvalCode.toUpperCase(),
        upiReference: r.upiReference,
      }));
    }
    const t = method as ManualTender;
    return [
      {
        method: t,
        amountMinor: totalMinor,
        cashReceivedMinor: t === 'cash' ? (tenderedMinor ?? totalMinor) : null,
        reference: mode === 'online' ? reference : '',
        cardLast4,
        approvalCode: approvalCode.toUpperCase(),
        upiReference,
      },
    ];
  });
  const problems = $derived(saleTenderProblems(drafts, totalMinor, mode));
  const assigned = $derived(drafts.reduce((s, d) => s + (d.amountMinor ?? 0n), 0n));
  /** QA-F2 (POS-4): the split's parts don't add up to the bill: nothing to record yet. */
  const splitUnbalanced = $derived(method === 'split' && !prepaidCovers && assigned !== totalMinor);
  const change = $derived(
    method === 'cash' && tenderedMinor !== null ? changeDue(tenderedMinor, totalMinor) : null,
  );
  const quick = $derived(quickCashAmounts(totalMinor, currency));

  // ── Offline caps (OFF-06 D13): never shows a total to staff ────────────
  const caps = $derived.by(() => {
    const c = offlineCaps;
    if (!c?.limits) return { overPeriod: false, overUpiTxn: false };
    let used = c.usedThisPeriod;
    let overPeriod = false;
    let overUpiTxn = false;
    for (const d of drafts) {
      const amount = Number(fromMinorUnits(d.amountMinor ?? 0n, currency));
      const r = offlineTenderCapCheck({
        method: d.method,
        amount,
        usedThisPeriod: used,
        limits: c.limits,
      });
      overPeriod ||= r.overPeriod;
      overUpiTxn ||= r.overUpiTxn;
      used += amount;
    }
    return { overPeriod, overUpiTxn };
  });
  const blockedByCap = $derived(
    !!offlineCaps && !offlineCaps.manager && (caps.overPeriod || caps.overUpiTxn),
  );

  // ── Cash drawer (CQ-3) ─────────────────────────────────────────────────
  /** The inline "Open the drawer" sheet (online refusal). */
  let drawerSheet = $state(false);
  /** Offline: cash in this sale while the business needs a drawer and none was open. */
  const offlineNoDrawer = $derived(
    mode === 'offline' &&
      !!offlineDrawer &&
      offlineCashDrawerWarning({
        method: drafts.some((d) => d.method === 'cash') ? 'cash' : String(method),
        cashDrawerRequired: offlineDrawer.required,
        drawerOpen: offlineDrawer.open,
      }) !== null,
  );

  // ── UPI QR (online) ────────────────────────────────────────────────────
  let qr = $state<{ amount: bigint; value: string } | null>(null);
  let qrError = $state<string | null>(null);
  let qrLoading = $state(false);
  async function loadQr() {
    if (mode !== 'online' || !upiQr || totalMinor <= 0n || qr?.amount === totalMinor) return;
    qrLoading = true;
    qrError = null;
    try {
      const r = await generateUpiQr(client, businessId, totalMinor, currency, 'Counter sale');
      qr = { amount: totalMinor, value: r.upiString };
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

  function choose(v: string) {
    if (unknown || busy) return;
    method = v as TenderChoice;
    localError = null;
    reference = '';
    cardLast4 = '';
    approvalCode = '';
    upiReference = '';
    if (method === 'split' && rows.length < 2) rows = evenRows(2, []);
  }

  function press(k: KeypadKeyValue) {
    if (unknown || busy) return;
    tenderedMinor = keypadEntry(tenderedMinor ?? 0n, k, MAX);
    if (tenderedMinor === 0n) tenderedMinor = null;
  }

  function updateRow(id: number, patch: Partial<Row>) {
    rows = rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
  }

  /**
   * QA-F2 (POS-4): a part's amount changed. The last part takes up the rest
   * of the bill (never below zero), so the parts keep adding up; editing the
   * last part itself leaves the others alone.
   */
  function setRowAmount(id: number, amount: string) {
    const last = rows[rows.length - 1];
    if (!last || last.id === id) return updateRow(id, { amount });
    const next = rows.map((r) => (r.id === id ? { ...r, amount } : r));
    const others = next.slice(0, -1).reduce((s, r) => s + (toMinor(r.amount) ?? 0n), 0n);
    const rest = totalMinor - others;
    rows = next.map((r) =>
      r.id === last.id ? { ...r, amount: fromMinorUnits(rest > 0n ? rest : 0n, currency) } : r,
    );
  }

  function problemText(): string {
    const p = problems[0];
    if (!p) return '';
    switch (p.kind) {
      case 'sum':
      case 'empty':
        return m.pay_split_sum();
      case 'too-many':
        return m.pay_counter_max_parts({ max: INSTANT_SALE_MAX_TENDERS });
      case 'cash-short':
        return m.pay_cash_short({ amount: fmt(totalMinor) });
      case 'card-reference':
        return m.pay_split_card_ref();
      case 'card-details':
        return m.pay_counter_card_details();
      case 'upi-reference':
        return m.offline_pay_utr_error();
      default:
        return m.pay_split_fix_part();
    }
  }

  function pay(opts: { lateCash?: boolean } = {}) {
    const creditCovers = prepaidCovers;
    if (busy || wentThrough || (tenders.length === 0 && !creditCovers)) return;
    if (method === 'cash' && tenderedMinor !== null && tenderedMinor < totalMinor) {
      localError = m.pay_cash_short({ amount: fmt(totalMinor) });
      return;
    }
    if (problems.length > 0) {
      localError = problemText();
      return;
    }
    if (blockedByCap) return;
    if (drafts.length > maxParts) {
      localError = m.pay_counter_max_parts({ max: maxParts });
      return;
    }
    localError = null;
    onSubmit(drafts, {
      lateCash: opts.lateCash === true,
      credit:
        credit && creditMinor > 0n ? { creditId: credit.creditId, amountMinor: creditMinor } : null,
      storedValue: storedValueDraft,
    });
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
      if (document.querySelector('[role="dialog"]') || busy) return;
      event.preventDefault();
      onBack();
      return;
    }
    if (isText(event.target)) {
      if (event.key === 'Enter' && (event.target as HTMLElement).tagName === 'INPUT') {
        event.preventDefault();
        pay();
      }
      return;
    }
    if (event.key === 'Enter') {
      const t = event.target as HTMLElement;
      if (t.tagName === 'BUTTON' || t.getAttribute('role') === 'radio') return;
      event.preventDefault();
      pay();
    } else if (method === 'cash' && /^\d$/.test(event.key)) {
      event.preventDefault();
      press(event.key as KeypadKeyValue);
    } else if (method === 'cash' && event.key === 'Backspace') {
      event.preventDefault();
      press('back');
    }
  }

  const shownError = $derived(localError ?? error);
  const primaryLabel = $derived(
    prepaidCovers
      ? m.pay_credit_record({ amount: fmt(billMinor) })
      : mismatch
        ? m.pay_counter_confirm({ amount: fmt(totalMinor) })
        : method === 'split'
          ? m.pay_record_split({ amount: fmt(totalMinor) })
          : method === 'upi'
            ? m.pay_record_upi({ amount: fmt(totalMinor) })
            : method === 'card'
              ? m.pay_record_card({ amount: fmt(totalMinor) })
              : method === 'cash'
                ? m.pay_record_cash({ amount: fmt(totalMinor) })
                : m.pay_record({ amount: fmt(totalMinor) }),
  );
  const pad4 = $derived((4 - (quick.length % 4)) % 4);
  const pad3 = $derived((3 - (quick.length % 3)) % 3);
  const locked = $derived(busy || unknown || wentThrough);
</script>

<svelte:window onkeydown={keys} />

<div
  class="@container flex h-full min-h-0 animate-panel-in flex-col bg-canvas"
  role="region"
  aria-label={m.pay_counter_title()}
  data-counter-pay
>
  <header class="flex shrink-0 items-center gap-3 px-4 py-3 sm:px-6">
    <IconButton
      label={m.pay_counter_back()}
      icon="arrow-left"
      size="touch"
      disabled={locked}
      onclick={onBack}
    />
    <div class="min-w-0">
      <h2 class="text-[1.0625rem] leading-6 font-semibold text-foreground">
        {m.pay_counter_title()}
      </h2>
      <p class="text-sm text-muted-foreground">
        {mode === 'offline' ? m.pay_counter_subtitle_offline() : m.pay_counter_subtitle()}
      </p>
    </div>
  </header>

  <div class="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
    <div class="mx-auto grid max-w-5xl gap-x-6 gap-y-5 @[42rem]:grid-cols-2 @[64rem]:gap-x-8">
      <div class="flex min-w-0 flex-col gap-5">
        <div class="flex flex-col gap-1">
          <span class="text-sm text-muted-foreground">{m.pay_due()}</span>
          <span
            class="text-[2.5rem] leading-[3rem] font-bold tracking-tight text-foreground tabular-nums"
            data-counter-total
          >
            {fmt(totalMinor)}
          </span>
          {#if prepaidMinor > 0n}
            <span class="text-sm text-muted-foreground tabular-nums"
              >{m.pay_credit_bill_less({ bill: fmt(billMinor), credit: fmt(prepaidMinor) })}</span
            >
          {/if}
        </div>

        {#if mismatch}
          <div data-counter-mismatch>
            <Alert tone="warning" title={m.pay_counter_mismatch_title()} role="alert">
              {m.pay_counter_mismatch_body({
                expected: fmt(mismatch.expectedMinor),
                tendered: fmt(mismatch.tenderedMinor),
              })}
            </Alert>
          </div>
        {/if}

        {#if returnCredit}
          <ReturnCreditTender
            {businessId}
            {currency}
            dueMinor={totalMinor}
            offline={mode === 'offline'}
            {initialCreditId}
            {customerId}
            autoApply
            applied={credit ? { creditId: credit.creditId, amountMinor: creditMinor } : null}
            disabled={locked}
            onApply={(c) => {
              credit = { creditId: c.creditId, balanceMinor: c.balanceMinor };
              localError = null;
            }}
            onRemove={() => (credit = null)}
          />
        {/if}

        {#if storedValue?.wallet}
          <StoreCreditTender
            {businessId}
            {currency}
            customer={storedValue.customer}
            dueMinor={billMinor - creditMinor}
            offline={mode === 'offline'}
            applied={walletBalance !== null ? walletMinor : null}
            disabled={locked}
            onApply={(w) => {
              walletBalance = w.balanceMinor;
              localError = null;
            }}
            onRemove={() => (walletBalance = null)}
          />
        {/if}

        {#if storedValue?.voucher}
          <GiftVoucherTender
            {businessId}
            {currency}
            timeZone={storedValue.timeZone}
            dueMinor={billMinor - creditMinor - walletMinor}
            offline={mode === 'offline'}
            applied={voucher ? { ...voucher, amountMinor: voucherMinor } : null}
            disabled={locked}
            onApply={(v) => {
              voucher = v;
              localError = null;
            }}
            onRemove={() => (voucher = null)}
          />
        {/if}

        {#if onAccount && totalMinor > 0n}
          <OnAccountTender
            {businessId}
            {currency}
            customer={onAccount.customer}
            dueMinor={totalMinor}
            offline={mode === 'offline'}
            {busy}
            disabled={locked}
            onPut={(due) =>
              onSubmit([], {
                lateCash: false,
                credit:
                  credit && creditMinor > 0n
                    ? { creditId: credit.creditId, amountMinor: creditMinor }
                    : null,
                onAccountMinor: due,
                storedValue: storedValueDraft,
              })}
          />
        {/if}

        {#if prepaidCovers}
          <p class="text-sm text-muted-foreground" data-credit-covers>{m.pay_credit_covers()}</p>
        {:else if tenders.length === 0}
          <Alert tone="warning" role="status"
            >{mode === 'offline' ? m.offline_pay_none_body() : m.pay_no_methods()}</Alert
          >
        {:else}
          <TenderTiles
            value={method}
            {options}
            disabled={locked}
            onValueChange={choose}
            aria-label={m.pos_ticket_pay_by()}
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
                  {tenderedMinor === null ? fmt(totalMinor) : fmt(tenderedMinor)}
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
                    disabled={locked}
                    onclick={() => (tenderedMinor = q)}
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
              {#if mode === 'online' && upiQr}
                {#if qrError}
                  <Alert tone="info" role="status" class="w-full max-w-sm">
                    {m.pay_upi_qr_failed({ error: qrError })}
                  </Alert>
                {:else}
                  <div
                    class="flex size-[17rem] items-center justify-center rounded-2xl border bg-scan-paper p-4"
                  >
                    {#if qrLoading}
                      <Spinner class="size-6 text-muted-foreground" label={m.pay_making_qr()} />
                    {:else if qr && qr.amount === totalMinor}
                      <QrCode
                        value={qr.value}
                        label={m.pay_upi_qr_label({
                          amount: fmt(qr.amount),
                          business: businessName,
                        })}
                        size={240}
                      />
                    {:else}
                      <Button variant="outline" size="touch" onclick={loadQr}
                        >{m.pay_show_qr()}</Button
                      >
                    {/if}
                  </div>
                {/if}
              {/if}
              <p class="text-center text-sm text-muted-foreground">{m.pay_upi_record_hint()}</p>
              {#if mode === 'online'}
                <Field.Root class="w-full max-w-xs">
                  <Field.Label>{m.pay_utr_optional()}</Field.Label>
                  <Input
                    bind:value={reference}
                    maxlength={255}
                    autocomplete="off"
                    inputmode="numeric"
                    disabled={locked}
                    class="h-12"
                  />
                  <!-- CQ-22 (A-18): what a UTR is. -->
                  <Field.Description>{m.pay_utr_hint()}</Field.Description>
                </Field.Root>
              {:else}
                <Field.Root class="w-full max-w-xs">
                  <Field.Label>{m.offline_pay_utr()}</Field.Label>
                  <Input
                    bind:value={upiReference}
                    inputmode="numeric"
                    maxlength={12}
                    autocomplete="off"
                    disabled={locked}
                    class="h-12 tabular-nums"
                  />
                  {#if upiReference !== '' && !UPI_REFERENCE_PATTERN.test(upiReference)}
                    <Field.Error>{m.offline_pay_utr_error()}</Field.Error>
                  {/if}
                  <Field.Description>{m.offline_pay_utr_note()}</Field.Description>
                </Field.Root>
              {/if}
            </div>
          {:else if method === 'card'}
            {#if mode === 'online'}
              <Field.Root required>
                <Field.Label>{m.pay_card_slip()}</Field.Label>
                <Input
                  bind:value={reference}
                  maxlength={255}
                  autocomplete="off"
                  disabled={locked}
                  class="h-12 text-base"
                  placeholder={m.pay_card_slip_placeholder()}
                />
              </Field.Root>
            {:else}
              <div class="grid grid-cols-2 gap-4">
                <Field.Root>
                  <Field.Label>{m.offline_pay_card_last4()}</Field.Label>
                  <Input
                    bind:value={cardLast4}
                    inputmode="numeric"
                    maxlength={4}
                    autocomplete="off"
                    disabled={locked}
                    class="h-12 text-lg tabular-nums"
                  />
                  {#if cardLast4 !== '' && !CARD_LAST4_PATTERN.test(cardLast4)}
                    <Field.Error>{m.offline_pay_card_last4_error()}</Field.Error>
                  {/if}
                </Field.Root>
                <Field.Root>
                  <Field.Label>{m.offline_pay_approval_code()}</Field.Label>
                  <Input
                    bind:value={approvalCode}
                    maxlength={12}
                    autocomplete="off"
                    disabled={locked}
                    class="h-12 text-lg uppercase"
                  />
                  {#if approvalCode !== '' && !CARD_APPROVAL_CODE_PATTERN.test(approvalCode)}
                    <Field.Error>{m.offline_pay_approval_code_error()}</Field.Error>
                  {/if}
                </Field.Root>
              </div>
              <p class="text-sm text-muted-foreground">{m.offline_pay_slip_note()}</p>
            {/if}
          {:else if method === 'wallet'}
            <Field.Root>
              <Field.Label>{m.pay_reference_optional()}</Field.Label>
              <Input
                bind:value={reference}
                maxlength={255}
                autocomplete="off"
                disabled={locked}
                class="h-12"
              />
            </Field.Root>
          {:else}
            <div class="flex flex-col gap-3">
              <ul class="flex flex-col divide-y border-y" aria-label={m.pay_payment_parts()}>
                {#each rows as row, i (row.id)}
                  <li class="flex flex-col gap-2 py-3" data-counter-part>
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-sm font-medium text-foreground"
                        >{m.pay_part({ n: i + 1, method: tenderLabel(row.method) })}</span
                      >
                      {#if rows.length > 2}
                        <IconButton
                          label={m.pay_counter_remove_part({ n: i + 1 })}
                          icon="close"
                          size="touch"
                          disabled={locked}
                          onclick={() => (rows = rows.filter((r) => r.id !== row.id))}
                        />
                      {/if}
                    </div>
                    <TenderTiles
                      aria-label={m.pay_part_method({ n: i + 1 })}
                      value={row.method}
                      options={options.filter((o) => o.value !== 'split')}
                      disabled={locked}
                      onValueChange={(v) => updateRow(row.id, { method: v as ManualTender })}
                    />
                    <MoneyInput
                      aria-label={m.pay_part_amount({ n: i + 1 })}
                      value={row.amount}
                      {currency}
                      disabled={locked}
                      oninput={(e) => setRowAmount(row.id, e.currentTarget.value)}
                      class="[&_input]:h-12"
                    />
                    {#if row.method === 'card' && mode === 'online'}
                      <Input
                        aria-label={m.pay_part_card_slip({ n: i + 1 })}
                        value={row.reference}
                        maxlength={255}
                        autocomplete="off"
                        placeholder={m.pay_card_slip()}
                        disabled={locked}
                        class="h-12"
                        oninput={(e) => updateRow(row.id, { reference: e.currentTarget.value })}
                      />
                    {:else if row.method === 'card'}
                      <div class="grid grid-cols-2 gap-2">
                        <Input
                          aria-label={m.pay_counter_part_last4({ n: i + 1 })}
                          value={row.cardLast4}
                          inputmode="numeric"
                          maxlength={4}
                          autocomplete="off"
                          placeholder={m.offline_pay_card_last4()}
                          disabled={locked}
                          class="h-12 tabular-nums"
                          oninput={(e) => updateRow(row.id, { cardLast4: e.currentTarget.value })}
                        />
                        <Input
                          aria-label={m.pay_counter_part_approval({ n: i + 1 })}
                          value={row.approvalCode}
                          maxlength={12}
                          autocomplete="off"
                          placeholder={m.offline_pay_approval_code()}
                          disabled={locked}
                          class="h-12 uppercase"
                          oninput={(e) =>
                            updateRow(row.id, { approvalCode: e.currentTarget.value })}
                        />
                      </div>
                    {:else if row.method === 'upi' && mode === 'offline'}
                      <Input
                        aria-label={m.pay_counter_part_utr({ n: i + 1 })}
                        value={row.upiReference}
                        inputmode="numeric"
                        maxlength={12}
                        autocomplete="off"
                        placeholder={m.offline_pay_utr()}
                        disabled={locked}
                        class="h-12 tabular-nums"
                        oninput={(e) => updateRow(row.id, { upiReference: e.currentTarget.value })}
                      />
                    {/if}
                  </li>
                {/each}
              </ul>
              <div class="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  class="h-12"
                  disabled={locked || rows.length >= maxParts}
                  onclick={() =>
                    (rows = [
                      ...rows,
                      blankRow(
                        splitOrder[0] ?? 'cash',
                        totalMinor - assigned > 0n ? totalMinor - assigned : 0n,
                      ),
                    ])}
                >
                  <Icon name="plus" />{m.pay_add_part()}
                </Button>
                <Button
                  variant="ghost"
                  class="h-12"
                  disabled={locked}
                  onclick={() => (rows = evenRows(rows.length, rows))}
                  >{m.pay_counter_split_even()}</Button
                >
              </div>
              <p
                class={cn(
                  'text-sm font-medium tabular-nums',
                  assigned === totalMinor ? 'text-success' : 'text-warning-soft-foreground',
                )}
                aria-live="polite"
              >
                {assigned === totalMinor
                  ? m.pay_left({ amount: fmt(0n) })
                  : assigned < totalMinor
                    ? m.pay_left_to_assign({ amount: fmt(totalMinor - assigned) })
                    : m.pay_too_much({ amount: fmt(assigned - totalMinor) })}
              </p>
            </div>
          {/if}

          {#if blockedByCap}
            <Alert tone="warning" title={m.offline_pay_over_till_limit()}>
              {caps.overUpiTxn ? m.offline_pay_over_upi() : m.offline_pay_over_period()}
              {m.offline_pay_manager_must()}
            </Alert>
          {:else if offlineCaps?.manager && offlineCaps.limits && (caps.overPeriod || caps.overUpiTxn)}
            <Alert tone="info" role="none" title={m.offline_flag_cash_cap_title()}>
              {caps.overUpiTxn
                ? m.offline_pay_manager_upi({
                    amount: formatMoney(offlineCaps.limits.upiPerTxn.toFixed(2), currency),
                  })
                : m.offline_pay_manager_period({
                    amount: formatMoney(offlineCaps.limits.cashPerPeriod.toFixed(2), currency),
                  })}
              {m.offline_pay_manager_can()}
            </Alert>
          {/if}
          {#if offlineNoDrawer}
            <div data-offline-no-drawer>
              <Alert tone="warning" role="none" title={m.pos_drawer_banner_title()}>
                {m.offline_pay_no_drawer()}
              </Alert>
            </div>
          {/if}
        {/if}
      </div>

      {#if tenders.length > 0 && method === 'cash' && totalMinor > 0n}
        <div
          class="flex flex-col gap-3 @[42rem]:self-start @[42rem]:rounded-3xl @[42rem]:bg-muted/50 @[42rem]:p-4"
        >
          <span class="text-sm text-muted-foreground">{m.pay_type_handed()}</span>
          <Keypad label={m.pay_cash_received()} onKey={press} />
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
            size="touch"
            disabled={busy}
            onclick={() => (drawerSheet = true)}
            data-open-drawer-inline>{m.pay_drawer_open()}</Button
          >
          {#if drawerClosed?.canRecordLate}
            <Button
              variant="secondary"
              size="touch"
              disabled={busy}
              onclick={() => pay({ lateCash: true })}>{m.pay_drawer_record_late()}</Button
            >
          {/if}
        {/snippet}
      </Alert>
    {/if}
    {#if shownError}
      <Alert tone={unknown ? 'warning' : 'destructive'} role="alert">{shownError}</Alert>
    {/if}
    {#if wentThrough}
      <Button
        class="h-14 w-full rounded-2xl text-base font-semibold"
        onclick={() => onStartNext?.()}
        data-counter-start-next>{m.pay_counter_start_next()}</Button
      >
    {:else}
      <div class="flex flex-col-reverse gap-2 @[30rem]:flex-row">
        {#if canPayLater}
          <Button
            variant="ghost"
            class="h-14 @[30rem]:w-36"
            onclick={onPayLater}
            disabled={locked}
            data-counter-pay-later>{m.pay_later()}</Button
          >
        {/if}
        <Button
          class="h-14 w-full min-w-0 justify-between rounded-2xl px-5 text-base font-semibold shadow-sm @[30rem]:w-auto @[30rem]:flex-1"
          disabled={busy ||
            (tenders.length === 0 && !prepaidCovers) ||
            blockedByCap ||
            splitUnbalanced}
          onclick={() => pay()}
          aria-keyshortcuts="Enter"
          data-counter-pay-submit
        >
          <span class="flex min-w-0 items-center gap-2 truncate">
            {#if busy}<Spinner class="size-4" label="" /> {m.pay_recording()}
            {:else if unknown}{m.common_retry()}
            {:else}{primaryLabel}{/if}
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
  <DrawerOpenSheet bind:open={drawerSheet} {businessId} {currency} onReady={() => pay()} />
{/if}

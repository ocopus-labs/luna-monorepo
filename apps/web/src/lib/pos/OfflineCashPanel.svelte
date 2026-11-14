<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { formatMoney, localOrderLabel } from '@ocopus/client-core';
  import {
    CARD_APPROVAL_CODE_PATTERN,
    CARD_LAST4_PATTERN,
    UPI_REFERENCE_PATTERN,
    offlineCashDrawerWarning,
    offlineTenderCapCheck,
    type LocalOrder,
  } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Field,
    Icon,
    IconButton,
    Input,
    MoneyInput,
    SegmentedControl,
  } from '@ocopus/ui';

  /**
   * Take a payment offline (OFF-06, offline-write-brief §8.1): cash, a card
   * on a standalone terminal (the last 4 digits and the slip's approval code,
   * nothing more), or UPI on the static QR or soundbox (checked by a manager
   * after sync). Each part is its own command, so a bill can be split across
   * the three; the panel stays open until the till's estimate is paid.
   * Integrated terminals, gateways, dynamic UPI, points, coupons and gift
   * cards stay online only. The server confirms the bill and numbers the tax
   * invoice at sync (W7), never this device. 48 px targets throughout.
   *
   * Caps (D13): money taken on this till in this offline period and each
   * UPI payment have limits in the grant. Over one, a MANAGER on the device
   * takes it; anyone else is stopped without being shown any total (staff
   * money rule). `onRequestApproval` is the hook for a manager's offline
   * approval (OFF-07); without it the panel says to call a manager.
   */
  export type OfflineTender = 'cash' | 'card' | 'upi';
  export interface OfflinePaymentInput {
    method: OfflineTender;
    amount: number;
    received?: number;
    cardLast4?: string;
    approvalCode?: string;
    upiReference?: string;
  }
  interface Props {
    order: LocalOrder;
    currency: string;
    /** Tenders this person's grant allows offline. */
    tenders: readonly OfflineTender[];
    /** The person is a MANAGER+ in the grant (may take a payment over a cap). */
    manager: boolean;
    limits: { cashPerPeriod: number; upiPerTxn: number } | null;
    /** Money taken offline on this till in this period (never shown to staff). */
    usedThisPeriod: number;
    busy?: boolean;
    onRecord: (payment: OfflinePaymentInput) => void;
    onPrintBill: () => void;
    onPayLater: () => void;
    /** OFF-07: a manager approved the next payment over a cap on this device. */
    approved?: boolean;
    /** OFF-07: ask a manager to approve on this device (their device PIN). */
    onRequestApproval?: () => void;
    /**
     * CQ-3: the grant's drawer rule and the drawer state the till last read
     * online (null = unknown); cash taken with none open is warned, never refused.
     */
    offlineDrawer?: { required: boolean; open: boolean | null } | null;
  }
  let {
    order,
    currency,
    tenders,
    manager,
    limits,
    usedThisPeriod,
    busy = false,
    onRecord,
    onPrintBill,
    onPayLater,
    onRequestApproval,
    approved = false,
    offlineDrawer = null,
  }: Props = $props();

  const LABEL: Record<OfflineTender, () => string> = {
    cash: m.offline_pay_cash,
    card: m.offline_pay_card,
    upi: () => 'UPI',
  };
  const due = $derived(Math.max(0, Math.round(order.balanceDue * 100) / 100));
  // svelte-ignore state_referenced_locally
  let method = $state<OfflineTender>(tenders[0] ?? 'cash');
  // svelte-ignore state_referenced_locally
  let received = $state(due.toFixed(2));
  // svelte-ignore state_referenced_locally
  let amountText = $state(due.toFixed(2));
  let cardLast4 = $state('');
  let approvalCode = $state('');
  let upiReference = $state('');
  // A split leaves the panel open with a smaller balance: start the next part fresh.
  // svelte-ignore state_referenced_locally
  let shownDue = due;
  $effect.pre(() => {
    if (due === shownDue) return;
    shownDue = due;
    received = due.toFixed(2);
    amountText = due.toFixed(2);
    cardLast4 = '';
    approvalCode = '';
    upiReference = '';
  });

  const receivedNum = $derived(Number(received) || 0);
  const amountNum = $derived(Math.round((Number(amountText) || 0) * 100) / 100);
  /** What this part records: cash up to the bill (the rest is change), card/UPI as typed. */
  const amount = $derived(
    method === 'cash' ? Math.min(receivedNum, due) : Math.min(amountNum, due),
  );
  const change = $derived(Math.max(0, Math.round((receivedNum - due) * 100) / 100));
  const fmt = (n: number) => formatMoney(n.toFixed(2), currency);
  const quick = $derived(
    [
      ...new Set([
        due,
        Math.ceil(due / 100) * 100,
        Math.ceil(due / 500) * 500,
        Math.ceil(due / 2000) * 2000,
      ]),
    ]
      .filter((v) => v >= due && v > 0)
      .slice(0, 4),
  );

  const caps = $derived(
    limits
      ? offlineTenderCapCheck({ method, amount, usedThisPeriod, limits })
      : { overPeriod: false, overUpiTxn: false },
  );
  const overCap = $derived(caps.overPeriod || caps.overUpiTxn);
  /** CQ-3: cash with no drawer open goes into no drawer's count until a manager reviews it. */
  const noDrawer = $derived(
    !!offlineDrawer &&
      offlineCashDrawerWarning({
        method,
        cashDrawerRequired: offlineDrawer.required,
        drawerOpen: offlineDrawer.open,
      }) !== null,
  );
  const blockedByCap = $derived(overCap && !manager && !approved);

  const detailsOk = $derived(
    method === 'card'
      ? CARD_LAST4_PATTERN.test(cardLast4) && CARD_APPROVAL_CODE_PATTERN.test(approvalCode)
      : method === 'upi'
        ? upiReference === '' || UPI_REFERENCE_PATTERN.test(upiReference)
        : true,
  );
  const canRecord = $derived(
    tenders.includes(method) && amount > 0 && due > 0 && detailsOk && !blockedByCap && !busy,
  );

  function record() {
    if (!canRecord) return;
    onRecord({
      method,
      amount,
      ...(method === 'cash' && { received: receivedNum }),
      ...(method === 'card' && { cardLast4, approvalCode: approvalCode.toUpperCase() }),
      ...(method === 'upi' && upiReference && { upiReference }),
    });
  }
</script>

<section class="flex h-full flex-col bg-card" aria-label={m.offline_pay_title()} data-offline-cash>
  <header class="flex items-center gap-3 border-b px-5 py-4">
    <IconButton label={m.common_back()} icon="arrow-left" size="touch" onclick={onPayLater} />
    <div class="min-w-0 flex-1">
      <h2 class="text-lg font-semibold text-foreground">
        {m.offline_pay_title_order({ label: localOrderLabel(order) })}
      </h2>
      <p class="text-sm text-muted-foreground">
        {m.offline_pay_subtitle()}
      </p>
    </div>
  </header>
  <div class="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-5">
    <div>
      <p class="text-sm text-muted-foreground">{m.offline_pay_due_label()}</p>
      <p class="text-4xl font-bold text-foreground tabular-nums" data-offline-due>{fmt(due)}</p>
      <p class="mt-1 text-sm text-muted-foreground">
        {m.offline_pay_due_note()}
      </p>
    </div>
    {#if tenders.length === 0}
      <Alert tone="warning" role="none" title={m.offline_pay_none_title()}>
        {m.offline_pay_none_body()}
      </Alert>
    {:else}
      {#if tenders.length > 1}
        <div data-offline-tender>
          <SegmentedControl
            aria-label={m.offline_pay_method()}
            size="touch"
            value={method}
            onValueChange={(v) => (method = v as OfflineTender)}
            options={tenders.map((t) => ({ value: t, label: LABEL[t]() }))}
          />
        </div>
      {/if}
      {#if method === 'cash'}
        <Field.Root>
          <Field.Label>{m.offline_pay_cash_received()}</Field.Label>
          <MoneyInput bind:value={received} {currency} class="h-14 text-2xl" />
          {#if receivedNum > 0 && receivedNum < due}
            <Field.Description>{m.offline_pay_cash_short()}</Field.Description>
          {/if}
        </Field.Root>
        <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {#each quick as v (v)}
            <Button variant="outline" size="touch" onclick={() => (received = v.toFixed(2))}
              >{fmt(v)}</Button
            >
          {/each}
        </div>
        <div class="flex items-baseline justify-between border-t pt-4">
          <span class="text-base text-muted-foreground">{m.offline_pay_change()}</span>
          <span class="text-2xl font-semibold text-foreground tabular-nums" data-offline-change
            >{fmt(change)}</span
          >
        </div>
      {:else}
        <Field.Root>
          <Field.Label
            >{method === 'card'
              ? m.offline_pay_card_charged()
              : m.offline_pay_upi_paid()}</Field.Label
          >
          <MoneyInput bind:value={amountText} {currency} class="h-14 text-2xl" />
          {#if amountNum > 0 && amountNum < due}
            <Field.Description>{m.offline_pay_part()}</Field.Description>
          {/if}
        </Field.Root>
        {#if method === 'card'}
          <div class="grid grid-cols-2 gap-4">
            <Field.Root>
              <Field.Label>{m.offline_pay_card_last4()}</Field.Label>
              <Input
                bind:value={cardLast4}
                inputmode="numeric"
                maxlength={4}
                autocomplete="off"
                class="h-12 text-lg tabular-nums"
                data-card-last4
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
                class="h-12 text-lg uppercase"
                data-approval-code
              />
              {#if approvalCode !== '' && !CARD_APPROVAL_CODE_PATTERN.test(approvalCode)}
                <Field.Error>{m.offline_pay_approval_code_error()}</Field.Error>
              {/if}
            </Field.Root>
          </div>
          <p class="text-sm text-muted-foreground">
            {m.offline_pay_slip_note()}
          </p>
        {:else}
          <Field.Root>
            <Field.Label>{m.offline_pay_utr()}</Field.Label>
            <Input
              bind:value={upiReference}
              inputmode="numeric"
              maxlength={12}
              autocomplete="off"
              class="h-12 text-lg tabular-nums"
              data-upi-reference
            />
            {#if upiReference !== '' && !UPI_REFERENCE_PATTERN.test(upiReference)}
              <Field.Error>{m.offline_pay_utr_error()}</Field.Error>
            {/if}
            <Field.Description>{m.offline_pay_utr_note()}</Field.Description>
          </Field.Root>
        {/if}
      {/if}
      {#if blockedByCap}
        <div data-offline-cap>
          <Alert tone="warning" role="none" title={m.offline_pay_over_till_limit()}>
            {caps.overUpiTxn ? m.offline_pay_over_upi() : m.offline_pay_over_period()}
            {m.offline_pay_manager_must()}
            {#if onRequestApproval}
              <Button variant="outline" size="touch" class="mt-3" onclick={onRequestApproval}
                >{m.offline_pay_ask_manager()}</Button
              >
            {/if}
          </Alert>
        </div>
      {:else if overCap && approved && !manager}
        <div data-offline-cap-approved>
          <Alert tone="success" role="none" title={m.offline_pay_approved_title()}>
            {m.offline_pay_approved_body()}
          </Alert>
        </div>
      {:else if overCap && manager && limits}
        <div data-offline-cap>
          <Alert tone="info" role="none" title={m.offline_flag_cash_cap_title()}>
            {caps.overUpiTxn
              ? m.offline_pay_manager_upi({ amount: fmt(limits.upiPerTxn) })
              : m.offline_pay_manager_period({ amount: fmt(limits.cashPerPeriod) })}
            {m.offline_pay_manager_can()}
          </Alert>
        </div>
      {/if}
      {#if noDrawer}
        <div data-offline-no-drawer>
          <Alert tone="warning" role="none" title={m.pos_drawer_banner_title()}>
            {m.offline_pay_no_drawer()}
          </Alert>
        </div>
      {/if}
    {/if}
  </div>
  <footer class="grid grid-cols-2 gap-3 border-t px-5 py-4">
    <Button variant="outline" size="touch" onclick={onPrintBill}>
      <Icon name="printer" size={20} />{m.offline_print_bill()}
    </Button>
    <Button variant="outline" size="touch" onclick={onPayLater}>{m.offline_pay_later()}</Button>
    <Button size="touch" class="col-span-2" disabled={!canRecord} loading={busy} onclick={record}>
      <Icon
        name={method === 'cash' ? 'cash' : method === 'card' ? 'card' : 'qr'}
        size={20}
      />{method === 'cash'
        ? m.offline_pay_record_cash({ amount: fmt(amount) })
        : method === 'card'
          ? m.offline_pay_record_card({ amount: fmt(amount) })
          : m.offline_pay_record_upi({ amount: fmt(amount) })}
    </Button>
  </footer>
</section>

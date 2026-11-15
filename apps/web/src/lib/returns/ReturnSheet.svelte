<script lang="ts">
  import {
    ApiError,
    createReturn,
    fetchOrderIdByInvoice,
    fetchReturnable,
    newAttemptKey,
    outcomeUnknown,
    quoteReturn,
    returnsKeys,
    toPresentedError,
    type CreateReturnResult,
    type PolicyClient,
    type ReturnRefundMethod,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    ErrorState,
    Field,
    Icon,
    Input,
    QuantityStepper,
    Skeleton,
    Spinner,
    Switch,
    TenderTiles,
    cn,
    type TenderOption,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { untrack } from 'svelte';
  import { printElement } from '$lib/pos/print';
  import { tenderLabel } from '$lib/pos/tenders';
  import ReasonField from '$lib/orders/ReasonField.svelte';
  import CameraScanSheet from '$lib/scan/CameraScanSheet.svelte';
  import CreditPanel from './CreditPanel.svelte';
  import ReturnSlip from './ReturnSlip.svelte';
  import ReturnBillSearch from './ReturnBillSearch.svelte';
  import { apiMoney, lineName, refundMethodLabel } from './format';

  /**
   * The return sheet (ORD-4/5, MANAGER+). Find the bill by its invoice
   * number (or open it from the order), pick the lines and how many of each
   * come back, say whether they go back on the shelf, why, and how the
   * customer is settled: back to the original payments, cash, another way,
   * or exchange credit for a new sale. The amount shown is always the
   * server's (`POST …/returns/quote`); the return carries no amount and is
   * priced again under the order lock. One idempotency key per attempt,
   * resent unchanged while the outcome is unknown. Afterwards: the GST
   * credit note number(s), the slip to print or share and, for an exchange,
   * the credit with a way straight into the till.
   */
  interface Props {
    open: boolean;
    businessId: string;
    businessName: string;
    client: PolicyClient;
    /** `/{type}/{slug}` */
    tenant: string;
    timezone: string;
    /** Opened from an order: skip the invoice lookup. */
    orderId?: string | null;
    /** The caller can ring up a sale (offers "Start exchange sale"). */
    canSell: boolean;
    /**
     * RX-19: the most this caller may give back on one bill (earlier returns on it included) (a STAFF
     * member's limit); null = no cap. The server refuses above it anyway.
     */
    limit?: number | null;
    /** RX-19: offer the camera to scan the bill's invoice barcode. */
    canScan?: boolean;
    /**
     * QA-F2 (POS-2): opened on the till itself. "Start exchange sale" closes
     * the sheet and hands the credit to the till (no navigation to the page
     * the caller is already on).
     */
    onStartExchange?: ((creditId: string) => void) | null;
    /**
     * QA-F2 (POS-7): an example invoice number in this business's own series
     * for the lookup field (`ANDH2627/000123`); null = the generic example.
     */
    invoiceExample?: string | null;
    /**
     * RX-48: offer "To store credit" (default on: anyone who makes returns
     * may settle one to the wallet): the value goes to the bill's
     * customer's wallet (the server needs a customer on the bill).
     */
    storeCredit?: boolean;
    onDone?: (result: CreateReturnResult) => void;
  }
  let {
    open = $bindable(false),
    businessId,
    businessName,
    client,
    tenant,
    timezone,
    orderId = null,
    canSell,
    limit = null,
    canScan = false,
    onStartExchange = null,
    invoiceExample = null,
    storeCredit = true,
    onDone,
  }: Props = $props();
  const queryClient = useQueryClient();

  type Step = 'find' | 'lines' | 'confirm' | 'done';
  let step = $state<Step>('find');
  let currentOrderId = $state<string | null>(null);
  let invoice = $state('');
  /** CQ-14: find the bill by its invoice number, the customer's phone or an item's barcode. */
  type FindBy = 'invoice' | 'phone' | 'barcode';
  const FIND_BY: readonly FindBy[] = ['invoice', 'phone', 'barcode'];
  let findBy = $state<FindBy>('invoice');
  const findByLabel = (k: FindBy) =>
    k === 'invoice'
      ? m.orders_ret_invoice_number()
      : k === 'phone'
        ? m.orders_ret_by_phone()
        : m.orders_ret_by_barcode();
  function pickBill(id: string) {
    currentOrderId = id;
    picked = {};
    notRestocked = {};
    step = 'lines';
  }
  let finding = $state(false);
  let findError = $state<string | null>(null);
  /** orderLineId → units coming back. */
  let picked = $state<Record<string, number>>({});
  /**
   * RX-19: per line, whether its units go back on the shelf (default yes;
   * off for a damaged piece). Only lines turned off are kept here.
   */
  let notRestocked = $state<Record<string, true>>({});
  let scanOpen = $state(false);
  let reason = $state('');
  let method = $state<ReturnRefundMethod>('original');
  let busy = $state(false);
  let unknown = $state(false);
  let failure = $state<string | null>(null);
  /** The server asked for a reason (a non-cash payment handed back in cash). */
  let reasonAsked = $state(false);
  let result = $state.raw<CreateReturnResult | null>(null);
  let attempt: { key: string; fingerprint: string } | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let backoff = 1000;

  // Reset when the sheet opens (only on the way in: a refetch on the page
  // behind must never throw away the done step).
  let wasOpen = false;
  $effect(() => {
    const isOpen = open;
    if (isOpen && !wasOpen) untrack(reset);
    if (!isOpen && retryTimer && !unknown) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    wasOpen = isOpen;
  });
  function reset() {
    currentOrderId = orderId;
    step = orderId ? 'lines' : 'find';
    invoice = '';
    findBy = 'invoice';
    findError = null;
    picked = {};
    notRestocked = {};
    reason = '';
    method = 'original';
    failure = null;
    unknown = false;
    reasonAsked = false;
    result = null;
    attempt = null;
    busy = false;
  }
  $effect(() => () => {
    if (retryTimer) clearTimeout(retryTimer);
  });

  async function find(event?: SubmitEvent) {
    event?.preventDefault();
    const q = invoice.trim();
    if (!q || finding) return;
    finding = true;
    findError = null;
    try {
      pickBill(await fetchOrderIdByInvoice(client, businessId, q));
    } catch (e) {
      findError =
        e instanceof ApiError && e.status === 404
          ? m.orders_ret_find_none({ number: q })
          : toPresentedError(e).message;
    } finally {
      finding = false;
    }
  }

  const returnable = createQuery(() => ({
    queryKey: returnsKeys.returnable(businessId, currentOrderId ?? ''),
    queryFn: () => fetchReturnable(client, businessId, currentOrderId!),
    enabled: open && !!currentOrderId,
    staleTime: 0,
  }));
  const bill = $derived(returnable.data ?? null);
  const currency = $derived(bill?.currency ?? 'INR');
  const lines = $derived(
    Object.entries(picked)
      .filter(([, q]) => q > 0)
      .map(([orderLineId, qty]) => ({ orderLineId, qty })),
  );
  const unitsPicked = $derived(lines.reduce((s, l) => s + l.qty, 0));
  const restockedLines = $derived(lines.filter((l) => !notRestocked[l.orderLineId]).length);
  function setRestock(lineId: string, on: boolean) {
    const rest = { ...notRestocked };
    delete rest[lineId];
    notRestocked = on ? rest : { ...rest, [lineId]: true };
  }

  // The server's value for the picked lines, a beat after the last change.
  let quoteLines = $state<{ orderLineId: string; qty: number }[]>([]);
  $effect(() => {
    const next = lines;
    const t = setTimeout(() => (quoteLines = next), 250);
    return () => clearTimeout(t);
  });
  const quoteKey = $derived(
    quoteLines
      .map((l) => `${l.orderLineId}:${l.qty}`)
      .sort()
      .join(','),
  );
  const quote = createQuery(() => ({
    queryKey: [...returnsKeys.all(businessId), 'quote', currentOrderId ?? '', quoteKey] as const,
    queryFn: () => quoteReturn(client, businessId, { orderId: currentOrderId!, lines: quoteLines }),
    // QA-F2 (POS-7): never after the return is issued: those lines are back
    // already, so a refetch could only answer 409.
    enabled:
      open && step !== 'done' && !!currentOrderId && quoteLines.length > 0 && !!bill?.returnable,
    staleTime: 0,
    retry: false,
    placeholderData: (prev: Awaited<ReturnType<typeof quoteReturn>> | undefined) => prev,
  }));
  /** The quote matches what is picked right now (not a beat behind). */
  const quoteFresh = $derived(
    !!quote.data &&
      !quote.isPlaceholderData &&
      quoteKey ===
        lines
          .map((l) => `${l.orderLineId}:${l.qty}`)
          .sort()
          .join(','),
  );
  const quoted = $derived(quote.data && lines.length > 0 ? quote.data : null);
  const lineQuote = (id: string) => quoted?.lines.find((l) => l.orderLineId === id) ?? null;

  /** Part of the bill wasn't paid in cash: handing it back in cash needs a reason. */
  const cashForNonCash = $derived(
    method === 'cash' && !!bill && bill.payments.some((p) => p.method !== 'cash'),
  );
  const reasonMissing = $derived((cashForNonCash || reasonAsked) && !reason.trim());
  /** RX-19: a STAFF member's return over their limit (the server refuses it too). */
  const overLimit = $derived(
    limit !== null &&
      !!quoted &&
      Math.round(Number(quoted.totalValue) * 100) > Math.round(limit * 100),
  );

  // RX-19: a capped (STAFF) return gives money back only the way it came or
  // as exchange credit; cash for a card bill or "another way" is a manager's.
  const methodOptions = $derived<TenderOption[]>([
    { value: 'original', label: m.orders_ret_to_original(), icon: 'refund' },
    ...(limit === null
      ? ([
          { value: 'cash', label: m.orders_tender_cash(), icon: 'cash' },
          { value: 'other', label: m.orders_ret_to_other(), icon: 'more' },
        ] as TenderOption[])
      : []),
    { value: 'exchange_credit', label: m.orders_ret_to_credit(), icon: 'transfer' },
    // RX-48: the bill's customer's wallet (hidden when the server says the
    // bill has no customer; it refuses one without anyway).
    ...(storeCredit && (bill as { hasCustomer?: boolean } | null)?.hasCustomer !== false
      ? ([
          { value: 'store_credit', label: m.orders_ret_to_store_credit(), icon: 'payments' },
        ] as TenderOption[])
      : []),
  ]);
  /** No money goes back: credit (a slip) or the customer's store credit. */
  const toCredit = $derived(method === 'exchange_credit' || method === 'store_credit');

  function toggle(lineId: string, max: number, on: boolean) {
    picked = { ...picked, [lineId]: on ? max : 0 };
  }
  function everything() {
    if (!bill) return;
    picked = Object.fromEntries(
      bill.lines.filter((l) => l.returnableQty > 0).map((l) => [l.orderLineId, l.returnableQty]),
    );
  }

  function fingerprint(): string {
    return JSON.stringify([
      currentOrderId,
      quoteKey,
      Object.keys(notRestocked).sort(),
      method,
      reason.trim(),
    ]);
  }
  function keyFor(f: string): string {
    if (attempt && attempt.fingerprint === f) return attempt.key;
    attempt = { key: newAttemptKey(), fingerprint: f };
    return attempt.key;
  }

  async function send() {
    if (!currentOrderId || (busy && !unknown)) return;
    const key = keyFor(fingerprint());
    busy = true;
    failure = null;
    try {
      const r = await createReturn(client, businessId, {
        orderId: currentOrderId,
        lines: lines.map((l) => ({ ...l, restock: !notRestocked[l.orderLineId] })),
        refundMethod: method,
        reason,
        idempotencyKey: key,
      });
      attempt = null;
      unknown = false;
      backoff = 1000;
      result = r;
      step = 'done';
      // Lists and the bill's returnable lines refresh; the quote for the lines
      // just returned is dropped, not refetched (it could only answer 409).
      queryClient.removeQueries({ queryKey: [...returnsKeys.all(businessId), 'quote'] });
      void queryClient.invalidateQueries({ queryKey: returnsKeys.all(businessId) });
      onDone?.(r);
    } catch (e) {
      if (outcomeUnknown(e)) {
        // The return may have been recorded: the same key is resent until we know.
        unknown = true;
        retryTimer = setTimeout(() => void send(), backoff);
        backoff = Math.min(backoff * 2, 15_000);
        return;
      }
      unknown = false;
      if (e instanceof ApiError && e.status === 429) {
        failure = m.orders_refund_too_many({ seconds: e.retryAfterSeconds ?? 2 });
        return;
      }
      // Refused: nothing was recorded under the key.
      attempt = null;
      const p = toPresentedError(e);
      if (
        e instanceof ApiError &&
        (e.code === 'RETURN_LINE_INVALID' || e.code === 'RETURN_EXCEEDS_REFUNDABLE')
      ) {
        void returnable.refetch();
        void quote.refetch();
        step = 'lines';
        failure = p.message;
      } else if (
        e instanceof ApiError &&
        (e.code === 'RETAIL_TILL_STAFF_RETURN_LIMIT' ||
          e.code === 'RETAIL_TILL_STAFF_REFUND_METHOD')
      ) {
        step = 'lines';
        failure = p.message;
      } else if (e instanceof ApiError && e.code === 'REFUND_CASH_REASON_REQUIRED') {
        reasonAsked = true;
        step = 'lines';
        failure = p.message;
      } else {
        failure = p.message;
      }
    } finally {
      if (!unknown) busy = false;
    }
  }

  const total = $derived(quoted ? apiMoney(quoted.totalValue, currency) : '');
  const confirmTitle = $derived(
    method === 'store_credit'
      ? m.orders_ret_title_store_credit({ amount: total })
      : method === 'exchange_credit'
        ? m.orders_ret_title_credit({ amount: total })
        : method === 'cash'
          ? m.orders_ret_title_cash({ amount: total })
          : method === 'other'
            ? m.orders_ret_title_other({ amount: total })
            : m.orders_ret_title_original({ amount: total }),
  );
  const creditNotes = $derived(
    (result?.salesReturn.refunds ?? [])
      .map((x) => x.creditNoteNumber)
      .filter((n): n is string => !!n),
  );
  const credit = $derived(result?.salesReturn.creditAmount ? result.salesReturn : null);

  let slipRef = $state<HTMLElement | null>(null);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  async function share() {
    if (!credit) return;
    try {
      await navigator.share({
        title: businessName,
        text: m.orders_ret_share_text({
          business: businessName,
          amount: apiMoney(credit.creditBalance, credit.currency),
          number: credit.id,
        }),
      });
    } catch {
      // Closed the share sheet: nothing to do.
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content
    class="max-w-2xl"
    showClose={!busy}
    interactOutsideBehavior={busy ? 'ignore' : 'close'}
    escapeKeydownBehavior={busy ? 'ignore' : 'close'}
    data-return-sheet
  >
    {#if step === 'find'}
      <Dialog.Header>
        <Dialog.Title>{m.orders_ret_title()}</Dialog.Title>
        <Dialog.Description>{m.orders_ret_find_body()}</Dialog.Description>
      </Dialog.Header>
      <div class="flex flex-wrap gap-2" role="group" aria-label={m.orders_ret_find_by()}>
        {#each FIND_BY as k (k)}
          <Button
            variant="outline"
            class={cn(
              'h-12 rounded-full px-4 shadow-none',
              findBy === k && 'border-transparent bg-accent text-accent-foreground',
            )}
            aria-pressed={findBy === k}
            onclick={() => (findBy = k)}
            data-return-find-by={k}>{findByLabel(k)}</Button
          >
        {/each}
      </div>
      {#if findBy !== 'invoice'}
        {#key findBy}
          <ReturnBillSearch
            {client}
            {businessId}
            {timezone}
            mode={findBy}
            {canScan}
            onPick={pickBill}
          />
        {/key}
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={() => (open = false)}
            >{m.common_cancel()}</Button
          >
        </Dialog.Footer>
      {:else}
        <form class="flex flex-col gap-4" onsubmit={find}>
          <Field.Root invalid={!!findError}>
            <Field.Label>{m.orders_ret_invoice_number()}</Field.Label>
            <Input
              bind:value={invoice}
              autocomplete="off"
              spellcheck={false}
              placeholder={invoiceExample
                ? m.orders_ret_invoice_placeholder_for({ example: invoiceExample })
                : m.orders_ret_invoice_placeholder()}
              class="h-12 text-base uppercase placeholder:normal-case"
              disabled={finding}
            />
            <Field.Description>{m.orders_ret_invoice_hint()}</Field.Description>
            {#if findError}<Field.Error>{findError}</Field.Error>{/if}
          </Field.Root>
          {#if canScan}
            <Button
              variant="outline"
              size="touch"
              class="self-start"
              disabled={finding}
              onclick={() => (scanOpen = true)}
              data-return-scan
            >
              <Icon name="barcode" />{m.orders_ret_scan_bill()}
            </Button>
          {/if}
          <Dialog.Footer>
            <Button variant="outline" size="touch" onclick={() => (open = false)}
              >{m.common_cancel()}</Button
            >
            <Button
              type="submit"
              size="touch"
              disabled={!invoice.trim() || finding}
              aria-busy={finding}
            >
              {#if finding}<Spinner class="size-4" label="" />{/if}{m.orders_ret_find()}
            </Button>
          </Dialog.Footer>
        </form>
      {/if}
    {:else if step === 'lines'}
      <Dialog.Header>
        <Dialog.Title>{m.orders_ret_title()}</Dialog.Title>
        <Dialog.Description>
          {#if bill}
            {bill.invoiceNumber
              ? m.orders_ret_bill_invoice({ invoice: bill.invoiceNumber, number: bill.orderNumber })
              : m.orders_ret_bill_order({ number: bill.orderNumber })}
          {:else}
            {m.orders_ret_loading_bill()}
          {/if}
        </Dialog.Description>
      </Dialog.Header>

      {#if returnable.isPending}
        <div class="flex flex-col gap-2" aria-busy="true">
          <span class="sr-only">{m.orders_ret_loading_bill()}</span>
          <Skeleton class="h-14 w-full" /><Skeleton class="h-14 w-full" /><Skeleton
            class="h-24 w-full"
          />
        </div>
      {:else if returnable.isError}
        <ErrorState
          level={3}
          title={m.orders_ret_load_failed()}
          message={toPresentedError(returnable.error).message}
          onRetry={() => returnable.refetch()}
          class="items-start text-left"
        />
      {:else if bill && !bill.returnable}
        <Alert tone="info" title={m.orders_ret_not_returnable_title()}>
          {m.orders_ret_not_returnable_body()}
        </Alert>
        <Dialog.Footer>
          {#if !orderId}
            <Button variant="outline" size="touch" onclick={() => (step = 'find')}
              >{m.common_back()}</Button
            >
          {/if}
          <Button size="touch" onclick={() => (open = false)}>{m.common_close()}</Button>
        </Dialog.Footer>
      {:else if bill}
        <form
          class="flex flex-col gap-5"
          onsubmit={(e) => {
            e.preventDefault();
            if (lines.length && quoteFresh && !reasonMissing && !overLimit) {
              failure = null;
              step = 'confirm';
            }
          }}
        >
          <div role="group" aria-labelledby="ret-what-h" class="flex flex-col">
            <div class="mb-1 flex items-center justify-between gap-3">
              <h3 id="ret-what-h" class="text-sm font-medium text-foreground">
                {m.orders_ret_what()}
              </h3>
              <Button variant="ghost" size="sm" onclick={everything}
                >{m.orders_ret_everything()}</Button
              >
            </div>
            <ul class="divide-y border-y" data-return-lines>
              {#each bill.lines as l (l.orderLineId)}
                {@const qty = picked[l.orderLineId] ?? 0}
                {@const lq = lineQuote(l.orderLineId)}
                {#if l.returnableQty === 0}
                  <li
                    class="flex min-h-12 items-center justify-between gap-3 py-2 text-muted-foreground"
                  >
                    <span class="min-w-0 truncate">{lineName(l.name, l.variantLabel)}</span>
                    <span class="text-[0.8125rem]">{m.orders_ret_all_returned()}</span>
                  </li>
                {:else}
                  <li
                    class="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
                    data-return-line
                  >
                    <Field.Root orientation="horizontal" class="min-w-0 flex-1 items-center gap-3">
                      <Checkbox
                        checked={qty > 0}
                        onCheckedChange={(v) => toggle(l.orderLineId, l.returnableQty, v === true)}
                      />
                      <Field.Label class="min-w-0 font-normal">
                        <span class="block truncate text-foreground"
                          >{lineName(l.name, l.variantLabel)}</span
                        >
                        <span class="block text-[0.8125rem] text-muted-foreground tabular-nums">
                          {l.returnedQty > 0
                            ? m.orders_ret_can_come_back_some({
                                count: l.returnableQty,
                                total: l.quantity,
                              })
                            : m.orders_ret_can_come_back({ count: l.returnableQty })}
                        </span>
                      </Field.Label>
                    </Field.Root>
                    <div class="flex items-center gap-3">
                      {#if qty > 0 && l.returnableQty > 1}
                        <QuantityStepper
                          value={qty}
                          min={1}
                          max={l.returnableQty}
                          label={lineName(l.name, l.variantLabel)}
                          onValueChange={(v) => (picked = { ...picked, [l.orderLineId]: v })}
                        />
                      {/if}
                      <span
                        class={cn(
                          'w-24 text-right text-sm tabular-nums',
                          qty > 0 ? 'font-medium text-foreground' : 'text-muted-foreground',
                        )}
                      >
                        {qty > 0 && lq
                          ? apiMoney(lq.totalValue, currency)
                          : apiMoney(l.returnableValue, currency)}
                      </span>
                    </div>
                    {#if qty > 0}
                      <!-- RX-19: per line, so a damaged piece stays off the shelf. -->
                      <Field.Root
                        orientation="horizontal"
                        class="w-full items-center justify-end gap-3 pl-9"
                        data-return-restock
                      >
                        <Field.Label class="text-[0.8125rem] font-normal text-muted-foreground"
                          >{m.orders_ret_restock_line()}<span class="sr-only"
                            >, {lineName(l.name, l.variantLabel)}</span
                          ></Field.Label
                        >
                        <Switch
                          class="after:-inset-3"
                          aria-describedby="ret-restock-hint"
                          checked={!notRestocked[l.orderLineId]}
                          onCheckedChange={(v) => setRestock(l.orderLineId, v === true)}
                        />
                      </Field.Root>
                    {/if}
                  </li>
                {/if}
              {/each}
            </ul>
          </div>

          <p id="ret-restock-hint" class="text-[0.8125rem] text-muted-foreground">
            {m.orders_ret_restock_hint()}
          </p>

          <div class="flex flex-col gap-2">
            <p class="text-sm font-medium text-foreground" aria-hidden="true">
              {m.orders_ret_settle()}
            </p>
            <TenderTiles
              aria-label={m.orders_ret_settle()}
              options={methodOptions}
              value={method}
              onValueChange={(v) => (method = v as ReturnRefundMethod)}
            />
            <p class="text-[0.8125rem] text-muted-foreground" data-settle-hint>
              {#if method === 'original'}
                {m.orders_ret_hint_original({
                  payments: bill.payments
                    .map((p) => `${tenderLabel(p.method)} ${apiMoney(p.refundable, currency)}`)
                    .join(', '),
                })}
              {:else if method === 'cash'}
                {m.orders_ret_hint_cash()}
              {:else if method === 'other'}
                {m.orders_ret_hint_other()}
              {:else if method === 'store_credit'}
                {m.orders_ret_hint_store_credit()}
              {:else}
                {m.orders_ret_hint_credit()}
              {/if}
            </p>
            {#if cashForNonCash}
              <Alert tone="warning" title={m.orders_refund_cash_for_non_cash_title()}>
                {m.orders_ret_cash_for_non_cash_body()}
              </Alert>
            {/if}
          </div>

          <ReasonField
            bind:value={reason}
            label={cashForNonCash || reasonAsked ? m.orders_refund_reason_required() : undefined}
            chips={[
              m.orders_ret_chip_size(),
              m.orders_ret_chip_damaged(),
              m.orders_ret_chip_changed_mind(),
              m.orders_refund_chip_wrong(),
            ]}
            max={500}
          />

          <div
            class="flex items-baseline justify-between gap-3 border-t pt-4"
            aria-live="polite"
            data-return-preview
          >
            <span class="text-sm text-muted-foreground">
              {toCredit ? m.orders_ret_preview_credit() : m.orders_ret_preview_refund()}
            </span>
            {#if lines.length === 0}
              <span class="text-sm text-muted-foreground">{m.orders_ret_pick_lines()}</span>
            {:else if quote.isError && !quoted}
              <span class="text-sm text-destructive">{toPresentedError(quote.error).message}</span>
            {:else if quoted}
              <span
                class={cn(
                  'text-[1.75rem] leading-9 font-bold tracking-tight tabular-nums',
                  quoteFresh ? 'text-foreground' : 'text-muted-foreground',
                )}
                data-return-total>{apiMoney(quoted.totalValue, currency)}</span
              >
            {:else}
              <Skeleton class="h-9 w-32" />
            {/if}
          </div>
          {#if quoted}
            <p class="-mt-3 text-right text-[0.8125rem] text-muted-foreground tabular-nums">
              {m.orders_ret_preview_split({
                taxable: apiMoney(quoted.taxableValue, currency),
                tax: apiMoney(quoted.taxValue, currency),
                count: unitsPicked,
              })}
            </p>
          {/if}
          {#if overLimit && limit !== null}
            <Alert
              tone="warning"
              role="alert"
              title={m.orders_ret_over_staff_limit({ amount: apiMoney(limit, currency) })}
              >{m.orders_ret_over_staff_limit_body()}</Alert
            >
          {/if}
          {#if failure}<Alert tone="destructive" role="alert" title={failure} />{/if}

          <Dialog.Footer>
            {#if !orderId}
              <Button variant="outline" size="touch" onclick={() => (step = 'find')}
                >{m.common_back()}</Button
              >
            {:else}
              <Button variant="outline" size="touch" onclick={() => (open = false)}
                >{m.common_cancel()}</Button
              >
            {/if}
            <Button
              type="submit"
              size="touch"
              disabled={!lines.length || !quoteFresh || reasonMissing || overLimit}
              data-return-review>{m.orders_ret_review()}</Button
            >
          </Dialog.Footer>
        </form>
      {/if}
    {:else if step === 'confirm'}
      <Dialog.Header>
        <Dialog.Title>{unknown ? m.orders_ret_checking() : confirmTitle}</Dialog.Title>
        <Dialog.Description>
          {unknown
            ? m.orders_ret_checking_body()
            : method === 'store_credit'
              ? m.orders_ret_next_store_credit()
              : method === 'exchange_credit'
                ? m.orders_ret_next_credit()
                : method === 'cash'
                  ? m.orders_ret_next_cash({ amount: total })
                  : m.orders_ret_next_refund()}
        </Dialog.Description>
      </Dialog.Header>
      {#if unknown}
        <p class="flex items-center gap-3 text-sm text-muted-foreground">
          <Spinner class="size-5" />{m.orders_refund_still_checking()}
        </p>
      {:else}
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt class="text-muted-foreground">{m.orders_ret_items()}</dt>
          <dd>
            {lines
              .map((l) => {
                const x = bill?.lines.find((y) => y.orderLineId === l.orderLineId);
                return `${l.qty} × ${x ? lineName(x.name, x.variantLabel) : ''}`;
              })
              .join(', ')}
          </dd>
          <dt class="text-muted-foreground">{m.orders_ret_restock()}</dt>
          <dd data-return-restock-summary>
            {restockedLines === lines.length
              ? m.orders_ret_restock_yes()
              : restockedLines === 0
                ? m.orders_ret_restock_no()
                : m.orders_ret_restock_some({ count: restockedLines, total: lines.length })}
          </dd>
          {#if reason.trim()}<dt class="text-muted-foreground">{m.common_reason()}</dt>
            <dd>{reason.trim()}</dd>{/if}
          {#if quoted}
            <dt class="text-muted-foreground">{m.orders_ret_tax_included()}</dt>
            <dd class="tabular-nums">{apiMoney(quoted.taxValue, currency)}</dd>
          {/if}
        </dl>
        {#if failure}<Alert tone="destructive" role="alert" title={failure} />{/if}
      {/if}
      <Dialog.Footer>
        <Button variant="outline" size="touch" disabled={busy} onclick={() => (step = 'lines')}
          >{m.common_back()}</Button
        >
        <Button
          variant={toCredit ? 'primary' : 'destructive'}
          size="touch"
          disabled={busy}
          aria-busy={busy}
          onclick={() => void send()}
          data-return-confirm
        >
          {#if busy}<Spinner class="size-4" label="" />{m.orders_ret_recording()}
          {:else}{toCredit
              ? m.orders_ret_confirm_credit({ amount: total })
              : m.orders_ret_confirm_refund({ amount: total })}{/if}
        </Button>
      </Dialog.Footer>
    {:else if result}
      {@const r = result.salesReturn}
      <Dialog.Header>
        <Dialog.Title>
          {credit ? m.orders_ret_done_credit() : m.orders_ret_done_title()}
        </Dialog.Title>
        <Dialog.Description>
          {m.orders_ret_done_body({ amount: apiMoney(r.totalValue, r.currency) })}
        </Dialog.Description>
      </Dialog.Header>
      <div class="flex flex-col gap-4" data-return-done>
        {#if creditNotes.length}
          <div class="flex flex-col gap-1">
            <p class="text-sm text-muted-foreground">
              {m.orders_ret_credit_notes({ count: creditNotes.length })}
            </p>
            <ul class="flex flex-wrap gap-x-4 gap-y-1">
              {#each creditNotes as n (n)}
                <li class="font-mono text-sm font-semibold text-foreground" data-credit-note>
                  {n}
                </li>
              {/each}
            </ul>
          </div>
        {/if}
        {#if !credit || result.salesReturn.settlement === 'mixed'}
          <ul class="flex flex-col divide-y border-t text-sm">
            {#each r.refunds.filter((x) => x.method !== 'exchange_credit') as x (x.refundId)}
              <li class="flex items-center justify-between gap-3 py-2">
                <span class="text-muted-foreground"
                  >{m.orders_ret_back_by({ method: refundMethodLabel(x.method) })}</span
                >
                <span class="font-medium text-foreground tabular-nums"
                  >{apiMoney(x.amount, r.currency)}</span
                >
              </li>
            {/each}
          </ul>
        {/if}
        {#if result.walletBalanceAfter !== undefined}
          <p class="text-sm text-foreground tabular-nums" data-return-wallet>
            {m.orders_ret_wallet_done({
              amount: apiMoney(result.walletCreditedAmount ?? result.walletAmount ?? 0, r.currency),
              balance: apiMoney(result.walletBalanceAfter, r.currency),
            })}
          </p>
        {/if}
        {#if result.drawerWarning}
          <Alert tone="warning" title={m.orders_ret_drawer_warning()} />
        {/if}
        {#if result.refundWarning}
          <Alert tone="warning" title={m.orders_refund_cash_for_non_cash_title()}>
            {m.orders_ret_cash_for_non_cash_done()}
          </Alert>
        {/if}
        {#if credit}
          <CreditPanel
            creditId={credit.id}
            amount={credit.creditAmount}
            balance={credit.creditBalance}
            currency={credit.currency}
            expiresAt={credit.creditExpiresAt}
            {timezone}
            tillHref={canSell ? `${tenant}/pos?credit=${encodeURIComponent(credit.id)}` : null}
            onStart={canSell && onStartExchange
              ? (id) => {
                  open = false;
                  onStartExchange?.(id);
                }
              : null}
          />
        {/if}
      </div>
      <Dialog.Footer>
        <Button
          variant="outline"
          size="touch"
          onclick={() => printElement(slipRef)}
          data-print-slip
        >
          <Icon name="printer" />{m.orders_ret_print_slip()}
        </Button>
        {#if credit && canShare}
          <Button variant="outline" size="touch" onclick={() => void share()}>
            <Icon name="share" />{m.orders_ret_share()}
          </Button>
        {/if}
        <Button size="touch" onclick={() => (open = false)}>{m.common_done()}</Button>
      </Dialog.Footer>
    {/if}
  </Dialog.Content>
</Dialog.Root>

{#if canScan}
  <CameraScanSheet
    open={scanOpen}
    title={m.orders_ret_scan_bill()}
    description={m.pos_scan_bill_body()}
    onOpenChange={(o) => (scanOpen = o)}
    onCode={(code) => {
      invoice = code;
      void find();
    }}
  />
{/if}

{#if result}
  <!-- Off screen: what Print sends to the printer. -->
  <div
    aria-hidden="true"
    class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
  >
    <ReturnSlip salesReturn={result.salesReturn} {businessName} {timezone} bind:ref={slipRef} />
  </div>
{/if}

<script lang="ts">
  import {
    fetchReturnCredit,
    minorFromApi,
    toPresentedError,
    type ReturnCredit,
  } from '@ocopus/client-core';
  import { Alert, Button, Field, Icon, IconButton, Input, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { untrack } from 'svelte';
  import { money } from '$lib/pos/money';
  import { browserStaffClient } from '$lib/session/staff';
  import { shortCreditId } from './format';
  import CustomerCredits from './CustomerCredits.svelte';

  /**
   * "Return credit" in the till's payment panels (ORD-5). The cashier scans
   * the slip's QR (a scanner types the number) or types it; the server says
   * what is left on it; Apply takes up to what is still due, and anything
   * left stays on the credit for another sale. The server checks the
   * balance again under its lock when the payment is recorded. Credits live
   * on the server, so offline this only says so, calmly. STAFF see the
   * balance and nothing else (the API strips earlier spends for them).
   */
  interface Props {
    businessId: string;
    currency: string;
    /** What is still due on the bill, minor units. */
    dueMinor: bigint;
    offline: boolean;
    /** Opened from an exchange: the credit is looked up straight away. */
    initialCreditId?: string | null;
    /** CQ-14: the bill's customer; their open exchange credits are listed to use. */
    customerId?: string | null;
    /**
     * QA-F2 (POS-2): with `initialCreditId`, apply the credit as soon as the
     * lookup says it is usable (a counter sale, where applying only adds a
     * tender to what Pay sends; never where applying records a payment).
     */
    autoApply?: boolean;
    /** Counter sale: the credit applied so far (sent with the sale). */
    applied?: { creditId: string; amountMinor: bigint } | null;
    /** The parent is recording it (open bill) or the panel is locked. */
    busy?: boolean;
    disabled?: boolean;
    /** The parent's error recording it. */
    error?: string | null;
    onApply: (credit: { creditId: string; amountMinor: bigint; balanceMinor: bigint }) => void;
    onRemove?: () => void;
  }
  let {
    businessId,
    currency,
    dueMinor,
    offline,
    initialCreditId = null,
    customerId = null,
    autoApply = false,
    applied = null,
    busy = false,
    disabled = false,
    error = null,
    onApply,
    onRemove,
  }: Props = $props();

  const client = browserStaffClient();
  // svelte-ignore state_referenced_locally
  let expanded = $state(!!initialCreditId);
  // svelte-ignore state_referenced_locally
  let text = $state(initialCreditId ?? '');
  let checking = $state(false);
  let credit = $state.raw<ReturnCredit | null>(null);
  let lookupError = $state<string | null>(null);
  /** The exchange's credit is applied once, on its first lookup (POS-2). */
  // svelte-ignore state_referenced_locally
  let autoApplyPending = autoApply && !!initialCreditId;

  const fmt = (minor: bigint) => money(minor, currency);
  const balanceMinor = $derived(credit ? minorFromApi(credit.creditBalance, currency) : 0n);
  const useMinor = $derived(balanceMinor < dueMinor ? balanceMinor : dueMinor);
  const sameCurrency = $derived(!credit || credit.currency === currency);
  /**
   * CQ-14: a credit from a customer's bill pays only for that customer's
   * sale (the server refuses otherwise); say so before anyone tries.
   */
  const otherCustomer = $derived(
    !!credit?.customerId && credit.customerId !== (customerId ?? null),
  );

  async function check(event?: SubmitEvent) {
    event?.preventDefault();
    const id = text.trim();
    if (!id || checking || offline) return;
    checking = true;
    lookupError = null;
    credit = null;
    try {
      credit = await fetchReturnCredit(client, businessId, id);
    } catch (e) {
      lookupError = toPresentedError(e).message;
    } finally {
      checking = false;
    }
    if (autoApplyPending) {
      autoApplyPending = false;
      if (credit && credit.usable && sameCurrency && !otherCustomer) apply();
    }
  }

  // An exchange opened the till with this credit: look it up once (and again
  // when another exchange hands this panel a new credit, applied too). A
  // credit the cashier took off is looked up again but not re-applied.
  // svelte-ignore state_referenced_locally
  let armedFor = initialCreditId;
  $effect(() => {
    const id = initialCreditId;
    if (id && !offline && !applied) {
      untrack(() => {
        if (id !== armedFor) {
          armedFor = id;
          autoApplyPending = autoApply;
        }
        expanded = true;
        text = id;
        void check();
      });
    }
  });

  function apply() {
    if (!credit || !credit.usable || otherCustomer || useMinor <= 0n || busy || disabled) return;
    onApply({ creditId: credit.creditId, amountMinor: useMinor, balanceMinor });
  }

  function close() {
    expanded = false;
    credit = null;
    lookupError = null;
    text = '';
  }
</script>

<div class="flex flex-col gap-3" data-credit-tender>
  {#if offline}
    <p
      class="flex items-start gap-2 text-sm text-muted-foreground"
      data-credit-offline
      role="status"
    >
      <Icon name="wifi-off" size={20} class="mt-px shrink-0" />{m.pay_credit_offline()}
    </p>
  {:else if applied}
    <div class="flex min-h-12 items-center justify-between gap-3 border-y py-2" data-credit-applied>
      <span class="flex min-w-0 items-center gap-2 text-sm">
        <Icon name="refund" size={20} class="text-muted-foreground" />
        <span class="truncate text-foreground"
          >{m.pay_credit_applied({ number: shortCreditId(applied.creditId) })}</span
        >
      </span>
      <span class="flex items-center gap-1">
        <span class="font-semibold text-foreground tabular-nums">−{fmt(applied.amountMinor)}</span>
        {#if onRemove}
          <IconButton
            label={m.pay_credit_remove()}
            icon="close"
            size="touch"
            disabled={busy || disabled}
            onclick={onRemove}
          />
        {/if}
      </span>
    </div>
  {:else if !expanded}
    {#if customerId}
      <CustomerCredits
        {businessId}
        {customerId}
        {currency}
        {dueMinor}
        {busy}
        {disabled}
        onApply={(c) => onApply(c)}
      />
    {/if}
    <Button
      variant="outline"
      size="touch"
      class="self-start"
      disabled={disabled || dueMinor <= 0n}
      onclick={() => (expanded = true)}
      data-credit-open
    >
      <Icon name="refund" size={20} />{m.pay_credit_button()}
    </Button>
  {:else}
    <form class="flex flex-col gap-3" onsubmit={check}>
      <Field.Root invalid={!!lookupError}>
        <Field.Label>{m.pay_credit_number()}</Field.Label>
        <div class="flex gap-2">
          <Input
            bind:value={text}
            autocomplete="off"
            spellcheck={false}
            class="h-12 flex-1 font-mono"
            disabled={checking || busy || disabled}
            data-credit-input
          />
          <Button
            type="submit"
            variant="secondary"
            size="touch"
            disabled={!text.trim() || checking || busy || disabled}
            aria-busy={checking}
          >
            {#if checking}<Spinner class="size-4" label="" />{/if}{m.pay_credit_check()}
          </Button>
          <IconButton label={m.common_cancel()} icon="close" size="touch" onclick={close} />
        </div>
        <Field.Description>{m.pay_credit_hint()}</Field.Description>
        {#if lookupError}<Field.Error>{lookupError}</Field.Error>{/if}
      </Field.Root>
    </form>
    <div aria-live="polite" class="contents">
      {#if credit}
        <div class="flex flex-col gap-2 border-y py-3" data-credit-found>
          <p class="flex items-baseline justify-between gap-3">
            <span class="text-sm text-muted-foreground"
              >{m.pay_credit_balance({ number: shortCreditId(credit.creditId) })}</span
            >
            <span class="text-xl font-semibold text-foreground tabular-nums" data-credit-balance
              >{fmt(balanceMinor)}</span
            >
          </p>
          {#if !sameCurrency}
            <Alert tone="warning" role="status">{m.err_return_credit_currency_mismatch()}</Alert>
          {:else if otherCustomer}
            <Alert tone="warning" role="status">{m.pay_credit_other_customer()}</Alert>
          {:else if !credit.usable}
            <Alert tone="warning" role="status"
              >{balanceMinor <= 0n ? m.pay_credit_used_up() : m.err_return_credit_expired()}</Alert
            >
          {:else}
            {#if balanceMinor > dueMinor}
              <p class="text-[0.8125rem] text-muted-foreground tabular-nums">
                {m.pay_credit_remainder({ amount: fmt(balanceMinor - dueMinor) })}
              </p>
            {/if}
            <Button
              size="touch"
              class="self-start"
              disabled={busy || disabled || useMinor <= 0n}
              aria-busy={busy}
              onclick={apply}
              data-credit-apply
            >
              {#if busy}<Spinner class="size-4" label="" />{/if}{m.pay_credit_apply({
                amount: fmt(useMinor),
              })}
            </Button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
  {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
</div>

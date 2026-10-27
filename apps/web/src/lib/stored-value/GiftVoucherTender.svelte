<script lang="ts">
  import {
    checkGiftVoucher,
    fromMinorUnits,
    minorFromApi,
    toMinorUnits,
    toPresentedError,
    type GiftVoucherCheck,
  } from '@ocopus/client-core';
  import { Alert, Button, Field, Icon, IconButton, Input, MoneyInput, Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { money } from '$lib/pos/money';
  import { browserStaffClient } from '$lib/session/staff';
  import { voucherValidUntil } from './format';

  /**
   * "Gift voucher" in the till's payment panels (RX-48). The cashier scans or
   * types the voucher's code; the server says what is left on it; the
   * amount defaults to what is still due (at most the balance) and may be
   * lowered for a partial redemption. What is left stays on the voucher. The
   * server checks the balance again under the voucher's lock. The code is
   * only sent with the payment, never stored on this device. Offline this
   * says calmly that stored value needs a connection.
   */
  interface Props {
    businessId: string;
    currency: string;
    timeZone?: string;
    dueMinor: bigint;
    offline: boolean;
    /** Counter sale: the voucher applied so far (sent with the sale). */
    applied?: { code: string; number: string; amountMinor: bigint } | null;
    busy?: boolean;
    disabled?: boolean;
    error?: string | null;
    onApply: (spend: { code: string; number: string; amountMinor: bigint }) => void;
    onRemove?: () => void;
  }
  let {
    businessId,
    currency,
    timeZone,
    dueMinor,
    offline,
    applied = null,
    busy = false,
    disabled = false,
    error = null,
    onApply,
    onRemove,
  }: Props = $props();

  const client = browserStaffClient();
  let expanded = $state(false);
  let code = $state('');
  let checking = $state(false);
  let voucher = $state.raw<GiftVoucherCheck | null>(null);
  let lookupError = $state<string | null>(null);
  let amount = $state('');

  const fmt = (minor: bigint) => money(minor, currency);
  const balanceMinor = $derived(voucher ? minorFromApi(voucher.balance, currency) : 0n);
  const maxMinor = $derived(balanceMinor < dueMinor ? balanceMinor : dueMinor);
  const amountMinor = $derived.by(() => {
    try {
      return amount.trim() ? toMinorUnits(amount, currency) : null;
    } catch {
      return null;
    }
  });
  const amountOk = $derived(amountMinor !== null && amountMinor > 0n && amountMinor <= maxMinor);
  const sameCurrency = $derived(!voucher || voucher.currency === currency);

  async function check(event?: SubmitEvent) {
    event?.preventDefault();
    const typed = code.trim();
    if (!typed || checking || offline) return;
    checking = true;
    lookupError = null;
    voucher = null;
    try {
      voucher = await checkGiftVoucher(client, businessId, typed);
      const v = minorFromApi(voucher.balance, currency);
      const use = v < dueMinor ? v : dueMinor;
      amount = use > 0n ? fromMinorUnits(use, currency) : '';
    } catch (e) {
      lookupError = toPresentedError(e).message;
    } finally {
      checking = false;
    }
  }

  function apply() {
    if (!voucher || !voucher.spendable || !amountOk || busy || disabled) return;
    onApply({ code: code.trim(), number: voucher.number, amountMinor: amountMinor! });
  }

  function close() {
    expanded = false;
    voucher = null;
    lookupError = null;
    code = '';
    amount = '';
  }
</script>

<div class="flex flex-col gap-3" data-voucher-tender>
  {#if offline}
    <p
      class="flex items-start gap-2 text-sm text-muted-foreground"
      role="status"
      data-voucher-offline
    >
      <Icon name="wifi-off" size={20} class="mt-px shrink-0" />{m.pay_sv_offline()}
    </p>
  {:else if applied}
    <div
      class="flex min-h-12 items-center justify-between gap-3 border-y py-2"
      data-voucher-applied
    >
      <span class="flex min-w-0 items-center gap-2 text-sm">
        <Icon name="gift" size={20} class="text-muted-foreground" />
        <span class="truncate text-foreground"
          >{m.pay_sv_voucher_applied({ number: applied.number })}</span
        >
      </span>
      <span class="flex items-center gap-1">
        <span class="font-semibold text-foreground tabular-nums">−{fmt(applied.amountMinor)}</span>
        {#if onRemove}
          <IconButton
            label={m.pay_sv_remove()}
            icon="close"
            size="touch"
            disabled={busy || disabled}
            onclick={onRemove}
          />
        {/if}
      </span>
    </div>
  {:else if !expanded}
    <Button
      variant="outline"
      size="touch"
      class="self-start"
      disabled={disabled || dueMinor <= 0n}
      onclick={() => (expanded = true)}
      data-voucher-open
    >
      <Icon name="gift" size={20} />{m.pay_sv_voucher_button()}
    </Button>
  {:else}
    <form class="flex flex-col gap-3" onsubmit={check}>
      <Field.Root invalid={!!lookupError}>
        <Field.Label>{m.pay_sv_voucher_code()}</Field.Label>
        <div class="flex gap-2">
          <Input
            bind:value={code}
            autocomplete="off"
            spellcheck={false}
            autocapitalize="characters"
            maxlength={40}
            class="h-12 flex-1 font-mono uppercase"
            disabled={checking || busy || disabled}
            data-private
            data-voucher-input
          />
          <Button
            type="submit"
            variant="secondary"
            size="touch"
            disabled={!code.trim() || checking || busy || disabled}
            aria-busy={checking}
          >
            {#if checking}<Spinner class="size-4" label="" />{/if}{m.pay_sv_voucher_check()}
          </Button>
          <IconButton label={m.common_cancel()} icon="close" size="touch" onclick={close} />
        </div>
        <Field.Description>{m.pay_sv_voucher_hint()}</Field.Description>
        {#if lookupError}<Field.Error>{lookupError}</Field.Error>{/if}
      </Field.Root>
    </form>
    <div aria-live="polite" class="contents">
      {#if voucher}
        <div class="flex flex-col gap-3 border-y py-3" data-voucher-found>
          <p class="flex items-baseline justify-between gap-3">
            <span class="text-sm text-muted-foreground"
              >{m.pay_sv_voucher_left({ number: voucher.number })}</span
            >
            <span class="text-xl font-semibold text-foreground tabular-nums" data-voucher-balance
              >{fmt(balanceMinor)}</span
            >
          </p>
          {#if voucher.expiresAt}
            <p class="text-[0.8125rem] text-muted-foreground">
              {m.pay_sv_voucher_valid_until({
                date: voucherValidUntil(voucher.expiresAt, timeZone),
              })}
            </p>
          {/if}
          {#if !sameCurrency}
            <Alert tone="warning" role="status">{m.err_voucher_currency_mismatch()}</Alert>
          {:else if !voucher.spendable}
            <Alert tone="warning" role="status"
              >{voucher.status === 'expired'
                ? m.err_voucher_expired()
                : voucher.status === 'used'
                  ? m.pay_sv_voucher_used_up()
                  : m.err_voucher_not_active()}</Alert
            >
          {:else}
            <Field.Root invalid={amount.trim() !== '' && !amountOk}>
              <Field.Label>{m.pay_sv_voucher_amount()}</Field.Label>
              <MoneyInput bind:value={amount} {currency} class="h-12 max-w-48 text-lg" />
              <Field.Description
                >{m.pay_sv_voucher_at_most({ amount: fmt(maxMinor) })}</Field.Description
              >
            </Field.Root>
            <Button
              size="touch"
              class="self-start"
              disabled={busy || disabled || !amountOk}
              aria-busy={busy}
              onclick={apply}
              data-voucher-apply
            >
              {#if busy}<Spinner class="size-4" label="" />{/if}{m.pay_sv_voucher_apply({
                amount: fmt(amountOk ? amountMinor! : maxMinor),
              })}
            </Button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
  {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
</div>

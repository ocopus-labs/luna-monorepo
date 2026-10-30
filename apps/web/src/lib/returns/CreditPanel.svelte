<script lang="ts">
  import { formatDate } from '@ocopus/client-core';
  import { Button, CopyButton, Icon, QrCode } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { apiMoney, shortCreditId } from './format';

  /**
   * A return credit as the counter hands it over (ORD-5): the number that
   * pays (shown short, copied and encoded in full in the QR a scanner reads
   * into the till's Return credit field), what is left on it, and the way
   * into the till with it applied. Figures are the server's.
   */
  interface Props {
    creditId: string;
    /** Decimal strings from the return (`creditAmount`, `creditBalance`). */
    amount: string | number | null;
    balance: string | number | null;
    currency: string;
    /** `{tenant}/pos?credit=…`, or null when the caller can't sell. */
    tillHref: string | null;
    /**
     * QA-F2 (POS-2): already on the till: "Start exchange sale" hands the
     * credit over in place (the caller closes its sheet) instead of following
     * `tillHref`.
     */
    onStart?: ((creditId: string) => void) | null;
    expiresAt?: string | Date | null;
    /** Business time zone, for the expiry date. */
    timezone: string;
  }
  let {
    creditId,
    amount,
    balance,
    currency,
    tillHref,
    onStart = null,
    expiresAt = null,
    timezone,
  }: Props = $props();
  const spent = $derived(Number(balance ?? 0) <= 0);
</script>

<div class="flex flex-col gap-4 border-y py-4 sm:flex-row sm:items-center" data-return-credit>
  <div
    class="flex size-[8.5rem] shrink-0 items-center justify-center rounded-xl border bg-scan-paper p-2"
  >
    <QrCode value={creditId} label={m.orders_ret_credit_qr()} size={120} />
  </div>
  <div class="flex min-w-0 flex-1 flex-col gap-1.5">
    <p class="text-sm text-muted-foreground">{m.orders_ret_credit_title()}</p>
    <p
      class="text-[2rem] leading-10 font-bold tracking-tight text-foreground tabular-nums"
      data-credit-balance
    >
      {apiMoney(balance, currency)}
    </p>
    <p class="text-[0.8125rem] text-muted-foreground tabular-nums">
      {Number(amount ?? 0) !== Number(balance ?? 0)
        ? m.orders_ret_credit_of({ amount: apiMoney(amount, currency) })
        : expiresAt
          ? m.orders_ret_credit_expires({
              date: formatDate(expiresAt, { timeZone: timezone }),
            })
          : m.orders_ret_credit_no_expiry()}
    </p>
    <p class="flex items-center gap-2 text-sm">
      <span class="text-muted-foreground">{m.orders_ret_credit_number()}</span>
      <span class="font-mono font-semibold text-foreground" title={creditId}
        >{shortCreditId(creditId)}</span
      >
      <CopyButton
        value={creditId}
        variant="ghost"
        size="sm"
        class="min-h-10"
        aria-label={m.orders_ret_credit_copy()}
        label={m.common_copy()}
      />
    </p>
    {#if onStart && !spent}
      <Button
        size="touch"
        class="mt-1 self-start"
        onclick={() => onStart?.(creditId)}
        data-start-exchange
      >
        <Icon name="pos" />{m.orders_ret_start_exchange()}
      </Button>
    {:else if tillHref && !spent}
      <Button href={tillHref} size="touch" class="mt-1 self-start" data-start-exchange>
        <Icon name="pos" />{m.orders_ret_start_exchange()}
      </Button>
    {/if}
  </div>
</div>

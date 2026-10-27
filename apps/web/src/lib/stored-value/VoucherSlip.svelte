<script lang="ts">
  import { formatMoney, type GiftVoucher } from '@ocopus/client-core';
  import { QrCode } from '@ocopus/ui';
  import { voucherValidUntil } from './format';

  /**
   * The 80 mm gift voucher slip (RX-48): the voucher's number, value, expiry
   * and its code with a QR a scanner reads at the till. The code exists only
   * in the issue (or replace) response, so this slip is printed then, once.
   * Printed slips stay English (decision D1).
   */
  let {
    voucher,
    code,
    businessName,
    timezone,
    ref = $bindable(null),
  }: {
    voucher: GiftVoucher;
    code: string;
    businessName: string;
    timezone: string;
    ref?: HTMLElement | null;
  } = $props();
</script>

<!-- i18n-ignore-start -->
<article
  bind:this={ref}
  class="mx-auto flex w-full max-w-[20rem] flex-col items-center gap-3 text-center text-sm"
  data-voucher-slip
  aria-label="Gift voucher"
>
  <p class="text-base font-semibold text-foreground">{businessName}</p>
  <p class="text-lg font-semibold text-foreground">Gift voucher</p>
  <p class="text-xs text-muted-foreground tabular-nums">{voucher.number}</p>
  <p class="text-[1.75rem] leading-9 font-bold text-foreground tabular-nums">
    {formatMoney(voucher.faceValue, voucher.currency)}
  </p>
  <QrCode value={code.replace(/-/g, '')} label="Voucher code" size={128} />
  <p class="font-mono text-base font-semibold tracking-wider text-foreground" data-voucher-code>
    {code}
  </p>
  <p class="text-xs text-muted-foreground">
    {voucher.expiresAt
      ? `Valid until ${voucherValidUntil(voucher.expiresAt, timezone)}`
      : 'No expiry'}
  </p>
  <p class="text-xs text-muted-foreground">
    Use it in part or in full. Keep this code safe: anyone holding it can spend it.
  </p>
</article>
<!-- i18n-ignore-end -->

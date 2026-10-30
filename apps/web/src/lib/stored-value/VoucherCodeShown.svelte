<script lang="ts">
  import type { GiftVoucher } from '@ocopus/client-core';
  import { Alert, Button, CopyButton, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { printElement } from '$lib/pos/print';
  import VoucherSlip from './VoucherSlip.svelte';

  /**
   * RX-48: the code of a voucher just sold (or replaced), shown once: copy
   * it, print the slip, or hand it over now. Only its hash is kept, so it
   * can't be shown again; a lost code is replaced with a new one.
   */
  let {
    voucher,
    code,
    businessName,
    timezone,
  }: { voucher: GiftVoucher; code: string; businessName: string; timezone: string } = $props();

  let slipRef = $state<HTMLElement | null>(null);
</script>

<div class="flex flex-col gap-4" data-voucher-code-panel data-private>
  <Alert tone="warning" role="status" title={m.finance_sv_code_once_title()}
    >{m.finance_sv_code_once_body()}</Alert
  >
  <div class="flex flex-col items-center gap-1 border-y py-4">
    <span class="text-xs text-muted-foreground">{voucher.number}</span>
    <span class="font-mono text-2xl font-semibold tracking-wider text-foreground" data-issued-code
      >{code}</span
    >
  </div>
  <div class="flex flex-wrap gap-2">
    <Button size="touch" onclick={() => printElement(slipRef)} data-voucher-print
      ><Icon name="printer" size={20} />{m.finance_sv_code_print()}</Button
    >
    <CopyButton value={code} label={m.finance_sv_code_copy()} size="touch" />
  </div>
  <!-- Off screen: what Print sends to the printer. -->
  <div
    aria-hidden="true"
    class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
  >
    <VoucherSlip {voucher} {code} {businessName} {timezone} bind:ref={slipRef} />
  </div>
</div>

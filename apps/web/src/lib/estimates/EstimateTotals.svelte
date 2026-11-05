<script lang="ts">
  import type { EstimateTotals } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { estimateMoney, rateLabel } from './format';

  /**
   * RX-70: an estimate's totals as the server priced them: items, line and
   * bill discounts, the GST heads (estimated, never posted) and the total.
   * Tax-inclusive prices say the tax is included.
   */
  interface Props {
    totals: EstimateTotals;
    currency: string;
  }
  let { totals, currency }: Props = $props();
  const money = (v: string) => estimateMoney(v, currency);
  const heads = $derived(Object.entries(totals.taxHeads ?? {}));
  // The split by rate, when more than one rate carries tax.
  const rates = $derived(totals.taxRates.filter((r) => Number(r.tax) > 0));
</script>

<div class="flex flex-col gap-1.5" data-estimate-totals>
  <dl class="flex flex-col gap-1.5 text-sm tabular-nums">
    <div class="flex justify-between gap-4">
      <dt class="text-muted-foreground">{m.orders_est_total_items()}</dt>
      <dd class="text-foreground">{money(totals.gross)}</dd>
    </div>
    {#if Number(totals.lineDiscounts) > 0}
      <div class="flex justify-between gap-4">
        <dt class="text-muted-foreground">{m.orders_est_total_line_discounts()}</dt>
        <dd class="text-foreground">−{money(totals.lineDiscounts)}</dd>
      </div>
    {/if}
    {#if Number(totals.billDiscount) > 0}
      <div class="flex justify-between gap-4">
        <dt class="text-muted-foreground">{m.orders_est_total_discount()}</dt>
        <dd class="text-foreground">−{money(totals.billDiscount)}</dd>
      </div>
    {/if}
    {#each heads as [head, amount] (head)}
      <div class="flex justify-between gap-4">
        <dt class="text-muted-foreground">
          {totals.pricesIncludeTax
            ? m.orders_est_total_tax_head_incl({ head })
            : m.orders_est_total_tax_head({ head })}
        </dt>
        <dd class="text-foreground">{money(amount)}</dd>
      </div>
    {:else}
      {#if Number(totals.tax) > 0}
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">
            {totals.pricesIncludeTax ? m.orders_est_total_tax_incl() : m.orders_est_total_tax()}
          </dt>
          <dd class="text-foreground">{money(totals.tax)}</dd>
        </div>
      {/if}
    {/each}
    <div class="mt-1 flex justify-between gap-4 border-t pt-2 text-base font-semibold">
      <dt class="text-foreground">{m.orders_est_total()}</dt>
      <dd class="text-foreground">{money(totals.total)}</dd>
    </div>
  </dl>
  {#if rates.length > 1}
    <p class="text-xs text-muted-foreground">
      {rates.map((r) => `${rateLabel(r.rate)}: ${money(r.tax)}`).join(' · ')}
    </p>
  {/if}
</div>

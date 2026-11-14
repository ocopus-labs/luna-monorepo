<script lang="ts">
  import {
    currentTaxRuleSet,
    formatSlabAmount,
    inInclusiveSlabBand,
    inclusiveSlabBand,
    taxPriceSlabFor,
    taxRuleSupplyDate,
    type TaxRegime,
  } from '@ocopus/domain/browser';
  import { Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * CQ-6A: on the item's tax field, the price slab its HSN is rated by
   * ("5% up to ₹2,500 a piece, 18% above"; Notification 9/2025-CT(Rate)),
   * and (PD-11) a warning when a GST-inclusive price sits in the band where
   * the higher rate applies by design (₹2,625 to ₹2,950). Explains only: the
   * rate is always the server's (`priceOrder`).
   */
  let {
    hsn,
    regime,
    price,
    pricesIncludeTax,
    now = new Date(),
  }: {
    hsn: string;
    /** The business's tax regime (`gst_india`), or null when tax is off. */
    regime: string | null;
    /** The item's price as typed. */
    price: string | number | null;
    /** The business prices with GST inside (MRP). */
    pricesIncludeTax: boolean;
    now?: Date;
  } = $props();

  const slab = $derived.by(() => {
    const set = regime ? currentTaxRuleSet(regime as TaxRegime) : null;
    if (!set || !hsn.trim()) return null;
    const day = taxRuleSupplyDate(set, now);
    return day ? taxPriceSlabFor(set, { hsn }, day) : null;
  });
  const amount = (n: number) => formatSlabAmount(n, slab?.currencySymbol ?? '');
  const inBand = $derived.by(() => {
    if (!slab || !pricesIncludeTax) return false;
    const p = Number(String(price ?? '').replace(/,/g, ''));
    return Number.isFinite(p) && inInclusiveSlabBand(p, slab);
  });
  const band = $derived(slab ? inclusiveSlabBand(slab) : null);
</script>

{#if slab}
  <p class="text-sm text-muted-foreground" data-tax-slab>
    {m.catalog_item_tax_slab({
      low: slab.lowRate,
      high: slab.highRate,
      threshold: amount(slab.threshold),
    })}
  </p>
  {#if inBand && band}
    <p
      class="flex items-start gap-2 text-sm text-warning-soft-foreground"
      role="status"
      data-tax-slab-band
    >
      <Icon name="info" size={16} class="mt-0.5 shrink-0" />
      <span
        >{m.catalog_item_tax_slab_band({
          price: amount(Number(String(price).replace(/,/g, ''))),
          high: slab.highRate,
          low: slab.lowRate,
          above: amount(band.above),
          upTo: amount(band.upTo),
        })}</span
      >
    </p>
  {/if}
{/if}

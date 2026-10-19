<script lang="ts">
  import { formatRate, rateInEffect, type TaxSettingsView } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Icon } from '@ocopus/ui';
  import { regimeName } from './money-labels';

  /**
   * The rate the server actually charges (SET-FR-23), wherever a rate is
   * shown: an enabled GST regime wins over the flat rate. Applies to POS,
   * online and QR alike. Never computes tax.
   */
  interface Props {
    tax: Pick<TaxSettingsView, 'enabled' | 'regime' | 'defaultTaxRate'> | null;
    flatRate: string | number | null | undefined;
    href?: string | null;
  }

  let { tax, flatRate, href = null }: Props = $props();
  const effect = $derived(rateInEffect(tax, flatRate));
  const label = $derived(
    effect.kind === 'regime'
      ? m.settings_tax_rate_regime({
          name: regimeName(effect.regime),
          rate: formatRate(effect.rate),
        })
      : effect.kind === 'flat'
        ? m.settings_tax_rate_flat({ rate: formatRate(effect.rate) })
        : m.settings_tax_rate_none(),
  );
</script>

<p class="flex items-start gap-2 text-sm leading-6 text-foreground" data-testid="rate-in-effect">
  <Icon name="percent" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
  <span>
    <span class="font-medium">{m.settings_tax_rate_in_effect()}</span>
    {label}.
    {#if href}<a {href} class="text-primary underline underline-offset-4">{m.settings_rail_tax()}</a
      >{/if}
  </span>
</p>

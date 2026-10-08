<script lang="ts">
  import { rateInEffect, type TaxSettingsView } from '@ocopus/client-core';
  import { Icon } from '@ocopus/ui';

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
</script>

<p class="flex items-start gap-2 text-sm leading-6 text-foreground" data-testid="rate-in-effect">
  <Icon name="percent" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
  <span>
    <span class="font-medium">Rate in effect:</span>
    {effect.label}.
    {#if href}<a {href} class="text-primary underline-offset-4 hover:underline">Tax and charges</a>{/if}
  </span>
</p>

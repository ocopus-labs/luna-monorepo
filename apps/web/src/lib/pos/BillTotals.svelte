<script lang="ts">
  import type { PosPricing } from '@ocopus/client-core';
  import { Button, Spinner, cn } from '@ocopus/ui';
  import { money, type QuoteView } from './money';

  /**
   * The bill's totals, from the server quote only (POS-FR-17, -18): subtotal,
   * discount, service charge, the GST lines the server returns (CGST + SGST,
   * or IGST) and the total. While a new quote loads the last one stays,
   * dimmed and labelled "Updating…"; when the quote fails there is no total
   * at all ("Total unavailable"), never the subtotal.
   */
  interface Props {
    quote: QuoteView;
    currency: string;
    onRetry: () => void;
  }

  let { quote, currency, onRetry }: Props = $props();

  const pricing = $derived<PosPricing | null>(
    quote.status === 'ready' ? quote.pricing : quote.status === 'updating' ? quote.previous : null,
  );
  const m = (minor: bigint) => money(minor, currency);
</script>

{#snippet row(label: string, value: string, tone: 'muted' | 'discount' = 'muted')}
  <div class="flex items-baseline justify-between gap-3 text-sm">
    <dt class="text-muted-foreground">{label}</dt>
    <dd class={cn('tabular-nums', tone === 'discount' ? 'text-success' : 'text-foreground')}>
      {value}
    </dd>
  </div>
{/snippet}

<div class="flex flex-col gap-2" data-bill-totals>
  {#if quote.status === 'error'}
    <div class="flex flex-col gap-2 py-1" role="alert">
      <p class="text-sm font-semibold text-foreground">Total unavailable</p>
      <p class="text-sm text-muted-foreground">{quote.message}</p>
      {#if quote.code !== 'DISCOUNT_REQUIRES_MANAGER'}
        <Button
          variant="outline"
          size="sm"
          class="self-start"
          onclick={onRetry}
          disabled={quote.retryAfter !== null}
        >
          {quote.retryAfter !== null ? `Retry in ${quote.retryAfter}s` : 'Retry'}
        </Button>
      {/if}
    </div>
  {:else if quote.status === 'blocked'}
    <p class="py-1 text-sm text-muted-foreground">{quote.message}</p>
  {:else if pricing}
    <dl
      class={cn(
        'flex flex-col gap-1.5 transition-opacity',
        quote.status === 'updating' && 'opacity-50',
      )}
    >
      {@render row('Subtotal', m(pricing.subtotalMinor))}
      {#if pricing.discountMinor > 0n}{@render row(
          'Discount',
          `−${m(pricing.discountMinor)}`,
          'discount',
        )}{/if}
      {#if pricing.serviceChargeMinor > 0n}
        {@render row(
          pricing.serviceChargeRate
            ? `Service charge (${pricing.serviceChargeRate}%)`
            : 'Service charge',
          m(pricing.serviceChargeMinor),
        )}
      {/if}
      {#if pricing.deliveryFeeMinor > 0n}{@render row('Delivery', m(pricing.deliveryFeeMinor))}{/if}
      {#each pricing.taxLines as line (line.label)}{@render row(
          line.label,
          m(line.amountMinor),
        )}{/each}
    </dl>
  {/if}

  <div class="flex items-baseline justify-between gap-3 border-t pt-3">
    <span class="text-base font-semibold text-foreground">Total</span>
    {#if quote.status === 'updating'}
      <span class="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner class="size-4" /> Updating…
      </span>
    {:else if quote.status === 'ready'}
      <span
        class="text-2xl font-semibold tracking-tight text-foreground tabular-nums"
        data-quote-total
      >
        {m(quote.pricing.totalMinor)}
      </span>
    {:else}
      <span class="text-base text-muted-foreground">—</span>
    {/if}
  </div>
</div>

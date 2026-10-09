<script lang="ts">
  import { Button, Skeleton, cn } from '@ocopus/ui';
  import type { StoreQuote } from '@ocopus/client-core';
  import { money } from './customer.svelte';

  /**
   * The bill, from the server quote only (ONL-FR-12, -13): item total,
   * discount, delivery fee, GST, To pay. While the quote is loading the rows
   * are skeletons; when it failed, "Total unavailable" and Retry. Never a
   * client-side total.
   */
  interface Props {
    quote: StoreQuote | null;
    status: 'idle' | 'loading' | 'ready' | 'error';
    error: string | null;
    currency: string;
    onRetry?: () => void;
    showDelivery?: boolean;
  }

  let { quote, status, error, currency, onRetry, showDelivery = false }: Props = $props();
</script>

<section aria-labelledby="bill-title" aria-live="polite" class="flex flex-col gap-2">
  <h2 id="bill-title" class="text-base font-semibold">Bill details</h2>
  {#if status === 'ready' && quote}
    {@const p = quote.pricing}
    <dl class="flex flex-col gap-2 text-[0.9375rem]">
      <div class="flex justify-between gap-4">
        <dt class="text-muted-foreground">Item total</dt>
        <dd class="tabular-nums">{money(p.subtotal, currency)}</dd>
      </div>
      {#if p.discountAmount > 0}
        <div class="flex justify-between gap-4 text-success">
          <dt>Discount{quote.coupon?.applied ? ` (${quote.coupon.code})` : ''}</dt>
          <dd class="tabular-nums">−{money(p.discountAmount, currency)}</dd>
        </div>
      {/if}
      {#if p.serviceCharge > 0}
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">Service charge</dt>
          <dd class="tabular-nums">{money(p.serviceCharge, currency)}</dd>
        </div>
      {/if}
      {#if showDelivery}
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">Delivery fee</dt>
          <dd class="tabular-nums">
            {#if quote.delivery?.feeWaived}
              <span class="text-success">Free</span>
            {:else if quote.delivery}
              {money(p.deliveryFee, currency)}
            {:else}
              <span class="text-muted-foreground">Add your location</span>
            {/if}
          </dd>
        </div>
      {/if}
      <div class="flex justify-between gap-4">
        <dt class="text-muted-foreground">GST and taxes</dt>
        <dd class="tabular-nums">{money(p.taxAmount, currency)}</dd>
      </div>
      <div
        class="mt-1 flex justify-between gap-4 border-t border-border pt-3 text-base font-semibold"
      >
        <dt>To pay</dt>
        <dd class="tabular-nums">{money(p.total, currency)}</dd>
      </div>
    </dl>
  {:else if status === 'error'}
    <div
      class={cn('flex items-center justify-between gap-3 rounded-xl bg-muted px-4 py-3 text-sm')}
    >
      <div>
        <p class="font-medium">Total unavailable</p>
        {#if error}<p class="mt-0.5 text-muted-foreground">{error}</p>{/if}
      </div>
      {#if onRetry}<Button variant="outline" size="sm" onclick={onRetry}>Retry</Button>{/if}
    </div>
  {:else}
    <div class="flex flex-col gap-3" aria-busy="true" aria-label="Working out your total">
      {#each [0, 1, 2] as i (i)}
        <div class="flex justify-between">
          <Skeleton class="h-4 w-24" /><Skeleton class="h-4 w-16" />
        </div>
      {/each}
      <div class="flex justify-between border-t border-border pt-3">
        <Skeleton class="h-5 w-16" /><Skeleton class="h-5 w-20" />
      </div>
    </div>
  {/if}
</section>

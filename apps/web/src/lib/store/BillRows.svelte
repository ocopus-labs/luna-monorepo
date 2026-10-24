<script lang="ts">
  import { Button, Icon, Skeleton, cn } from '@ocopus/ui';
  import { freeDeliveryShortBy, type StoreQuote } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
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

  // CX7 (plan §6.1): "Add ₹100 more for free delivery", from the quote's own threshold.
  const freeShort = $derived(showDelivery ? freeDeliveryShortBy(quote) : null);
</script>

<section aria-labelledby="bill-title" aria-live="polite" class="flex flex-col gap-2">
  <h2 id="bill-title" class="text-base font-semibold">{m.store_bill_title()}</h2>
  {#if status === 'ready' && quote}
    {@const p = quote.pricing}
    <dl class="flex flex-col gap-2 text-[0.9375rem]">
      <div class="flex justify-between gap-4">
        <dt class="text-muted-foreground">{m.store_bill_item_total()}</dt>
        <dd class="tabular-nums">{money(p.subtotal, currency)}</dd>
      </div>
      {#if p.discountAmount > 0}
        <div class="flex justify-between gap-4 text-success">
          <dt>
            {quote.coupon?.applied
              ? m.store_bill_discount_code({ code: quote.coupon.code })
              : m.store_bill_discount()}
          </dt>
          <dd class="tabular-nums">−{money(p.discountAmount, currency)}</dd>
        </div>
      {/if}
      {#if p.serviceCharge > 0}
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">{m.store_bill_service_charge()}</dt>
          <dd class="tabular-nums">{money(p.serviceCharge, currency)}</dd>
        </div>
      {/if}
      {#if showDelivery}
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">{m.store_bill_delivery_fee()}</dt>
          <dd class="tabular-nums">
            {#if quote.delivery?.feeWaived || quote.delivery?.freeAboveApplied}
              <span class="text-success">{m.store_bill_free()}</span>
            {:else if quote.delivery}
              {money(p.deliveryFee, currency)}
            {:else}
              <span class="text-muted-foreground">{m.store_bill_add_location()}</span>
            {/if}
          </dd>
        </div>
      {/if}
      {#if p.taxIncluded > 0}
        <!-- TAX-2: menu prices include GST; only GST on other lines is added. -->
        {#if p.taxAmount > p.taxIncluded}
          <div class="flex justify-between gap-4">
            <dt class="text-muted-foreground">{m.store_bill_tax()}</dt>
            <dd class="tabular-nums">{money(p.taxAmount - p.taxIncluded, currency)}</dd>
          </div>
        {/if}
        <div class="flex justify-between gap-4 text-muted-foreground" data-tax-included>
          <dt>{m.store_bill_tax_included()}</dt>
          <dd class="tabular-nums">{money(p.taxIncluded, currency)}</dd>
        </div>
      {:else}
        <div class="flex justify-between gap-4">
          <dt class="text-muted-foreground">{m.store_bill_tax()}</dt>
          <dd class="tabular-nums">{money(p.taxAmount, currency)}</dd>
        </div>
      {/if}
      <div
        class="mt-1 flex justify-between gap-4 border-t border-border pt-3 text-base font-semibold"
      >
        <dt>{m.store_bill_to_pay()}</dt>
        <dd class="tabular-nums">{money(p.total, currency)}</dd>
      </div>
    </dl>
    {#if freeShort !== null}
      <!-- CX7 (plan §6.1): from the quote's own threshold. -->
      <p class="flex items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm font-medium" data-testid="free-delivery-hint">
        <Icon name="delivery" size={16} class="text-muted-foreground" />
        {m.store_dlv_free_hint({ amount: money(freeShort, currency) })}
      </p>
    {/if}
  {:else if status === 'error'}
    <div
      class={cn('flex items-center justify-between gap-3 rounded-xl bg-muted px-4 py-3 text-sm')}
    >
      <div>
        <p class="font-medium">{m.store_bill_unavailable()}</p>
        {#if error}<p class="mt-0.5 text-muted-foreground">{error}</p>{/if}
      </div>
      {#if onRetry}<Button variant="outline" size="sm" onclick={onRetry}>{m.common_retry()}</Button
        >{/if}
    </div>
  {:else}
    <div class="flex flex-col gap-3" role="status" aria-busy="true" aria-label={m.store_bill_working()}>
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

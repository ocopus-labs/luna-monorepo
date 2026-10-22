<script lang="ts">
  import { deliveryFeeShown, trackerClock, trackerWindow, type DeliveryCheck, type StoreQuote } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Button, Icon, Skeleton, cn } from '@ocopus/ui';
  import { money } from './customer.svelte';

  /**
   * One line that says whether we deliver to the spot (plan §6.1): "We
   * deliver here · ₹30 · 8:10–8:25 pm", or why not with the way out
   * ("We don't deliver to this spot yet · Pickup is 2.4 km away" + Switch to
   * pickup; delivery hours over + when they open). Words, never only colour;
   * a live region so a screen reader hears the answer after a move.
   */
  interface Props {
    check: DeliveryCheck | null;
    status: 'idle' | 'loading' | 'ready' | 'error';
    currency: string;
    timeZone: string;
    /** "Switch to pickup" (only when the store takes pickup orders). */
    onPickup?: () => void;
    onRetry?: () => void;
    /** Nothing chosen yet: a hint instead of an answer. */
    idleText?: string;
    /** The cart's quote: its fee wins (coupon, free-above), the check only explains. */
    quote?: StoreQuote | null;
    class?: string;
  }

  let { check, status, currency, timeZone, onPickup, onRetry, idleText, quote = null, class: className = '' }: Props = $props();

  const fee = $derived.by(() => {
    if (!check?.serviceable) return '';
    const shown = deliveryFeeShown(check, quote?.delivery);
    if (shown.free) return m.store_dlv_free_delivery();
    return shown.fee !== null ? m.store_dlv_fee({ amount: money(shown.fee, currency) }) : '';
  });
  const eta = $derived(check?.eta ? trackerWindow(check.eta, timeZone) : null);
  const pickupKm = $derived(
    check?.pickupDistanceKm !== null && check?.pickupDistanceKm !== undefined
      ? check.pickupDistanceKm.toLocaleString('en-IN', { maximumFractionDigits: 1 })
      : null,
  );
</script>

<div class={cn('min-h-12', className)} aria-live="polite" data-testid="delivery-check">
  {#if status === 'loading' && !check}
    <div class="flex items-center gap-3 py-1">
      <Skeleton class="size-9 rounded-full" />
      <div class="flex flex-1 flex-col gap-1.5">
        <Skeleton class="h-4 w-40" />
        <Skeleton class="h-3.5 w-56" />
      </div>
      <span class="sr-only">{m.store_dlv_checking()}</span>
    </div>
  {:else if status === 'error'}
    <div class="flex items-center gap-3">
      <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
        ><Icon name="unreachable" size={20} /></span
      >
      <p class="flex-1 text-sm text-muted-foreground">{m.store_dlv_check_failed()}</p>
      {#if onRetry}<Button variant="outline" size="sm" class="rounded-full" onclick={onRetry}>{m.common_retry()}</Button>{/if}
    </div>
  {:else if status === 'idle' || !check}
    {#if idleText}
      <div class="flex items-center gap-3">
        <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"
          ><Icon name="map-point" size={20} /></span
        >
        <p class="flex-1 text-sm text-muted-foreground">{idleText}</p>
      </div>
    {/if}
  {:else if check.serviceable}
    <div class={cn('flex items-center gap-3', status === 'loading' && 'opacity-60')}>
      <span class="flex size-9 shrink-0 items-center justify-center rounded-full bg-success-soft text-success-soft-foreground"
        ><Icon name="check-circle" variant="duotone" size={20} /></span
      >
      <div class="min-w-0 flex-1">
        <p class="font-semibold">{m.store_dlv_we_deliver()}</p>
        <p class="text-sm text-muted-foreground tabular-nums">
          {[fee, eta ? m.store_dlv_arrives({ window: eta }) : ''].filter(Boolean).join(' · ')}
        </p>
        {#if check.shortBy !== null && check.shortBy > 0}
          <p class="mt-0.5 text-sm text-muted-foreground">
            {m.store_dlv_min_short({ amount: money(check.shortBy, currency) })}
          </p>
        {/if}
      </div>
    </div>
  {:else}
    <div class={cn('flex items-start gap-3', status === 'loading' && 'opacity-60')}>
      <span class="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-warning-soft text-warning-soft-foreground"
        ><Icon name={check.reason === 'DELIVERY_CLOSED' ? 'time' : 'warning'} variant="duotone" size={20} /></span
      >
      <div class="min-w-0 flex-1">
        <p class="font-semibold">
          {#if check.reason === 'DELIVERY_CLOSED'}
            {m.store_dlv_closed()}
          {:else if check.reason === 'DELIVERY_OUT_OF_ZONE'}
            {m.store_dlv_out_of_area()}
          {:else}
            {m.store_dlv_not_here()}
          {/if}
        </p>
        <p class="text-sm text-muted-foreground">
          {#if check.reason === 'DELIVERY_CLOSED' && check.nextOpenAt}
            {m.store_dlv_opens_at({ time: trackerClock(check.nextOpenAt, timeZone) })}
          {:else if check.acceptsTakeaway && pickupKm}
            {m.store_dlv_pickup_km({ km: pickupKm })}
          {:else if check.acceptsTakeaway}
            {m.store_dlv_pickup_open()}
          {:else}
            {m.store_dlv_try_another()}
          {/if}
        </p>
        {#if check.acceptsTakeaway && onPickup}
          <Button variant="outline" size="sm" class="mt-2 rounded-full" onclick={onPickup}>
            <Icon name="takeaway" size={16} />
            {m.store_dlv_switch_pickup()}
          </Button>
        {/if}
      </div>
    </div>
  {/if}
</div>

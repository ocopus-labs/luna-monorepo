<script lang="ts">
  import { Button, Icon, QuantityStepper, cn } from '@ocopus/ui';
  import type { MenuItem } from '@ocopus/client-core';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { menuMoney as money } from './customer.svelte';

  /**
   * One menu row (brief §3.1): text on the left, a 1:1 photo on the right with
   * the ADD pill straddling its bottom edge (District / Zomato). Not a card:
   * rows are separated by the list's hairlines. A sold-out item stays visible,
   * dimmed, with "Sold out" instead of ADD.
   */
  interface Props {
    item: MenuItem;
    currency: string;
    /** How many of this item are in the cart (all option variants). */
    count: number;
    /** Open the item sheet (options) or add a plain item. */
    onAdd: (item: MenuItem) => void;
    /** − on the stepper: take one off the most recent line. */
    onDecrease: (item: MenuItem) => void;
  }

  let { item, currency, count, onAdd, onDecrease }: Props = $props();

  const customisable = $derived(item.groups.length > 0 || item.removals.length > 0);
  const tag = $derived(item.tags.find((t) => /best|popular|chef|new|spicy/i.test(t)) ?? null);
  const headingId = $derived(`item-${item.id}`);
</script>

<article class="flex gap-4 py-5" aria-labelledby={headingId}>
  <div class="min-w-0 flex-1">
    <div class="flex min-h-4 items-center gap-2">
      <VegMark veg={item.veg} />
      {#if tag}
        <span class="text-xs font-medium tracking-wide text-primary capitalize">{tag}</span>
      {/if}
    </div>
    <h3
      id={headingId}
      class="mt-1.5 text-base leading-snug font-semibold text-pretty text-foreground"
    >
      {item.name}
    </h3>
    <p class="mt-1 text-[0.9375rem] font-medium text-foreground tabular-nums">
      {money(item.price, currency)}
    </p>
    {#if item.avgRating !== null && item.reviewCount > 0}
      <p class="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
        <Icon name="favourite" variant="duotone" size={16} class="text-warning" />
        <span class="tabular-nums">{item.avgRating.toFixed(1)}</span>
        <span>({item.reviewCount})</span>
      </p>
    {/if}
    {#if item.description}
      <p class="mt-2 line-clamp-2 text-sm leading-5 text-muted-foreground">{item.description}</p>
    {/if}
  </div>

  <div class={cn('flex w-28 shrink-0 flex-col items-center', !item.image && 'justify-center')}>
    {#if item.image}
      <img
        src={item.image}
        alt=""
        loading="lazy"
        decoding="async"
        width="112"
        height="112"
        class={cn(
          'size-28 rounded-xl bg-muted object-cover',
          !item.isAvailable && 'opacity-50 grayscale',
        )}
      />
    {/if}
    <div class={cn('relative z-10 w-24', item.image && '-mt-5')}>
      {#if !item.isAvailable}
        <span
          class="flex h-9 items-center justify-center rounded-lg border border-border bg-card text-xs font-semibold text-muted-foreground"
        >
          Sold out
        </span>
      {:else if count > 0}
        <QuantityStepper
          value={count}
          label={`${item.name} in cart`}
          min={0}
          max={50}
          size="compact"
          class="w-full rounded-lg border border-primary bg-card shadow-sm"
          onValueChange={(v) => (v > count ? onAdd(item) : onDecrease(item))}
        />
      {:else}
        <Button
          variant="outline"
          size="sm"
          class="w-full rounded-lg border-primary/40 bg-card font-semibold tracking-wide text-primary uppercase shadow-sm hover:bg-accent"
          aria-label={`Add ${item.name}`}
          onclick={() => onAdd(item)}
        >
          Add
          <Icon name="plus" size={16} />
        </Button>
      {/if}
    </div>
    {#if customisable && item.isAvailable}
      <p class="mt-1.5 text-[0.6875rem] text-muted-foreground">Customisable</p>
    {/if}
  </div>
</article>

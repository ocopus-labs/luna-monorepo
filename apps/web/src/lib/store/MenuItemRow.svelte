<script lang="ts">
  import { Button, Icon, Img, QuantityStepper, cn } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import type { MenuItem } from '@ocopus/client-core';
  import { showLikedPercent } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import VegMark from '$lib/catalog/VegMark.svelte';
  import { i18n } from '$lib/i18n/locale.svelte';
  import { menuMoney as money } from './customer.svelte';
  import { itemDescription, itemName } from './menu-text';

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
    /**
     * Open the item sheet (options) or add a plain item. Absent on the
     * browse menu (CX2): no ADD, the row only links to the dish.
     */
    onAdd?: (item: MenuItem) => void;
    /** − on the stepper: take one off the most recent line. */
    onDecrease?: (item: MenuItem) => void;
    /**
     * The dish page (CX2, `/<slug>/i/<id>`): the name and photo link there,
     * so the dish can be opened in a new tab, shared or found by search.
     */
    href?: string;
    /**
     * A plain tap on the name or photo opens the sheet in place instead
     * (fast, no navigation; plan §4.5). Modified clicks still follow `href`.
     */
    onOpen?: (item: MenuItem) => void;
    /** Show the dish's stars (only when the owner shows reviews publicly). */
    ratings?: boolean;
  }

  let { item, currency, count, onAdd, onDecrease, href, onOpen, ratings = true }: Props = $props();

  function openInPlace(e: MouseEvent) {
    if (!onOpen || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(item);
  }

  const customisable = $derived(item.groups.length > 0 || item.removals.length > 0);
  const tag = $derived(item.tags.find((t) => /best|popular|chef|new|spicy/i.test(t)) ?? null);
  const headingId = $derived(`item-${item.id}`);
  // The guest's language (i18n PR 4), else the stored name and description.
  const name = $derived(itemName(item, i18n.locale));
  const description = $derived(itemDescription(item, i18n.locale));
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
      {#if href}
        <a
          {href}
          class="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
          onclick={openInPlace}>{name}</a
        >
      {:else}
        {name}
      {/if}
    </h3>
    <p class="mt-1 text-[0.9375rem] font-medium text-foreground tabular-nums">
      {money(item.price, currency)}
    </p>
    {#if ratings && showLikedPercent(item.likedPercent, item.reviewCount)}
      <!-- CX9: "92% liked" from guests' dish ratings (only when the owner shows them). -->
      <p class="mt-1 flex items-center gap-1 text-xs text-muted-foreground" data-testid="liked-percent">
        <Icon name="thumb-up" size={16} />
        <span class="tabular-nums">{m.store_liked_percent({ percent: item.likedPercent ?? 0 })}</span>
        <span class="tabular-nums">· {m.store_ratings_count({ count: item.reviewCount })}</span>
      </p>
    {/if}
    {#if description}
      <p class="mt-2 line-clamp-2 text-sm leading-5 text-muted-foreground">{description}</p>
    {/if}
  </div>

  <div
    class={cn(
      'flex w-28 shrink-0 flex-col items-center print:hidden',
      !item.image && 'justify-center',
      !item.image && !onAdd && item.isAvailable && 'hidden',
    )}
  >
    {#if item.image}
      {#if href}
        <!-- The name is the link's accessible twin; this is the bigger target. -->
        <a {href} tabindex="-1" aria-hidden="true" class="block rounded-xl" onclick={openInPlace}>
          <Img
            image={cloudImage(item.image, 'row')}
            class={cn(
              'size-28 rounded-xl bg-muted object-cover',
              !item.isAvailable && 'opacity-50 grayscale',
            )}
          />
        </a>
      {:else}
        <Img
          image={cloudImage(item.image, 'row')}
          class={cn(
            'size-28 rounded-xl bg-muted object-cover',
            !item.isAvailable && 'opacity-50 grayscale',
          )}
        />
      {/if}
    {/if}
    <!-- In the cart the stepper is 44 px buttons (CQ-19 A-26: 23 px before),
         a little wider than the photo; it centres under it. -->
    <div
      class={cn(
        'relative z-10',
        count > 0 && item.isAvailable ? 'w-32' : 'w-24',
        item.image && '-mt-5',
        !onAdd && item.isAvailable && 'hidden',
      )}
    >
      {#if !item.isAvailable}
        <span
          class="flex h-9 items-center justify-center rounded-lg border border-border bg-card text-xs font-semibold text-muted-foreground"
        >
          {m.store_item_sold_out()}
        </span>
      {:else if count > 0}
        <QuantityStepper
          value={count}
          label={m.store_item_in_cart({ name })}
          min={0}
          max={50}
          class="w-full justify-between rounded-lg border-primary bg-card shadow-sm"
          onValueChange={(v) => (v > count ? onAdd?.(item) : onDecrease?.(item))}
        />
      {:else}
        <Button
          variant="outline"
          size="sm"
          class="w-full rounded-lg border-primary/40 bg-card font-semibold tracking-wide text-primary uppercase shadow-sm hover:bg-accent"
          aria-label={m.store_add_item({ name })}
          onclick={() => onAdd?.(item)}
        >
          {m.store_item_add()}
          <Icon name="plus" size={16} />
        </Button>
      {/if}
    </div>
    {#if customisable && item.isAvailable && onAdd}
      <p class="mt-1.5 text-[0.6875rem] text-muted-foreground">{m.store_item_customisable()}</p>
    {/if}
  </div>
</article>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import { cn } from '../utils';

  /**
   * A sellable item on the POS grid (PRD 03 POS-FR-07, -75; design-refs R03).
   * The whole tile is one button that adds the item; it is a genuinely
   * discrete, tappable object, so it is the one place the till uses a card.
   *
   * - `price` is preformatted by the caller (`formatMoney`); the tile never
   *   does money maths.
   * - `soldOut` keeps the tile in the grid, disabled, with "Sold out" in
   *   text, so staff can tell the customer (never colour alone).
   * - `inCart` shows how many are already on the bill.
   * - The accessible name is the tile's own text (name, detail, price or
   *   "Sold out"), so what a speech user reads is what they can say.
   * - `actions` renders beside the button (not inside it), for a per-item
   *   menu such as favourite or "Mark sold out".
   */
  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    name: string;
    price: string;
    /** One quiet line under the name ("Choose size", "Combo · 3 items"). */
    detail?: string | null;
    image?: string | null;
    /**
     * Keep a photo area even without a photo (a muted panel with the
     * name's initial), so a grid where some items have photos stays even.
     */
    media?: boolean;
    soldOut?: boolean;
    inCart?: number;
    /** Before the name (the veg / non-veg mark). */
    leading?: Snippet;
    /** Small status badges under the price ("Instant", "Combo"). */
    badges?: Snippet;
    actions?: Snippet;
    ref?: HTMLButtonElement | null;
  }

  let {
    name,
    price,
    detail = null,
    image = null,
    media = false,
    soldOut = false,
    inCart = 0,
    leading,
    badges,
    actions,
    ref = $bindable(null),
    class: className,
    ...rest
  }: Props = $props();
</script>

<div class={cn('group/tile relative min-w-0', className)} data-sold-out={soldOut || undefined}>
  <button
    bind:this={ref}
    type="button"
    aria-disabled={soldOut || undefined}
    class={cn(
      'flex h-full min-h-28 w-full cursor-pointer flex-col overflow-hidden rounded-xl border bg-card text-left',
      'transition-[background-color,border-color,transform] duration-100 select-none',
      'hover:border-foreground/20 active:scale-[0.98] motion-reduce:active:scale-100',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
      inCart > 0 && 'border-primary/60',
      soldOut && 'cursor-not-allowed bg-muted/50 hover:border-border active:scale-100',
    )}
    {...rest}
  >
    {#if image}
      <span class="block aspect-[16/10] w-full shrink-0 overflow-hidden bg-muted">
        <img
          src={image}
          alt=""
          loading="lazy"
          class={cn('size-full object-cover', soldOut && 'opacity-50 grayscale')}
        />
      </span>
    {:else if media}
      <span
        aria-hidden="true"
        class="flex aspect-[16/10] w-full shrink-0 items-center justify-center bg-muted text-2xl font-semibold text-muted-foreground/60"
        >{name.trim().charAt(0).toUpperCase()}</span
      >
    {/if}
    <span class="flex min-h-0 flex-1 flex-col gap-1 p-3">
      <span class="flex items-start gap-1.5">
        {#if leading}<span class="mt-0.5 shrink-0">{@render leading()}</span>{/if}
        <span
          class={cn(
            'line-clamp-2 text-sm leading-5 font-medium text-foreground',
            soldOut && 'text-muted-foreground',
          )}>{name}</span
        >
      </span>
      {#if detail}
        <span class="truncate text-xs text-muted-foreground">{detail}</span>
      {/if}
      <span class="mt-auto flex flex-wrap items-center gap-x-2 gap-y-1 pt-1">
        {#if soldOut}
          <span
            class="inline-flex h-6 items-center rounded-full bg-warning-soft px-2 text-xs font-medium text-warning-soft-foreground"
            >Sold out</span
          >
        {:else}
          <span class="text-sm font-semibold tabular-nums text-foreground">{price}</span>
        {/if}
        {#if badges}{@render badges()}{/if}
        {#if inCart > 0}<span class="sr-only">({inCart} on the bill)</span>{/if}
      </span>
    </span>
  </button>
  {#if inCart > 0}
    <span
      aria-hidden="true"
      class="pointer-events-none absolute -top-1.5 -left-1.5 flex h-6 min-w-6 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground tabular-nums shadow-xs"
      >{inCart}</span
    >
  {/if}
  {#if actions}
    <div class="absolute top-1 right-1">{@render actions()}</div>
  {/if}
</div>

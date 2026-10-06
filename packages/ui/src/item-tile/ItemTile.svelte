<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/registry';
  import { cn } from '../utils';

  /**
   * A sellable item on the till (pos-redesign-brief §5). The whole tile is
   * one button that adds the item; it is a discrete, tappable object, so it
   * is one of the few cards on the till.
   *
   * - `variant="photo"`: a 4:3 photo in a soft inner frame, then name and
   *   price (U02/U03). Without a photo the frame holds a Solar glyph
   *   (`fallbackIcon`), never a letter.
   * - `variant="row"`: a square thumbnail beside the name (tablet portrait).
   * - `variant="compact"`: text only, 96 px tall (menus with few photos).
   * - `inCart` shows the count on the bill as a pill inside the tile, with
   *   a ring around it; the pill pulses when the count changes.
   * - `soldOut` keeps the tile in place, greyed, with "Sold out" in text.
   *   It stays focusable so a manager can open its menu (`actions`).
   * - `price` is preformatted by the caller; the tile does no money maths.
   * - A long press (500 ms) calls `onlongpress` instead of adding.
   */
  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    name: string;
    price: string;
    /** A muted word after the price ("from", "Options", "Combo"). */
    qualifier?: string | null;
    qualifierIcon?: IconName | null;
    variant?: 'photo' | 'row' | 'compact';
    image?: string | null;
    fallbackIcon?: IconName;
    soldOut?: boolean;
    inCart?: number;
    /** Before the name (the veg / non-veg mark). */
    leading?: Snippet;
    /** A status badge on the price line ("Last 3 left"). */
    badge?: Snippet;
    /** A per-item menu, rendered beside the button (not inside it). */
    actions?: Snippet;
    onlongpress?: () => void;
    ref?: HTMLButtonElement | null;
  }

  let {
    name,
    price,
    qualifier = null,
    qualifierIcon = null,
    variant = 'photo',
    image = null,
    fallbackIcon = 'dish',
    soldOut = false,
    inCart = 0,
    leading,
    badge,
    actions,
    onlongpress,
    ref = $bindable(null),
    class: className,
    onclick,
    ...rest
  }: Props = $props();

  let timer: ReturnType<typeof setTimeout> | undefined;
  let longPressed = false;

  function down(event: PointerEvent) {
    if (!onlongpress || event.button !== 0) return;
    longPressed = false;
    timer = setTimeout(() => {
      longPressed = true;
      onlongpress?.();
    }, 500);
  }
  function up() {
    clearTimeout(timer);
  }
  function click(event: MouseEvent & { currentTarget: EventTarget & HTMLButtonElement }) {
    if (longPressed) {
      longPressed = false;
      event.preventDefault();
      return;
    }
    onclick?.(event);
  }
</script>

{#snippet pill()}
  {#if inCart > 0}
    {#key inCart}
      <span
        aria-hidden="true"
        class={cn(
          'pointer-events-none absolute z-10 flex h-7 min-w-7 animate-pop items-center justify-center rounded-full bg-primary px-2 text-sm font-semibold text-primary-foreground tabular-nums',
          variant === 'photo' ? 'top-3.5 right-3.5' : variant === 'row' ? 'top-1.5 left-1.5' : 'top-2 right-2',
        )}>{inCart}</span
      >
    {/key}
  {/if}
{/snippet}

{#snippet media(size: 'frame' | 'thumb')}
  <span
    class={cn(
      'relative block shrink-0 overflow-hidden bg-muted',
      size === 'frame' ? 'm-1.5 mb-0 aspect-[4/3] rounded-xl' : 'size-16 rounded-lg',
    )}
  >
    {#if image}
      <img
        src={image}
        alt=""
        loading="lazy"
        width={size === 'frame' ? 360 : 128}
        height={size === 'frame' ? 270 : 128}
        class={cn('size-full object-cover', soldOut && 'opacity-60 grayscale')}
      />
    {:else}
      <span class="flex size-full items-center justify-center text-muted-foreground/70">
        <Icon
          name={fallbackIcon}
          variant="duotone"
          size={24}
          class={size === 'frame' ? 'size-8' : ''}
        />
      </span>
    {/if}
    {#if soldOut && size === 'frame'}
      <span
        class="absolute bottom-2 left-2 rounded-full bg-background/90 px-2 py-0.5 text-xs font-medium text-foreground"
        >Sold out</span
      >
    {/if}
  </span>
{/snippet}

{#snippet priceLine()}
  <span class="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
    {#if soldOut && variant !== 'photo'}
      <span class="text-sm font-medium text-muted-foreground">Sold out</span>
    {:else}
      {#if qualifier === 'from'}<span class="text-xs text-muted-foreground">from</span>{/if}
      <span
        class={cn(
          'text-base leading-5 font-semibold tabular-nums',
          soldOut ? 'text-muted-foreground' : 'text-foreground',
        )}>{price}</span
      >
      {#if qualifier && qualifier !== 'from'}
        <span class="inline-flex items-center gap-1 text-xs text-muted-foreground">
          {#if qualifierIcon}<Icon name={qualifierIcon} size={16} />{/if}{qualifier}
        </span>
      {/if}
    {/if}
    {#if badge}{@render badge()}{/if}
  </span>
{/snippet}

<div
  class={cn('group/tile relative min-w-0', className)}
  data-sold-out={soldOut || undefined}
  data-variant={variant}
>
  <button
    bind:this={ref}
    type="button"
    aria-disabled={soldOut || undefined}
    class={cn(
      'flex h-full w-full cursor-pointer overflow-hidden border bg-card text-left select-none',
      'transition-[transform,background-color,box-shadow] duration-100',
      'hover:border-foreground/20 active:scale-[0.98] active:bg-accent motion-reduce:active:scale-100',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
      variant === 'photo' && 'flex-col rounded-2xl',
      variant === 'row' && 'min-h-22 items-center gap-3 rounded-2xl p-3',
      variant === 'compact' && 'min-h-24 flex-col justify-between gap-2 rounded-[14px] p-3',
      inCart > 0 && 'ring-2 ring-primary',
      soldOut && 'cursor-not-allowed bg-muted/40 hover:border-border active:scale-100 active:bg-muted/40',
    )}
    onpointerdown={down}
    onpointerup={up}
    onpointerleave={up}
    onpointercancel={up}
    oncontextmenu={(e) => onlongpress && e.preventDefault()}
    onclick={click}
    {...rest}
  >
    {#if variant === 'photo'}
      {@render media('frame')}
      <span class="flex min-h-0 flex-1 flex-col gap-1.5 p-3">
        <span class="flex items-start gap-1.5">
          {#if leading}<span class="mt-[3px] shrink-0">{@render leading()}</span>{/if}
          <span
            class={cn(
              'line-clamp-2 text-[0.9375rem] leading-5 font-semibold',
              soldOut ? 'text-muted-foreground' : 'text-foreground',
            )}>{name}</span
          >
        </span>
        <span class="mt-auto">{@render priceLine()}</span>
      </span>
    {:else if variant === 'row'}
      {@render media('thumb')}
      <span class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="flex items-start gap-1.5">
          {#if leading}<span class="mt-[3px] shrink-0">{@render leading()}</span>{/if}
          <span
            class={cn(
              'line-clamp-2 text-[0.9375rem] leading-5 font-semibold',
              soldOut ? 'text-muted-foreground' : 'text-foreground',
            )}>{name}</span
          >
        </span>
        {@render priceLine()}
      </span>
    {:else}
      <span class="flex items-start gap-1.5 pr-7">
        {#if leading}<span class="mt-[3px] shrink-0">{@render leading()}</span>{/if}
        <span
          class={cn(
            'line-clamp-2 text-[0.9375rem] leading-5 font-semibold',
            soldOut ? 'text-muted-foreground' : 'text-foreground',
          )}>{name}</span
        >
      </span>
      {@render priceLine()}
    {/if}
    {#if inCart > 0}<span class="sr-only">({inCart} on the order)</span>{/if}
  </button>
  {@render pill()}
  {#if actions}
    <div class={cn('absolute z-10', variant === 'photo' ? 'top-3 left-3' : 'right-1 bottom-1')}>
      {@render actions()}
    </div>
  {/if}
</div>

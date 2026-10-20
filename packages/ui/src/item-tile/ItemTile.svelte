<script lang="ts" module>
  /** A categorical tone (1–8) from the chart tokens, for the no-photo panel. */
  export type TileTone = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

  // Literal classes so Tailwind sees them; the chart tokens carry their own dark values.
  export const TILE_TONES: Readonly<Record<TileTone, string>> = {
    1: 'bg-chart-1/12 text-chart-1',
    2: 'bg-chart-2/14 text-chart-2',
    3: 'bg-chart-3/12 text-chart-3',
    4: 'bg-chart-4/12 text-chart-4',
    5: 'bg-chart-5/14 text-chart-5',
    6: 'bg-chart-6/12 text-chart-6',
    7: 'bg-chart-7/16 text-chart-7',
    8: 'bg-chart-8/12 text-chart-8',
  };
  const STRIPES: Readonly<Record<TileTone, string>> = {
    1: 'bg-chart-1',
    2: 'bg-chart-2',
    3: 'bg-chart-3',
    4: 'bg-chart-4',
    5: 'bg-chart-5',
    6: 'bg-chart-6',
    7: 'bg-chart-7',
    8: 'bg-chart-8',
  };
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { getLocale } from '@ocopus/i18n/runtime';
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import Img from '../image/Img.svelte';
  import { toImageSource, type ImageInput } from '../image/image-source';
  import type { IconName } from '../icons/registry';
  import { cn } from '../utils';

  /**
   * A sellable item on the till (pos-redesign-brief §5, U02/U03). The whole
   * tile is one button that adds the item: a raised card on the till's
   * canvas, one of the few cards on the till.
   *
   * - `variant="photo"`: a 4:3 photo edge to edge at the top, then name and
   *   price. Without a photo the area is a soft panel in the item's
   *   category tone (`tone`) with its Solar glyph, never a letter or a grey box.
   * - `variant="row"`: a square thumbnail beside the name (tablet portrait).
   * - `variant="compact"`: text only (menus with few photos), with a tone
   *   stripe so sections stay recognisable.
   * - `inCart` is a count badge on the photo corner and a soft primary ring;
   *   it pulses when the count changes.
   * - `soldOut` keeps the tile in place: a desaturated photo and a centred
   *   "Sold out" pill. It stays focusable for a manager's menu (`actions`).
   * - `price` is preformatted by the caller; the tile does no money maths.
   * - A long press (500 ms) calls `onlongpress` instead of adding.
   */
  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    name: string;
    price: string;
    /** A muted word around the price ("from", "Options", "Combo"). */
    qualifier?: string | null;
    qualifierIcon?: IconName | null;
    variant?: 'photo' | 'row' | 'compact';
    /** A URL, or a ready image (`imageRef(…, 'tile')`) with srcset and fallback. */
    image?: ImageInput;
    /** The first visible tiles load eagerly with high priority (brief §7.2). */
    imagePriority?: boolean;
    fallbackIcon?: IconName;
    tone?: TileTone;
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
    imagePriority = false,
    fallbackIcon = 'dish',
    tone = 1,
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

  // A postposition in Hindi and Marathi ("₹120 से"), a preposition in English.
  const fromAfter = $derived(getLocale() !== 'en');

  const hasImage = $derived(toImageSource(image) !== null);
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
          'pointer-events-none absolute z-10 flex h-7 min-w-7 animate-pop items-center justify-center rounded-full bg-primary px-2 text-sm font-semibold text-primary-foreground tabular-nums shadow-sm ring-2 ring-card',
          variant === 'photo'
            ? 'top-2.5 right-2.5'
            : variant === 'row'
              ? 'top-2 left-2'
              : 'top-2.5 right-2.5',
        )}>{inCart}</span
      >
    {/key}
  {/if}
{/snippet}

{#snippet media(size: 'frame' | 'thumb')}
  <span
    class={cn(
      'relative block shrink-0 overflow-hidden',
      size === 'frame' ? 'aspect-[4/3] w-full' : 'size-16 rounded-xl',
      !hasImage && TILE_TONES[tone],
    )}
  >
    <Img
      {image}
      loading={imagePriority ? 'eager' : 'lazy'}
      fetchpriority={imagePriority ? 'high' : undefined}
      width={size === 'frame' ? 240 : 64}
      height={size === 'frame' ? 180 : 64}
      class={cn('size-full object-cover', soldOut && 'opacity-55 grayscale')}
    >
      {#snippet fallback()}
        <span
          class={cn(
            'flex size-full items-center justify-center',
            TILE_TONES[tone],
            soldOut && 'opacity-40 grayscale',
          )}
        >
          <Icon
            name={fallbackIcon}
            variant="duotone"
            size={24}
            class={size === 'frame' ? 'size-10' : 'size-7'}
          />
        </span>
      {/snippet}
    </Img>
    {#if soldOut && size === 'frame'}
      <span class="absolute inset-0 flex items-center justify-center">
        <span
          class="rounded-full bg-background/90 px-3 py-1 text-xs font-semibold text-foreground shadow-xs backdrop-blur-sm"
          >{m.ui_item_sold_out()}</span
        >
      </span>
    {/if}
  </span>
{/snippet}

{#snippet nameLine()}
  <span class="flex items-start gap-1.5">
    {#if leading}<span class="mt-[3px] shrink-0">{@render leading()}</span>{/if}
    <span
      class={cn(
        variant === 'compact' ? 'line-clamp-3' : 'line-clamp-2',
        'text-[0.9375rem] leading-5 font-semibold break-words',
        soldOut ? 'text-muted-foreground' : 'text-foreground',
      )}>{name}</span
    >
  </span>
{/snippet}

{#snippet priceLine()}
  <span class="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
    {#if soldOut && variant !== 'photo'}
      <span class="text-sm font-medium text-muted-foreground">{m.ui_item_sold_out()}</span>
    {:else}
      <!-- "from ₹120" in English; Hindi and Marathi put it after: "₹120 से", "₹120 पासून". -->
      {#if qualifier === 'from' && !fromAfter}<span class="text-xs text-muted-foreground"
          >{m.ui_item_from()}</span
        >{/if}
      <span
        class={cn(
          'text-[1.0625rem] leading-6 font-bold tracking-tight tabular-nums',
          soldOut ? 'text-muted-foreground' : 'text-foreground',
        )}>{price}</span
      >
      {#if qualifier === 'from' && fromAfter}<span class="text-xs text-muted-foreground"
          >{m.ui_item_from()}</span
        >{/if}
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
      'flex h-full w-full cursor-pointer overflow-hidden bg-card text-left shadow-xs select-none',
      'ring-1 ring-border/60 transition-[transform,box-shadow,background-color] duration-150',
      'hover:shadow-sm active:scale-[0.98] motion-reduce:active:scale-100',
      'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
      variant === 'photo' && 'flex-col rounded-[1.25rem]',
      variant === 'row' && 'min-h-22 items-center gap-3 rounded-2xl p-3',
      variant === 'compact' &&
        'relative min-h-24 flex-col justify-between gap-2 rounded-2xl p-3.5 pl-4',
      inCart > 0 && 'ring-2 ring-primary/25',
      soldOut && 'cursor-not-allowed shadow-none hover:shadow-none active:scale-100',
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
      <span class="flex min-h-0 flex-1 flex-col gap-2 px-3.5 pt-3 pb-3.5">
        {@render nameLine()}
        <span class="mt-auto">{@render priceLine()}</span>
      </span>
    {:else if variant === 'row'}
      {@render media('thumb')}
      <span class="flex min-w-0 flex-1 flex-col gap-1">
        {@render nameLine()}
        {@render priceLine()}
      </span>
    {:else}
      <span
        aria-hidden="true"
        class={cn('absolute inset-y-3 left-0 w-1 rounded-r-full opacity-70', STRIPES[tone])}
      ></span>
      <!-- QA P3-2: room for the count pill only while it shows, and a third line on narrow tiles. -->
      <span class={cn(inCart > 0 && 'pr-9')}>{@render nameLine()}</span>
      {@render priceLine()}
    {/if}
    {#if inCart > 0}<span class="sr-only">{m.ui_item_in_cart({ count: inCart })}</span>{/if}
  </button>
  {@render pill()}
  {#if actions}
    <div
      class={cn('absolute z-10', variant === 'photo' ? 'top-2.5 left-2.5' : 'right-1.5 bottom-1.5')}
    >
      {@render actions()}
    </div>
  {/if}
</div>

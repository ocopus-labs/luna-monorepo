<script lang="ts" module>
  import { goto } from '$app/navigation';

  /** From this width the ordering page shows the cart as a rail beside the menu. */
  export const CART_RAIL_QUERY = '(min-width: 1024px)';

  /** Is the cart rail on screen (desktop)? Phones and tablets get the full-page cart. */
  export function cartRailShown(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(CART_RAIL_QUERY).matches
      : false;
  }

  /**
   * Open the cart from any business page (CX4): the full-page cart on phones
   * and tablets, the ordering page with its cart open on a wide screen.
   */
  export function openCart(paths: { cart: string; order: string }): void {
    void goto(cartRailShown() ? `${paths.order}?cart=1` : paths.cart);
  }

  /** A plain left click (not a new tab), for links that hand wide screens elsewhere. */
  export function plainClick(e: MouseEvent): boolean {
    return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { Button, cn } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The floating cart pill (consumer-pages-plan v2 §4.4, CX4): "View cart ·
   * 3 items" and the amount, pinned to the thumb zone on phones. It is a
   * link to the full-page cart (`/<slug>/cart`), so it works before the
   * page hydrates; on a wide screen `onWide` takes the tap instead (the
   * ordering page's rail or sheet). `dock` sits above it in the same stack
   * (the live-order pill). Hidden from 1024 px when `phoneOnly`.
   */
  interface Props {
    count: number;
    /** The amount shown on the right: the quote's total, else "₹540 + taxes". */
    amount: string;
    /** The full-page cart. */
    href: string;
    /** What to do instead on a wide screen (e.g. open the cart sheet). */
    onWide?: () => void;
    /** Replaces "View cart · 3 items" (e.g. "Closed · opens 11 am"). */
    label?: string;
    /** Only below 1024 px (the ordering page has a rail there). */
    phoneOnly?: boolean;
    dock?: Snippet;
    class?: string;
  }

  let { count, amount, href, onWide, label, phoneOnly = false, dock, class: className }: Props = $props();

  function onclick(e: MouseEvent) {
    if (!onWide || !plainClick(e)) return;
    if (!cartRailShown()) return;
    e.preventDefault();
    onWide();
  }
</script>

<div
  class={cn(
    'pointer-events-none fixed inset-x-0 bottom-0 z-30 flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] print:hidden',
    phoneOnly && 'lg:hidden',
    className,
  )}
>
  {@render dock?.()}
  {#if count > 0}
    <Button
      {href}
      {onclick}
      size="touch"
      data-testid="cart-pill"
      data-sveltekit-preload-data="tap"
      class="pointer-events-auto h-14 w-full max-w-md justify-between gap-4 rounded-full bg-foreground px-6 text-background shadow-lg hover:bg-foreground/90 dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/90"
    >
      <span class="truncate font-semibold">{label ?? m.store_view_cart({ count })}</span>
      <span class="shrink-0 tabular-nums">{amount}</span>
    </Button>
  {/if}
</div>

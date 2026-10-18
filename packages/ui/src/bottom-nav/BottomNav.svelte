<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface BottomNavItem {
    readonly href: string;
    readonly label: string;
    readonly icon?: IconName;
    readonly active?: boolean;
  }

  /** At most four slots, the last always "More" (`FND-FR-118`). */
  export const MAX_BOTTOM_NAV_ITEMS = 3;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * Mobile bottom navigation (design ref R05): a floating pill with up to
   * three items and a fourth "More" slot that opens the full nav sheet. Pass
   * the slots from the same capability-filtered list as the sidebar; extra
   * items are dropped, never squeezed in.
   */
  interface Props {
    items: readonly BottomNavItem[];
    label?: string;
    moreLabel?: string;
    /** True while the More sheet is open or the current page is only reachable from it. */
    moreActive?: boolean;
    moreExpanded?: boolean;
    onMore: () => void;
    moreRef?: HTMLButtonElement | null;
    class?: string;
  }

  let {
    items,
    label,
    moreLabel,
    moreActive = false,
    moreExpanded = false,
    onMore,
    moreRef = $bindable(null),
    class: className,
  }: Props = $props();

  const slots = $derived(items.slice(0, MAX_BOTTOM_NAV_ITEMS));

  const slotClass = [
    'flex min-h-14 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-full px-2',
    'text-xs font-medium text-muted-foreground transition-colors',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    'hover:text-foreground',
  ].join(' ');
  const activeClass = 'bg-primary text-primary-foreground hover:text-primary-foreground';
</script>

<nav
  aria-label={label ?? m.ui_bottom_nav_label()}
  class={cn(
    'fixed inset-x-0 bottom-0 z-40 px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:hidden',
    className,
  )}
>
  <ul
    class="mx-auto flex max-w-md items-stretch gap-1 rounded-full border bg-card/95 p-1.5 shadow-lg backdrop-blur"
  >
    {#each slots as item (item.href)}
      <li class="flex min-w-0 flex-1">
        <a
          href={item.href}
          aria-current={item.active ? 'page' : undefined}
          class={cn(slotClass, item.active && activeClass)}
        >
          {#if item.icon}<Icon name={item.icon} />{/if}
          <span class="max-w-full truncate">{item.label}</span>
        </a>
      </li>
    {/each}
    <li class="flex min-w-0 flex-1">
      <button
        bind:this={moreRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={moreExpanded}
        class={cn(slotClass, moreActive && activeClass)}
        onclick={onMore}
      >
        <Icon name="more" class="size-5" />
        <span>{moreLabel ?? m.common_more()}</span>
      </button>
    </li>
  </ul>
</nav>

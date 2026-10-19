<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface TillRailItem {
    id: string;
    label: string;
    icon: IconName;
    active?: boolean;
    /** A count shown on the icon (open orders). */
    badge?: number | null;
    /** The key that does the same ("F4"), for `aria-keyshortcuts` and the tooltip. */
    shortcut?: string;
    href?: string;
    onSelect?: () => void;
    disabled?: boolean;
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import Tooltip from '../tooltip/Tooltip.svelte';
  import { cn } from '../utils';
  import { m } from '@ocopus/i18n/messages';

  /**
   * The till's own 64 px icon rail (pos-redesign-brief §3.1, U03), on the
   * `sidebar` tokens: a brand mark, the till destinations, then the footer
   * items (shortcuts, the app menu). Each item is a 48 × 48 target with a
   * 24 px icon, an accessible name and a tooltip. The active item has a soft
   * primary tile.
   */
  interface Props {
    items: readonly TillRailItem[];
    footer?: readonly TillRailItem[];
    brand?: Snippet;
    label?: string;
    class?: string;
  }

  let { items, footer = [], brand, label, class: className }: Props = $props();
</script>

{#snippet entry(item: TillRailItem)}
  <Tooltip content={item.shortcut ? `${item.label} (${item.shortcut})` : item.label} side="right">
    {#snippet trigger(props)}
      <svelte:element
        this={item.href ? 'a' : 'button'}
        {...props}
        href={item.href}
        type={item.href ? undefined : 'button'}
        disabled={item.href ? undefined : item.disabled}
        aria-label={item.badge ? `${item.label}, ${item.badge}` : item.label}
        aria-current={item.active ? 'page' : undefined}
        aria-keyshortcuts={item.shortcut}
        onclick={item.onSelect}
        class={cn(
          'relative flex size-12 cursor-pointer items-center justify-center rounded-xl transition-colors',
          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
          'disabled:pointer-events-none disabled:opacity-40',
          item.active
            ? 'bg-primary/10 text-primary'
            : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground',
        )}
      >
        <Icon name={item.icon} variant={item.active ? 'duotone' : 'linear'} size={24} />
        {#if item.badge}
          <span
            aria-hidden="true"
            class="absolute top-1 right-1 flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-primary px-1 text-[0.6875rem] font-semibold text-primary-foreground tabular-nums"
            >{item.badge > 99 ? '99+' : item.badge}</span
          >
        {/if}
      </svelte:element>
    {/snippet}
  </Tooltip>
{/snippet}

<nav
  aria-label={label ?? m.ui_cc_till()}
  class={cn(
    'flex h-full w-16 shrink-0 flex-col items-center gap-2 border-r border-sidebar-border bg-sidebar py-3 text-sidebar-foreground',
    className,
  )}
>
  {#if brand}<div class="mb-2 flex size-12 items-center justify-center">{@render brand()}</div>{/if}
  <ul class="flex flex-col items-center gap-1">
    {#each items as item (item.id)}<li>{@render entry(item)}</li>{/each}
  </ul>
  <ul class="mt-auto flex flex-col items-center gap-1">
    {#each footer as item (item.id)}<li>{@render entry(item)}</li>{/each}
  </ul>
</nav>

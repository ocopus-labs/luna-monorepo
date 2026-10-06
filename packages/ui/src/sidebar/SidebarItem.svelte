<script lang="ts">
  import Lock from '@lucide/svelte/icons/lock';
  import type { Component } from 'svelte';
  import { cn } from '../utils';

  /**
   * One nav entry: a 44 px link with icon and label. `active` sets
   * `aria-current="page"`. `count` renders only when > 0 and only from a
   * server-provided count (`FND-FR-117`). `locked` marks a plan-gated item
   * shown to owners (§4.3): it links to the upgrade path.
   */
  interface Props {
    href: string;
    label: string;
    icon?: Component<{ class?: string }>;
    active?: boolean;
    count?: number | null;
    /** Screen-reader suffix for the count, e.g. "waiting". */
    countLabel?: string;
    locked?: boolean;
    lockedLabel?: string;
    onclick?: (event: MouseEvent) => void;
    class?: string;
  }

  let {
    href,
    label,
    icon: Icon,
    active = false,
    count = null,
    countLabel = 'pending',
    locked = false,
    lockedLabel = 'Upgrade required',
    onclick,
    class: className,
  }: Props = $props();
</script>

<li>
  <a
    {href}
    {onclick}
    aria-current={active ? 'page' : undefined}
    class={cn(
      'group/item flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors',
      'text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
      'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
      'aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground',
      className,
    )}
  >
    {#if Icon}
      <Icon
        class="size-5 shrink-0 text-muted-foreground group-hover/item:text-sidebar-accent-foreground group-aria-[current=page]/item:text-primary"
      />
    {/if}
    <span class="min-w-0 flex-1 truncate">{label}</span>
    {#if locked}
      <Lock class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span class="sr-only">({lockedLabel})</span>
    {:else if count && count > 0}
      <span
        class="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground tabular-nums"
      >
        {count > 99 ? '99+' : count}
        <span class="sr-only">{countLabel}</span>
      </span>
    {/if}
  </a>
</li>

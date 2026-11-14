<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { IconName } from '../icons/registry';
  import Icon from '../icons/Icon.svelte';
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
    icon?: IconName;
    active?: boolean;
    count?: number | null;
    /** Screen-reader suffix for the count, e.g. "waiting". */
    countLabel?: string;
    locked?: boolean;
    lockedLabel?: string;
    /** Another site: opens in a new tab with `rel="noopener noreferrer"` and says so. */
    external?: boolean;
    onclick?: (event: MouseEvent) => void;
    class?: string;
  }

  let {
    href,
    label,
    icon,
    active = false,
    count = null,
    countLabel,
    locked = false,
    lockedLabel,
    external = false,
    onclick,
    class: className,
  }: Props = $props();
</script>

<li>
  <a
    {href}
    {onclick}
    target={external ? '_blank' : undefined}
    rel={external ? 'noopener noreferrer' : undefined}
    aria-current={active ? 'page' : undefined}
    title={label}
    data-rail-item
    class={cn(
      'group/item flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium transition-colors',
      'text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
      'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
      'aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-sidebar-accent-foreground',
      className,
    )}
  >
    {#if icon}
      <Icon
        name={icon}
        class="size-5 shrink-0 text-muted-foreground group-hover/item:text-sidebar-accent-foreground group-aria-[current=page]/item:text-primary"
      />
    {/if}
    <span class="min-w-0 flex-1 truncate" data-rail-text>{label}</span>
    {#if external}
      <span class="contents" data-rail-hide
        ><Icon name="arrow-up-right" class="size-4 shrink-0 text-muted-foreground" /></span
      >
      <span class="sr-only">{m.ui_sidebar_new_tab()}</span>
    {/if}
    {#if locked}
      <span class="contents" data-rail-hide
        ><Icon name="lock" class="size-4 shrink-0 text-muted-foreground" /></span
      >
      <span class="sr-only">({lockedLabel ?? m.ui_sidebar_locked()})</span>
    {:else if count && count > 0}
      <span
        data-rail-text
        class="ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground tabular-nums"
      >
        {count > 99 ? '99+' : count}
        <span class="sr-only">{countLabel ?? m.ui_sidebar_pending()}</span>
      </span>
    {/if}
  </a>
</li>

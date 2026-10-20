<script lang="ts" module>
  export interface PageTab {
    href: string;
    label: string;
    /** A true figure from the server; omitted when unknown. */
    count?: number | null;
    /** `attention` draws the count as a warning chip (e.g. approvals waiting). */
    attention?: boolean;
    /** A word after the count ("6 free", "12 today"). */
    countLabel?: string;
    current?: boolean;
  }
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';

  /**
   * Route tabs (orders-kds-brief §3): one link per sub-page, the current one
   * underlined in the brand colour with `aria-current="page"`. Counts sit in
   * a chip next to the label; an `attention` count is a warning chip with a
   * dot, and the number is always there, so colour never carries it alone.
   * Scrolls sideways on a phone.
   */
  interface Props {
    tabs: readonly PageTab[];
    label: string;
    class?: string;
  }

  let { tabs, label, class: className }: Props = $props();
</script>

<nav aria-label={label} class={cn('-mb-px overflow-x-auto', className)}>
  <ul class="flex min-w-max gap-1">
    {#each tabs as tab (tab.href)}
      <li>
        <a
          href={tab.href}
          aria-current={tab.current ? 'page' : undefined}
          class={cn(
            'relative inline-flex h-12 items-center gap-2 rounded-t-md px-3 text-sm font-medium whitespace-nowrap',
            'text-muted-foreground transition-colors hover:text-foreground',
            'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
            'after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-transparent',
            tab.current && 'text-foreground after:bg-primary-ink',
          )}
        >
          {tab.label}
          {#if tab.count !== undefined && tab.count !== null}
            <span
              class={cn(
                'inline-flex h-5 min-w-5 items-center justify-center gap-1 rounded-full px-1.5 text-xs font-semibold tabular-nums',
                tab.attention && tab.count > 0
                  ? 'bg-warning-soft text-warning-soft-foreground'
                  : 'bg-muted text-muted-foreground',
              )}
            >
              {#if tab.attention && tab.count > 0}<span
                  class="size-1.5 rounded-full bg-current"
                  aria-hidden="true"
                ></span>{/if}
              {tab.count}{#if tab.countLabel}<span class="font-normal">&nbsp;{tab.countLabel}</span>{/if}<span
                class="sr-only">{tab.attention && tab.count > 0 ? ` ${m.ui_tab_waiting()}` : ''}</span
              >
            </span>
          {/if}
        </a>
      </li>
    {/each}
  </ul>
</nav>

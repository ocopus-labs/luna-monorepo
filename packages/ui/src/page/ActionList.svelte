<script lang="ts" module>
  import type { IconName } from '../icons/registry';

  export interface ActionItem {
    id: string;
    icon: IconName;
    /** What needs doing or what is true now, as a sentence ("48 products are out"). */
    title: string;
    /** Why or what's next ("No reorder levels set yet"). */
    detail?: string | null;
    /** `attention` items come first and carry a warning mark. */
    tone?: 'attention' | 'calm';
    href?: string | null;
    /** The verb under the sentence ("Set levels"); the whole row is the link. */
    action?: string | null;
  }
</script>

<script lang="ts">
  import Icon from '../icons/Icon.svelte';
  import { cn } from '../utils';

  /**
   * An overview's "needs you" list (UI-1 draft; from GST overview): things
   * to act on first, then calm status lines. Sentences, not label + zero
   * ("Nobody clocked in", not "On duty 0"). Each row is one link, 56 px
   * tall: the sentence takes the full width, the verb sits on its own line
   * under it, and only a chevron is on the right, so a narrow column never
   * squeezes the sentence into 3–4 lines. Rows the person can't act on have no
   * `href`.
   */
  interface Props {
    label: string;
    items: readonly ActionItem[];
    class?: string;
  }

  let { label, items, class: className }: Props = $props();
</script>

<ul aria-label={label} class={cn('flex flex-col divide-y', className)}>
  {#each items as item (item.id)}
    {@const attention = item.tone === 'attention'}
    <li>
      <svelte:element
        this={item.href ? 'a' : 'div'}
        href={item.href ?? undefined}
        class={cn(
          'group flex min-h-14 items-center gap-3 py-3',
          item.href &&
            '-mx-2 rounded-lg px-2 hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring',
        )}
      >
        <span
          class={cn(
            'flex size-9 shrink-0 items-center justify-center rounded-xl',
            attention
              ? 'bg-warning-soft text-warning-soft-foreground'
              : 'bg-muted text-muted-foreground',
          )}
        >
          <Icon name={item.icon} variant={attention ? 'duotone' : 'linear'} size={20} />
        </span>
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-sm leading-5 font-medium text-pretty text-foreground tabular-nums"
            >{item.title}</span
          >
          {#if item.detail}
            <span class="text-xs leading-4 text-pretty text-muted-foreground tabular-nums"
              >{item.detail}</span
            >
          {/if}
          {#if item.href && item.action}
            <span
              class={cn(
                'mt-1 text-[0.8125rem] leading-5 font-medium underline-offset-4 group-hover:underline',
                attention ? 'text-foreground' : 'text-muted-foreground',
              )}>{item.action}</span
            >
          {/if}
        </span>
        {#if item.href}
          <Icon name="chevron-right" size={16} class="shrink-0 text-muted-foreground" />
        {/if}
      </svelte:element>
    </li>
  {/each}
</ul>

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
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { cn } from '../utils';

  /**
   * An overview's "needs you" list (archetypes.md §1; from GST overview): things
   * to act on first, then calm status lines. Sentences, not label + zero
   * ("Nobody clocked in", not "On duty 0"). Each row is one link, 56 px
   * tall: the sentence takes the full width, the verb sits on its own line
   * under it, and only a chevron is on the right, so a narrow column never
   * squeezes the sentence into 3–4 lines. Rows the person can't act on have no
   * `href`.
   *
   * `loading` draws `skeleton` rows of the same height; with no items the
   * list is one calm `empty` sentence ("Nothing needs you right now").
   */
  interface Props {
    label: string;
    items: readonly ActionItem[];
    loading?: boolean;
    skeleton?: number;
    /** The sentence when nothing needs doing. */
    empty?: string | null;
    class?: string;
  }

  let {
    label,
    items,
    loading = false,
    skeleton = 3,
    empty = null,
    class: className,
  }: Props = $props();
</script>

{#if loading}
  <ul aria-label={label} aria-busy="true" class={cn('flex flex-col divide-y', className)}>
    {#each Array.from({ length: skeleton }, (_, i) => i) as i (i)}
      <li class="flex min-h-14 items-center gap-3 py-3" aria-hidden="true">
        <Skeleton class="size-9 rounded-xl" />
        <span class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-4/5" /><Skeleton class="h-3 w-1/2" />
        </span>
      </li>
    {/each}
  </ul>
{:else if items.length === 0 && empty}
  <p
    data-slot="action-list-empty"
    class={cn('flex min-h-14 items-center gap-3 py-3 text-sm text-muted-foreground', className)}
  >
    <span class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted">
      <Icon name="check" size={20} />
    </span>
    {empty}
  </p>
{:else}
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
{/if}

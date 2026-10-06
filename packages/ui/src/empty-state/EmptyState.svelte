<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/registry';
  import { cn } from '../utils';

  /**
   * A section with no rows (§6.1 `empty`). One purpose, one next action:
   * pass the primary action only when the caller may perform it (`can()`).
   * `align="start"` is the in-page teaching state: left-aligned on the page
   * surface with no box (design brief §5a); `center` suits a whole empty
   * page or a status screen.
   */
  interface Props {
    title: string;
    description?: string;
    icon?: IconName;
    /** Heading level inside the page outline. */
    level?: 2 | 3 | 4;
    align?: 'center' | 'start';
    actions?: Snippet;
    class?: string;
  }

  let {
    title,
    description,
    icon,
    level = 3,
    align = 'center',
    actions,
    class: className,
  }: Props = $props();

  const start = $derived(align === 'start');
</script>

<div
  data-align={align}
  class={cn(
    'flex flex-col gap-3',
    start
      ? 'items-start py-10 text-left'
      : 'items-center justify-center rounded-xl border border-dashed px-6 py-10 text-center',
    className,
  )}
>
  {#if icon}
    <div
      class={cn(
        'flex items-center justify-center bg-muted text-muted-foreground',
        start ? 'size-11 rounded-xl' : 'size-12 rounded-full',
      )}
    >
      <Icon name={icon} variant="duotone" size={24} />
    </div>
  {/if}
  <div class={cn('flex flex-col gap-1', start ? 'max-w-md' : 'max-w-sm')}>
    <svelte:element this={`h${level}`} class="text-base font-semibold text-foreground">
      {title}
    </svelte:element>
    {#if description}<p class="text-sm text-pretty text-muted-foreground">{description}</p>{/if}
  </div>
  {#if actions}
    <div class={cn('mt-1 flex flex-wrap gap-2', !start && 'justify-center')}>
      {@render actions()}
    </div>
  {/if}
</div>

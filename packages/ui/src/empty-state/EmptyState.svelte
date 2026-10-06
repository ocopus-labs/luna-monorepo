<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/registry';
  import { cn } from '../utils';

  /**
   * A section with no rows (§6.1 `empty`). One purpose, one next action:
   * pass the primary action only when the caller may perform it (`can()`).
   */
  interface Props {
    title: string;
    description?: string;
    icon?: IconName;
    /** Heading level inside the page outline. */
    level?: 2 | 3 | 4;
    actions?: Snippet;
    class?: string;
  }

  let { title, description, icon, level = 3, actions, class: className }: Props = $props();
</script>

<div
  class={cn(
    'flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center',
    className,
  )}
>
  {#if icon}
    <div
      class="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground"
    >
      <Icon name={icon} variant="duotone" size={24} />
    </div>
  {/if}
  <div class="flex max-w-sm flex-col gap-1">
    <svelte:element this={`h${level}`} class="text-base font-semibold text-foreground">
      {title}
    </svelte:element>
    {#if description}<p class="text-sm text-muted-foreground">{description}</p>{/if}
  </div>
  {#if actions}<div class="mt-1 flex flex-wrap justify-center gap-2">{@render actions()}</div>{/if}
</div>

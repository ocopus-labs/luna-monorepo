<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '@ocopus/ui';

  /**
   * An account page's title block (design brief §5b: 28–32 px titles,
   * -0.03em). The title takes focus after client navigation so screen
   * readers land on the new page.
   */
  interface Props {
    title: string;
    lead?: string;
    actions?: Snippet;
    class?: string;
  }

  let { title, lead, actions, class: className }: Props = $props();
</script>

<div class={cn('flex flex-wrap items-end justify-between gap-4 pb-8 sm:pb-10', className)}>
  <div class="flex max-w-2xl flex-col gap-1.5">
    <h1
      class="text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.03em] text-balance text-foreground sm:text-[2rem]"
    >
      {title}
    </h1>
    {#if lead}<p class="text-sm leading-6 text-pretty text-muted-foreground">{lead}</p>{/if}
  </div>
  {#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
</div>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * A keyboard key as text (`F10`, `Esc`). Purely visual: the action it
   * belongs to carries its own name, and `aria-keyshortcuts` on the control
   * is what assistive tech reads.
   */
  let { children, class: className }: { children: Snippet; class?: string } = $props();
</script>

<kbd
  class={cn(
    'inline-flex h-5 min-w-5 items-center justify-center rounded border border-b-2 bg-muted px-1',
    'font-sans text-[0.6875rem] leading-none font-medium text-muted-foreground',
    className,
  )}>{@render children()}</kbd
>

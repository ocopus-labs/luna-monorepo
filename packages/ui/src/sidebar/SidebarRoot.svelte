<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  /**
   * The desktop sidebar shell (design ref R01): header, a scrolling nav and a
   * footer (business switcher, R14). Hidden below `md`, where the bottom nav
   * and the "More" sheet take over (`FND-FR-118`).
   */
  interface Props {
    class?: string;
    header?: Snippet;
    footer?: Snippet;
    children?: Snippet;
  }

  let { class: className, header, footer, children }: Props = $props();
</script>

<aside
  class={cn(
    'sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:flex',
    className,
  )}
>
  {#if header}<div class="flex h-16 shrink-0 items-center gap-2 px-4">{@render header()}</div>{/if}
  <div class="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3">
    {@render children?.()}
  </div>
  {#if footer}
    <div class="shrink-0 border-t border-sidebar-border p-3">{@render footer()}</div>
  {/if}
</aside>

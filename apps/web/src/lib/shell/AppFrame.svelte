<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '@ocopus/ui';

  /**
   * The app frame (design brief §5b, refs R12/R16/R17): the page is a tinted
   * canvas and the app sits on it as an inset, rounded surface. Below `sm`
   * the surface goes edge to edge so phones don't lose width to the canvas.
   * Regions inside the frame are separated by hairlines, never boxed.
   */
  let { children, class: className }: { children: Snippet; class?: string } = $props();
</script>

<div class="min-h-dvh bg-canvas sm:p-3">
  <div
    class={cn(
      'flex min-h-dvh flex-col bg-background sm:min-h-[calc(100dvh-1.5rem)] sm:rounded-[1.25rem] sm:shadow-xs',
      className,
    )}
  >
    {@render children()}
  </div>
</div>

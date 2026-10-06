<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  interface Props {
    /** Heading level; pick the one that fits the page outline. */
    level?: 2 | 3 | 4;
    class?: string;
    children?: Snippet;
  }

  let { level = 3, class: className, children }: Props = $props();
</script>

<svelte:element this={`h${level}`} class={cn('text-base leading-6 font-semibold', className)}>
  {@render children?.()}
</svelte:element>

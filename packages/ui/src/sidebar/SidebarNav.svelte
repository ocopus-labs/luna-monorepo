<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  interface Props {
    /** Accessible name, e.g. "Main". */
    label: string;
    class?: string;
    children?: Snippet;
  }

  let { label, class: className, children }: Props = $props();
</script>

<nav aria-label={label} class={cn('flex flex-col gap-4', className)}>
  {@render children?.()}
</nav>

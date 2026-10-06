<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';
  import { getFieldContext } from './context';

  interface Props {
    class?: string;
    children?: Snippet;
  }

  let { class: className, children }: Props = $props();
  const field = getFieldContext();

  $effect(() => field?.registerDescription());
</script>

<p id={field?.descriptionId} class={cn('text-sm text-muted-foreground', className)}>
  {@render children?.()}
</p>

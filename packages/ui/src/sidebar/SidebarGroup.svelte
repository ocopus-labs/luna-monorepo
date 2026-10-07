<script lang="ts">
  import type { Snippet } from 'svelte';
  import { cn } from '../utils';

  interface Props {
    /** Group heading; omit for an unlabelled top group. */
    label?: string;
    class?: string;
    children?: Snippet;
  }

  let { label, class: className, children }: Props = $props();
  const id = $props.id();
</script>

<div class={cn('flex flex-col gap-1', className)}>
  {#if label}
    <h2
      {id}
      data-rail-text
      class="px-3 pt-1 pb-0.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"
    >
      {label}
    </h2>
  {/if}
  <ul class="flex flex-col gap-0.5" aria-labelledby={label ? id : undefined}>
    {@render children?.()}
  </ul>
</div>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';
  import { cn } from '../utils';

  let {
    class: className,
    children,
    ...rest
  }: HTMLAttributes<HTMLDivElement> & { children?: Snippet } = $props();
</script>

<div
  class={cn(
    'flex flex-col gap-5 rounded-xl border bg-card py-5 text-card-foreground shadow-xs',
    className,
  )}
  {...rest}
>
  {@render children?.()}
</div>

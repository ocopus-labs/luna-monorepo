<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLThAttributes } from 'svelte/elements';
  import { cn } from '../utils';

  interface Props extends Omit<HTMLThAttributes, 'children'> {
    /** Right-aligned, tabular figures (prices, counts). */
    numeric?: boolean;
    class?: string;
    children?: Snippet;
  }

  let { numeric = false, scope = 'col', class: className, children, ...rest }: Props = $props();
</script>

<th
  {scope}
  class={cn(
    'h-10 px-3 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground first:pl-0 last:pr-0',
    numeric && 'text-right tabular-nums',
    className,
  )}
  {...rest}
>
  {@render children?.()}
</th>

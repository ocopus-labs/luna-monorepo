<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLTdAttributes } from 'svelte/elements';
  import { cn } from '../utils';

  interface Props extends Omit<HTMLTdAttributes, 'children'> {
    /** Right-aligned, tabular figures (prices, counts). */
    numeric?: boolean;
    class?: string;
    children?: Snippet;
  }

  let { numeric = false, class: className, children, ...rest }: Props = $props();
</script>

<td
  class={cn(
    'h-14 px-3 py-2.5 align-middle text-foreground first:pl-0 last:pr-0',
    numeric && 'text-right whitespace-nowrap tabular-nums',
    className,
  )}
  {...rest}
>
  {@render children?.()}
</td>

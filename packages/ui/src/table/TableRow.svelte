<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';
  import { cn } from '../utils';
  import { getTableContext } from './context';

  /**
   * A table row. `interactive` rows join the table's row navigation (one tab
   * stop, arrow keys between rows, Enter opens `[data-row-primary]`).
   */
  interface Props extends Omit<HTMLAttributes<HTMLTableRowElement>, 'children'> {
    interactive?: boolean;
    selected?: boolean;
    class?: string;
    children: Snippet;
  }

  let {
    interactive = false,
    selected = false,
    class: className,
    children,
    ...rest
  }: Props = $props();

  const table = getTableContext();
  const navigable = $derived(interactive && !!table?.rowNavigation);
</script>

<tr
  data-row={interactive ? '' : undefined}
  data-selected={selected ? '' : undefined}
  tabindex={navigable ? -1 : undefined}
  class={cn(
    'border-b transition-colors',
    interactive && 'hover:bg-muted/40',
    'data-[selected]:bg-accent/50',
    navigable &&
      'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
    className,
  )}
  {...rest}
>
  {@render children()}
</tr>

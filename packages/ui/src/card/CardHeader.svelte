<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';
  import { cn } from '../utils';

  interface Props extends HTMLAttributes<HTMLDivElement> {
    /** Right-aligned actions (a menu, a link). */
    actions?: Snippet;
    children?: Snippet;
  }

  let { class: className, actions, children, ...rest }: Props = $props();
</script>

<div class={cn('flex items-start gap-3 px-5', className)} {...rest}>
  <div class="flex min-w-0 flex-1 flex-col gap-1">{@render children?.()}</div>
  {#if actions}<div class="flex shrink-0 items-center gap-2">{@render actions()}</div>{/if}
</div>

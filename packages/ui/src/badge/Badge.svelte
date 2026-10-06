<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLAttributes } from 'svelte/elements';
  import { cn } from '../utils';
  import { badgeVariants, type BadgeTone } from './variants';

  interface Props extends HTMLAttributes<HTMLSpanElement> {
    tone?: BadgeTone;
    children?: Snippet;
  }

  let { tone = 'neutral', class: className, children, ...rest }: Props = $props();
</script>

<span class={cn(badgeVariants({ tone }), className)} {...rest}>{@render children?.()}</span>

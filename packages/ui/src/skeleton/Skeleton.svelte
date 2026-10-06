<script lang="ts">
  import type { HTMLAttributes } from 'svelte/elements';
  import { cn } from '../utils';

  /**
   * A placeholder block. Compose skeletons that mirror the real layout (same
   * rows, same sizes) inside a section; the section itself carries the
   * loading announcement, so skeletons are hidden from assistive tech.
   */
  let { class: className, ...rest }: HTMLAttributes<HTMLDivElement> = $props();
</script>

<div
  aria-hidden="true"
  data-skeleton
  class={cn('rounded-md bg-muted motion-safe:animate-pulse', className)}
  {...rest}
></div>

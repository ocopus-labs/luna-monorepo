<script lang="ts">
  import Skeleton from '../skeleton/Skeleton.svelte';
  import { cn } from '../utils';

  /**
   * A list of rows while it loads (outlets, team, activity): a mark, two
   * lines and a trailing badge per row, hairlines between, the real row
   * height. Hidden from assistive tech: the surrounding section announces
   * loading.
   */
  interface Props {
    rows?: number;
    /** Rows without a mark or badge (activity, codes). */
    plain?: boolean;
    /** The row's mark: a business (square) or a person (round). */
    mark?: 'square' | 'round';
    class?: string;
  }

  let { rows = 4, plain = false, mark = 'square', class: className }: Props = $props();
  const range = $derived(Array.from({ length: rows }, (_, i) => i));
</script>

<ul
  data-slot="list-skeleton"
  class={cn('flex flex-col divide-y border-y', className)}
  aria-hidden="true"
>
  {#each range as i (i)}
    <li class="flex min-h-16 items-center gap-3 py-3">
      {#if !plain}<Skeleton
          class={mark === 'round' ? 'size-8 rounded-full' : 'size-8 rounded-lg'}
        />{/if}
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton class="h-4 w-40" />
        <Skeleton class="h-3 w-56 max-w-full" />
      </div>
      {#if !plain}<Skeleton class="h-6 w-24 rounded-full" />{/if}
    </li>
  {/each}
</ul>

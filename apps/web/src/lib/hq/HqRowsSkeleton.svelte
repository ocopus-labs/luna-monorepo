<script lang="ts">
  import { Skeleton } from '@ocopus/ui';

  /**
   * The shape of an HQ list while it loads (outlets, team, activity): a
   * mark, two lines and a trailing badge per row, hairlines between rows.
   * Hidden from assistive tech (SectionView announces loading).
   */
  interface Props {
    rows?: number;
    /** Rows without the round mark (activity). */
    plain?: boolean;
  }
  let { rows = 4, plain = false }: Props = $props();
  const range = $derived(Array.from({ length: rows }, (_, i) => i));
</script>

<ul class="flex flex-col divide-y border-y" aria-hidden="true">
  {#each range as i (i)}
    <li class="flex min-h-16 items-center gap-3 py-3">
      {#if !plain}<Skeleton class="size-9 rounded-full" />{/if}
      <div class="flex min-w-0 flex-1 flex-col gap-2">
        <Skeleton class="h-4 w-40" />
        <Skeleton class="h-3 w-56 max-w-full" />
      </div>
      <Skeleton class="h-6 w-24 rounded-full" />
    </li>
  {/each}
</ul>

<script lang="ts">
  import { Skeleton } from '@ocopus/ui';

  /** Field-shaped skeleton rows for a settings section while it loads. */
  interface Props {
    rows?: number;
    toggles?: boolean;
  }

  let { rows = 3, toggles = false }: Props = $props();
</script>

<div class="flex flex-col gap-5" aria-hidden="true">
  {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
    {#if toggles}
      <div class="flex items-center gap-6 border-b pb-4 last:border-b-0">
        <div class="flex flex-1 flex-col gap-2">
          <Skeleton class="h-4 w-36" /><Skeleton class="h-4 w-64 max-w-full" />
        </div>
        <Skeleton class="h-6 w-10 rounded-full" />
      </div>
    {:else}
      <div class="flex flex-col gap-2">
        <Skeleton class="h-4 w-28" /><Skeleton class="h-11 w-full max-w-md rounded-lg" />
      </div>
    {/if}
  {/each}
</div>

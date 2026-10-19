<script lang="ts">
  import { Skeleton } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';

  // Mirrors the editor: section label column beside its fields, hairlines between.
</script>

<div aria-busy="true">
  <span class="sr-only">{m.catalog_loading_item()}</span>
  {#each [3, 1, 2] as rows, s (s)}
    <div
      class="grid gap-x-12 gap-y-5 border-t py-8 first:border-t-0 first:pt-0 lg:grid-cols-[13.5rem_minmax(0,1fr)]"
    >
      <div class="flex flex-col gap-2">
        <Skeleton class="h-4 w-24" />
        <Skeleton class="h-3 w-40" />
      </div>
      <div class="flex flex-col gap-5">
        {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
          <div class="flex flex-col gap-2">
            <Skeleton class="h-3.5 w-20" />
            <Skeleton class="h-11 w-full rounded-lg" />
          </div>
        {/each}
      </div>
    </div>
  {/each}
</div>

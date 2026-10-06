<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Skeleton from './Skeleton.svelte';
  import Spinner from '../spinner/Spinner.svelte';

  const { Story } = defineMeta({ title: 'Feedback/Skeleton and Spinner', tags: ['autodocs'] });
</script>

<Story name="Structure-mirroring skeleton">
  {#snippet template()}
    <div role="status" aria-label="Loading orders" class="flex max-w-md flex-col gap-3">
      {#each [1, 2, 3] as row (row)}
        <div class="flex items-center gap-3">
          <Skeleton class="size-10 rounded-full" />
          <div class="flex flex-1 flex-col gap-2">
            <Skeleton class="h-4 w-1/2" />
            <Skeleton class="h-3 w-1/3" />
          </div>
          <Skeleton class="h-6 w-16 rounded-full" />
        </div>
      {/each}
    </div>
  {/snippet}
</Story>

<Story name="Spinner">
  {#snippet template()}
    <div class="flex items-center gap-4 text-2xl text-primary">
      <Spinner />
      <Spinner label="Syncing orders" />
    </div>
  {/snippet}
</Story>

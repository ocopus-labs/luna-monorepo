<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ReorderList from './ReorderList.svelte';

  const { Story } = defineMeta({ title: 'Data/ReorderList', tags: ['autodocs'] });
</script>

<script lang="ts">
  let categories = $state([
    { id: 'starters', name: 'Starters', count: 8 },
    { id: 'mains', name: 'Mains', count: 14 },
    { id: 'breads', name: 'Breads', count: 6 },
    { id: 'desserts', name: 'Desserts', count: 5 },
    { id: 'drinks', name: 'Drinks', count: 11 },
  ]);
</script>

<Story name="Categories">
  {#snippet template()}
    <div class="max-w-lg">
      <ReorderList
        items={categories}
        key={(c) => c.id}
        label={(c) => c.name}
        listLabel="Categories"
        onReorder={(next) => (categories = next)}
      >
        {#snippet row({ item, handle })}
          <div class="flex items-center gap-3 py-2">
            {@render handle()}
            <span class="flex-1 font-medium">{item.name}</span>
            <span class="text-sm text-muted-foreground tabular-nums">{item.count} items</span>
          </div>
        {/snippet}
      </ReorderList>
    </div>
  {/snippet}
</Story>

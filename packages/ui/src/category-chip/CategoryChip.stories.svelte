<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import CategoryChip from './CategoryChip.svelte';

  const { Story } = defineMeta({ title: 'Till/CategoryChip', tags: ['autodocs'] });
</script>

<Story name="Cards">
  {#snippet template()}
    <div class="flex gap-3 rounded-2xl bg-canvas p-4">
      <CategoryChip label="All" count={58} icon="columns" selected />
      <CategoryChip label="Mains" count={20} icon="dish" />
      <CategoryChip label="Hot drinks" count={16} icon="cup" />
      <CategoryChip label="Desserts" count={6} icon="dessert" />
    </div>
  {/snippet}
</Story>

<Story name="Pills (narrow screens)">
  {#snippet template()}
    <div class="flex gap-2 rounded-2xl bg-canvas p-4">
      <CategoryChip size="pill" label="All" count={58} icon="columns" selected />
      <CategoryChip size="pill" label="Mains" count={20} icon="dish" />
    </div>
  {/snippet}
</Story>

<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import VegMark from './VegMark.svelte';

  const { Story } = defineMeta({ title: 'Data/VegMark', component: VegMark, tags: ['autodocs'] });
</script>

<Story name="Marks">
  {#snippet template()}
    <div class="flex items-center gap-4 text-sm">
      <span class="flex items-center gap-1.5"><VegMark veg={true} />Paneer tikka</span>
      <span class="flex items-center gap-1.5"><VegMark veg={false} />Chicken tikka</span>
      <span class="flex items-center gap-1.5"><VegMark veg={null} />Water (not marked)</span>
    </div>
  {/snippet}
</Story>

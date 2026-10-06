<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Badge from '../badge/Badge.svelte';
  import ItemTile from './ItemTile.svelte';

  const { Story } = defineMeta({ title: 'Data/ItemTile', tags: ['autodocs'] });
</script>

{#snippet veg()}
  <span class="block size-3.5 rounded-sm border-2 border-success" aria-label="Vegetarian"></span>
{/snippet}

<Story name="POS grid">
  {#snippet template()}
    <div class="grid max-w-2xl grid-cols-2 gap-3 sm:grid-cols-4">
      <ItemTile name="Masala dosa" price="₹120.00" detail="Choose size" leading={veg} inCart={2} />
      <ItemTile name="Masala chai" price="₹40.00" leading={veg}>
        {#snippet badges()}<Badge>Instant</Badge>{/snippet}
      </ItemTile>
      <ItemTile name="Chicken 65" price="₹290.00" soldOut />
      <ItemTile
        name="Thali for two, with dessert of the day"
        price="₹1,240.00"
        detail="Combo · 6 items"
      >
        {#snippet badges()}<Badge tone="info">Combo</Badge>{/snippet}
      </ItemTile>
    </div>
  {/snippet}
</Story>

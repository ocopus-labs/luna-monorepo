<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import ItemTile from './ItemTile.svelte';

  const { Story } = defineMeta({ title: 'Till/ItemTile', tags: ['autodocs'] });
</script>

{#snippet veg()}
  <span class="block size-3.5 rounded-sm border-2 border-success" aria-label="Veg"></span>
{/snippet}

<Story name="Photo grid">
  {#snippet template()}
    <div class="grid max-w-3xl grid-cols-4 gap-4">
      <ItemTile
        name="Masala dosa"
        price="₹120.00"
        qualifier="Options"
        qualifierIcon="tune"
        image="https://images.unsplash.com/photo-1668236543090-82eba5ee5976?w=480"
        leading={veg}
        inCart={2}
      />
      <ItemTile name="Lime soda" price="₹90.00" fallbackIcon="cup" leading={veg} />
      <ItemTile name="Thali for two" price="₹480.00" qualifier="Combo" fallbackIcon="dish" />
      <ItemTile
        name="Filter coffee"
        price="₹50.00"
        soldOut
        image="https://images.unsplash.com/photo-1561336313-0bd5e0b27ec8?w=480"
      />
    </div>
  {/snippet}
</Story>

<Story name="Compact">
  {#snippet template()}
    <div class="grid max-w-3xl grid-cols-5 gap-3">
      <ItemTile variant="compact" name="Masala chai" price="₹40.00" leading={veg} inCart={1} />
      <ItemTile variant="compact" name="Paneer tikka" price="₹260.00" leading={veg} />
      <ItemTile variant="compact" name="Masala dosa" price="₹120.00" qualifier="from" />
      <ItemTile variant="compact" name="Chicken 65" price="₹290.00" soldOut />
    </div>
  {/snippet}
</Story>

<Story name="Row (tablet portrait)">
  {#snippet template()}
    <div class="grid max-w-md grid-cols-2 gap-3">
      <ItemTile
        variant="row"
        name="Masala dosa"
        price="₹120.00"
        qualifier="Options"
        leading={veg}
      />
      <ItemTile variant="row" name="Lime soda" price="₹90.00" fallbackIcon="cup" inCart={3} />
    </div>
  {/snippet}
</Story>

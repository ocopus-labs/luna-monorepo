<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import BrandIcon from './BrandIcon.svelte';
  import { BRAND_ICONS } from './brand';

  const { Story } = defineMeta({
    title: 'Icons/BrandIcon',
    component: BrandIcon,
    tags: ['autodocs'],
  });
</script>

<Story name="All marks">
  {#snippet template()}
    <div class="flex items-center gap-4 text-foreground">
      {#each BRAND_ICONS as name (name)}<BrandIcon {name} />{/each}
    </div>
    <div class="mt-4 flex items-center gap-4 text-muted-foreground">
      {#each BRAND_ICONS as name (name)}<BrandIcon {name} size={24} />{/each}
    </div>
  {/snippet}
</Story>

<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import StarRating from './StarRating.svelte';
  import Stars from './Stars.svelte';
  import ThumbsToggle from './ThumbsToggle.svelte';

  const { Story } = defineMeta({ title: 'Fields/Rating', tags: ['autodocs'] });
</script>

<Story name="Star rating">
  {#snippet template()}
    <StarRating aria-label="How was your visit?" value={4} />
  {/snippet}
</Story>

<Story name="Stars (read only)">
  {#snippet template()}
    <div class="flex flex-col gap-2">
      <Stars rating={5} />
      <Stars rating={3} />
      <Stars rating={1} size={20} />
    </div>
  {/snippet}
</Story>

<Story name="Thumbs">
  {#snippet template()}
    <div class="flex flex-col gap-3">
      <ThumbsToggle aria-label="Paneer tikka" />
      <ThumbsToggle aria-label="Masala chai" value="up" />
      <ThumbsToggle aria-label="Gulab jamun" value="down" />
    </div>
  {/snippet}
</Story>

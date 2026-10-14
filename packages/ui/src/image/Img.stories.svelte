<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import Img from './Img.svelte';

  const { Story } = defineMeta({ title: 'Data/Img', component: Img, tags: ['autodocs'] });

  const PIXEL =
    'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="4" height="3" fill="%23b45309"/></svg>';
</script>

<Story name="Image with srcset">
  {#snippet template()}
    <Img
      image={{ src: PIXEL, srcset: `${PIXEL} 1x, ${PIXEL} 2x`, width: 240, height: 180 }}
      class="h-[180px] w-[240px] rounded-xl object-cover"
    />
  {/snippet}
</Story>

<Story name="Broken: retries the original, then the placeholder">
  {#snippet template()}
    <div class="flex gap-4">
      <Img
        image={{ src: '/missing-transformed.webp', original: PIXEL, width: 64, height: 64 }}
        class="size-16 rounded-lg object-cover"
      />
      <Img image="/missing.webp" class="size-16 rounded-lg object-cover">
        {#snippet fallback()}
          <span
            class="flex size-16 items-center justify-center rounded-lg bg-muted text-lg font-medium text-muted-foreground"
            >P</span
          >
        {/snippet}
      </Img>
    </div>
  {/snippet}
</Story>

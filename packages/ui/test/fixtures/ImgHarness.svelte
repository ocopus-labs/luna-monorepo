<script lang="ts">
  import Img from '../../src/image/Img.svelte';
  import type { ImageInput } from '../../src/image/image-source';

  let {
    image,
    onfail,
  }: { image: ImageInput; onfail?: (src: string) => void } = $props();
</script>

<main>
  <Img {image} {onfail} data-testid="img" class="size-16">
    {#snippet fallback()}<span data-testid="placeholder">P</span>{/snippet}
  </Img>
</main>

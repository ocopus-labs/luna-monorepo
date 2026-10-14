<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLImgAttributes } from 'svelte/elements';
  import { toImageSource, type ImageInput } from './image-source';

  /**
   * An image with the read layer's delivery rules (read-layer-brief §7.2,
   * §7.5): `srcset` at 1x/2x, explicit `width`/`height`, async decoding,
   * `crossorigin="anonymous"` only for our own CORS-capable URLs, and a
   * fallback chain: a failed transformed URL retries the original once, then
   * renders `fallback` (the initial or category glyph placeholder).
   */
  interface Props extends Omit<HTMLImgAttributes, 'src' | 'srcset' | 'children' | 'crossorigin'> {
    image: ImageInput;
    alt?: string;
    /** Rendered when there is no image or it failed to load. */
    fallback?: Snippet;
    /** Told once the image (and its original) failed, for error counting. */
    onfail?: (src: string) => void;
  }

  let {
    image,
    alt = '',
    fallback,
    onfail,
    loading = 'lazy',
    decoding = 'async',
    width,
    height,
    ...rest
  }: Props = $props();

  const source = $derived(toImageSource(image));
  /** Per source: 0 = transformed, 1 = retrying the original, 2 = failed. */
  let stage = $state<{ key: string; step: 0 | 1 | 2 } | null>(null);
  const step = $derived(source && stage?.key === source.src ? stage.step : 0);
  const retry = $derived(
    step === 1 && source?.original && source.original !== source.src ? source.original : null,
  );

  function failed() {
    if (!source) return;
    if (step === 0 && source.original && source.original !== source.src) {
      stage = { key: source.src, step: 1 };
      return;
    }
    stage = { key: source.src, step: 2 };
    onfail?.(source.src);
  }
</script>

{#if source && step < 2}
  <img
    {...rest}
    src={retry ?? source.src}
    srcset={retry ? undefined : source.srcset}
    crossorigin={source.cacheable ? 'anonymous' : undefined}
    width={width ?? source.width}
    height={height ?? source.height}
    {alt}
    {loading}
    {decoding}
    onerror={failed}
  />
{:else if fallback}
  {@render fallback()}
{/if}

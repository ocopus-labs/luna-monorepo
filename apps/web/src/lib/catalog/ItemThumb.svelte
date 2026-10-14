<script lang="ts">
  import { cn, Img } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';

  /**
   * An item's photo at list size (the `thumb` preset, read-layer-brief
   * §7.2), or its initial on a quiet tile when there is none (or it fails to
   * load). Decorative: the row's name says what it is.
   */
  interface Props {
    name: string;
    src: string | null;
    class?: string;
  }

  let { name, src, class: className }: Props = $props();
  const image = $derived(cloudImage(src, 'thumb'));
  const initial = $derived(name.trim().charAt(0).toUpperCase() || '·');
</script>

<span
  class={cn(
    'flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted text-sm font-medium text-muted-foreground',
    className,
  )}
  aria-hidden="true"
>
  <Img {image} class="size-full object-cover">
    {#snippet fallback()}{initial}{/snippet}
  </Img>
</span>

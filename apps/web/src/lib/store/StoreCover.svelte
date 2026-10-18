<script lang="ts">
  import { cn } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';

  /**
   * The guest page cover (guest-customization-plan §4.7, §7.1): one photo,
   * art-directed into a 2:1 crop on phones and a 4:1 band from 1024 px, in a
   * fixed-ratio box (no layout shift) on the `muted` surface while it loads.
   * On the online store it is the likely LCP image, so it loads eagerly at
   * high priority; elsewhere it is lazy. If our cloud refuses a crop (a
   * preset not allow-listed yet), the original upload is shown instead,
   * cropped by the box.
   */
  interface Props {
    url: string;
    /** Empty = decorative (`alt=""`). */
    alt: string;
    priority?: boolean;
    class?: string;
  }

  let { url, alt, priority = false, class: className }: Props = $props();

  const narrow = $derived(cloudImage(url, 'cover'));
  const wide = $derived(cloudImage(url, 'coverWide'));
  /** 0 = the crops, 1 = the original upload, 2 = nothing (the box stays muted). */
  let step = $state<{ url: string; n: 0 | 1 | 2 } | null>(null);
  const at = $derived(step?.url === url ? step.n : 0);
  const crops = $derived(at === 0 && !!narrow?.cacheable && !!wide?.cacheable);
</script>

<div
  class={cn('relative aspect-[2/1] overflow-hidden rounded-[1.75rem] bg-muted lg:aspect-[4/1]', className)}
>
  {#if crops && narrow && wide}
    <picture>
      <source media="(min-width: 64rem)" srcset={wide.srcset ?? wide.src} width={wide.width} height={wide.height} />
      <img
        src={narrow.src}
        srcset={narrow.srcset}
        width={narrow.width}
        height={narrow.height}
        {alt}
        crossorigin="anonymous"
        loading={priority ? 'eager' : 'lazy'}
        fetchpriority={priority ? 'high' : 'auto'}
        decoding={priority ? 'sync' : 'async'}
        class="absolute inset-0 size-full object-cover"
        onerror={() => (step = { url, n: 1 })}
      />
    </picture>
  {:else if at < 2}
    <img
      src={url}
      {alt}
      width={narrow?.width ?? 720}
      height={narrow?.height ?? 360}
      loading={priority ? 'eager' : 'lazy'}
      fetchpriority={priority ? 'high' : 'auto'}
      decoding="async"
      class="absolute inset-0 size-full object-cover"
      onerror={() => (step = { url, n: 2 })}
    />
  {/if}
</div>

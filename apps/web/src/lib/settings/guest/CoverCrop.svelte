<script lang="ts">
  import { cn } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';

  /**
   * One crop of the guest page cover as guests get it (GC3): the `cover`
   * (2:1, phones) or `coverWide` (4:1, from 1024 px) preset, both cropped by
   * our cloud with `g_auto`. Like the guest page's `StoreCover`, a refused
   * crop (preset not allow-listed yet) falls back to the original upload,
   * cropped by the box.
   */
  interface Props {
    url: string;
    preset: 'cover' | 'coverWide';
    class?: string;
  }

  let { url, preset, class: className }: Props = $props();

  const ref = $derived(cloudImage(url, preset));
  let failed = $state<{ url: string; n: 1 | 2 } | null>(null);
  const step = $derived(failed?.url === url ? failed.n : 0);
</script>

<div
  class={cn(
    'relative overflow-hidden rounded-xl bg-muted',
    preset === 'cover' ? 'aspect-[2/1]' : 'aspect-[4/1]',
    className,
  )}
>
  {#if step === 0 && ref}
    <img
      src={ref.src}
      srcset={ref.srcset}
      width={ref.width}
      height={ref.height}
      alt=""
      decoding="async"
      class="absolute inset-0 size-full object-cover"
      onerror={() => (failed = { url, n: 1 })}
    />
  {:else if step < 2}
    <img
      src={url}
      alt=""
      decoding="async"
      class="absolute inset-0 size-full object-cover"
      onerror={() => (failed = { url, n: 2 })}
    />
  {/if}
</div>

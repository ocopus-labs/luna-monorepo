<script lang="ts">
  import { Img, cn } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import { initialOf } from './order-words';

  /**
   * A business's mark in the hub and account rows (CX3): its logo on a muted
   * square, else its first letter. Decorative: the row says the name.
   */
  let { name, logo, class: className }: { name: string; logo: string | null; class?: string } = $props();
</script>

<span
  class={cn(
    'flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-muted text-lg font-semibold text-muted-foreground',
    className,
  )}
  aria-hidden="true"
>
  {#if logo}
    <Img image={cloudImage(logo, 'logo')} class="size-full object-cover">
      {#snippet fallback()}{initialOf(name)}{/snippet}
    </Img>
  {:else}
    {initialOf(name)}
  {/if}
</span>

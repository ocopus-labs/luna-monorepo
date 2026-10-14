<script lang="ts">
  import { cn, Img } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';

  /**
   * The business's own mark: its logo when it has one, otherwise its initial
   * on the business palette. The tenant shell shows this, not the product
   * wordmark, so a business sees its own brand; account, admin, till and
   * print surfaces reuse it wherever a business is named and there is room.
   */
  interface Props {
    name: string;
    logo?: string | null;
    size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
    /** The business palette: the initial wears it as a small swatch. */
    palette?: string | null;
    class?: string;
  }

  let {
    name,
    logo = null,
    size = 'md',
    palette = null,
    class: className = '',
  }: Props = $props();
  // The `logo` preset (padded, never cropped; read-layer-brief §7.2).
  const image = $derived(cloudImage(logo, 'logo'));
  const box = $derived(
    {
      xs: 'size-6 rounded-md text-xs',
      sm: 'size-8 rounded-lg text-sm',
      md: 'size-9 rounded-lg text-sm',
      lg: 'size-12 rounded-xl text-lg',
      xl: 'size-16 rounded-2xl text-2xl',
    }[size],
  );
</script>

<Img
  {image}
  aria-hidden="true"
  loading="eager"
  class={cn('shrink-0 border border-border bg-background object-cover', box, className)}
>
  {#snippet fallback()}
    <span
      data-palette={palette ?? undefined}
      class={cn(
        'flex shrink-0 items-center justify-center font-semibold',
        palette ? 'bg-accent-panel text-accent-panel-foreground' : 'bg-primary text-primary-foreground',
        box,
        className,
      )}
      aria-hidden="true">{name.charAt(0).toUpperCase()}</span
    >
  {/snippet}
</Img>

<script lang="ts">
  import { onMount } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import Icon from '../icons/Icon.svelte';
  import MapPin from './MapPin.svelte';
  import { STATIC_MIN_ZOOM, pageIsDark, publicToken, staticMapUrl, type LatLng } from './config';

  /**
   * A cheap map preview (MAP-2): one Static Images request, no map load. The
   * image's alt text is the address. Never drawn below `STATIC_MIN_ZOOM` (the
   * classic static styles can't take India's worldview, so no national
   * boundary may be in frame): a quiet placeholder with the address instead.
   * Offline, or if the image fails, the same placeholder.
   */
  interface Props {
    token: string;
    center: LatLng;
    /** At least 12; lower draws the placeholder. */
    zoom?: number;
    /** The address the preview shows: the image's alt text. */
    address: string;
    /** Draw our pin over the centre. */
    pin?: boolean;
    class?: string;
  }

  let { token, center, zoom = 16, address, pin = true, class: className }: Props = $props();

  let width = $state(0);
  let height = $state(0);
  let dark = $state(false);
  let broken = $state(false);
  const pk = $derived(publicToken(token));
  const tooWide = $derived(zoom < STATIC_MIN_ZOOM);
  // The image is fetched at the box's exact size (so the attribution is never
  // cropped), but only once a resize settles: one request, not one per pixel.
  let size = $state({ w: 0, h: 0 });
  $effect(() => {
    const next = { w: Math.round(width), h: Math.round(height) };
    if (next.w === size.w && next.h === size.h) return;
    if (!size.w || !size.h) return void (size = next);
    const t = setTimeout(() => (size = next), 400);
    return () => clearTimeout(t);
  });
  const src = $derived(
    pk && size.w > 0 && size.h > 0
      ? staticMapUrl({ token: pk, center, zoom, width: size.w, height: size.h, dark })
      : null,
  );
  const alt = $derived(address ? m.ui_static_map_alt({ address }) : m.ui_static_map_alt_none());

  onMount(() => {
    dark = pageIsDark();
    const watch = new MutationObserver(() => (dark = pageIsDark()));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => watch.disconnect();
  });

  $effect(() => {
    void src;
    broken = false;
  });
</script>

<div
  bind:clientWidth={width}
  bind:clientHeight={height}
  class={cn('relative isolate overflow-hidden bg-muted', className)}
  data-static-map
>
  {#if src && !broken && !tooWide}
    <img
      {src}
      {alt}
      loading="lazy"
      decoding="async"
      class="absolute inset-0 size-full object-cover"
      onerror={() => (broken = true)}
    />
    {#if pin}
      <div
        class="pointer-events-none absolute inset-0 flex items-center justify-center"
        aria-hidden="true"
      >
        <MapPin class="-mt-10" />
      </div>
    {/if}
  {:else}
    <div
      class="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center"
      role="img"
      aria-label={alt}
    >
      <Icon name="map-point" size={24} class="text-muted-foreground" />
      {#if address}<p class="line-clamp-2 text-sm text-muted-foreground" aria-hidden="true">
          {address}
        </p>{/if}
    </div>
  {/if}
</div>

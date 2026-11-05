<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { Skeleton, cn } from '@ocopus/ui';
  import { StaticMap } from '@ocopus/ui/maps';
  import { mapboxSetup } from '$lib/maps/provider';

  /**
   * The outlet on a guest page (MAP-3): with Mapbox, one Static Images
   * picture of the pin (no map load; zoom 16, never below 12; the image is
   * `loading="lazy"`, so it is fetched only near view). Without a token,
   * the read-only Leaflet map as before, its chunk and tiles loaded only
   * once the box scrolls near view. Mapbox gets the pin only: the static
   * request carries the centre, zoom and size, never the business or guest.
   */
  interface Props {
    point: { lat: number; lng: number };
    /** The business's public name (the map's label). */
    name: string;
    /** The address the picture shows (its alt text). */
    address: string | null;
    class?: string;
  }
  let { point, name, address, class: className = 'h-44' }: Props = $props();

  const mapbox = mapboxSetup();

  let box = $state<HTMLDivElement | null>(null);
  let Picker = $state<typeof import('./LocationPicker.svelte').default | null>(null);
  $effect(() => {
    if (mapbox || !box || Picker) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          void import('./LocationPicker.svelte').then((mod) => (Picker = mod.default));
        }
      },
      { rootMargin: '200px' },
    );
    io.observe(box);
    return () => io.disconnect();
  });
</script>

<div
  bind:this={box}
  class={cn('overflow-hidden rounded-2xl border border-border bg-muted', className)}
  data-testid="store-location-map"
>
  {#if mapbox}
    <StaticMap
      token={mapbox.token}
      center={point}
      zoom={16}
      address={address ?? name}
      class="size-full"
    />
  {:else if Picker}
    <Picker
      value={point}
      onChange={() => {}}
      readonly
      class={className}
      label={m.store_info_map({ name })}
    />
  {:else}
    <Skeleton class="h-full w-full rounded-none" />
  {/if}
</div>

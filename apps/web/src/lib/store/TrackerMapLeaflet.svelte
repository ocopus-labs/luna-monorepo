<script lang="ts">
  import { onMount } from 'svelte';
  import type * as Leaflet from 'leaflet';
  import { m } from '@ocopus/i18n/messages';
  import { Skeleton, cn } from '@ocopus/ui';
  import { addTiles, loadLeaflet, outletIcon } from '$lib/delivery/leaflet';

  /**
   * The delivery tracker's map (plan §6.1, U01): the drop area as a soft
   * circle (the API sends it rounded to ~110 m, never the exact pin), the
   * outlet when the owner shows it, and the rider's dot only while the API
   * sends one (on the way, fresh). Read-only; the status sheet carries every
   * fact in words, so the map is never the only carrier. Rider moves glide,
   * or jump with reduced motion.
   */
  interface LatLng {
    lat: number;
    lng: number;
  }

  interface Props {
    area: LatLng;
    outlet?: LatLng | null;
    rider?: LatLng | null;
    class?: string;
  }

  let { area, outlet = null, rider = null, class: className = '' }: Props = $props();

  let el = $state<HTMLDivElement | null>(null);
  let L: typeof Leaflet | undefined;
  let map: Leaflet.Map | undefined;
  let riderMarker: Leaflet.Marker | undefined;
  let loading = $state(true);
  let tilesFailed = $state(false);

  const reduced = () =>
    typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function riderIcon(lib: typeof Leaflet): Leaflet.DivIcon {
    const label = m.store_track_rider_here().replace(/"/g, '&quot;');
    return lib.divIcon({
      className: '',
      html: `<span role="img" aria-label="${label}" class="relative flex size-7 items-center justify-center"><span class="absolute inset-0 rounded-full bg-primary/30 motion-safe:animate-ping"></span><span class="relative size-4 rounded-full border-[3px] border-background bg-primary shadow-md"></span></span>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
  }

  function fit() {
    if (!map || !L) return;
    const pts: LatLng[] = [area, ...(outlet ? [outlet] : []), ...(rider ? [rider] : [])];
    if (pts.length === 1) {
      map.setView(area, 15, { animate: false });
      return;
    }
    map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng] as [number, number])), {
      padding: [48, 48],
      maxZoom: 16,
      animate: false,
    });
  }

  onMount(() => {
    let cancelled = false;
    void (async () => {
      const lib = await loadLeaflet();
      if (cancelled || !el) return;
      L = lib;
      map = lib.map(el, {
        zoomControl: false,
        dragging: true,
        scrollWheelZoom: false,
        keyboard: false,
        attributionControl: true,
      });
      addTiles(lib, map, () => (tilesFailed = true));
      lib
        .circle(area, {
          radius: 140,
          className: 'stroke-primary fill-primary',
          weight: 2,
          fillOpacity: 0.15,
          interactive: false,
        })
        .addTo(map);
      if (outlet) {
        lib.marker(outlet, { icon: outletIcon(lib, m.store_map_outlet()), keyboard: false, interactive: false }).addTo(map);
      }
      fit();
      loading = false;
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  });

  // The rider's dot: added, moved (gliding) or removed as the API says.
  $effect(() => {
    const at = rider;
    // Read `loading` first: it is what re-runs this once the map exists.
    const ready = !loading;
    if (!ready || !map || !L) return;
    if (!at) {
      riderMarker?.remove();
      riderMarker = undefined;
      return;
    }
    if (!riderMarker) {
      riderMarker = L.marker(at, { icon: riderIcon(L), keyboard: false, interactive: false, zIndexOffset: 1000 }).addTo(map);
      fit();
      return;
    }
    riderMarker.setLatLng(at);
    if (!map.getBounds().pad(-0.1).contains(at)) {
      if (reduced()) map.panTo(at, { animate: false });
      else map.panTo(at, { duration: 0.2 });
    }
  });
</script>

<div class={cn('relative isolate overflow-hidden bg-muted', className)}>
  <div bind:this={el} class="size-full" role="region" aria-label={m.store_track_map_label()}></div>
  {#if loading}
    <div class="absolute inset-0 z-[500]">
      <Skeleton class="size-full rounded-none" />
    </div>
  {/if}
  {#if tilesFailed}
    <p class="absolute inset-x-3 top-3 z-[500] rounded-xl bg-background/95 px-3 py-2 text-sm text-muted-foreground shadow-sm">
      {m.store_location_tiles_failed()}
    </p>
  {/if}
</div>

<script lang="ts">
  import { onMount } from 'svelte';
  import type { Map as LeafletMap } from 'leaflet';
  import { m } from '@ocopus/i18n/messages';
  import { Skeleton, cn } from '@ocopus/ui';
  import { addTiles, loadLeaflet, outletIcon } from '$lib/delivery/leaflet';

  /**
   * Pin-first address capture (plan §4.8): the guest moves the map under a
   * fixed centre pin; the map's centre is the drop point. Leaflet and its
   * tiles load only when this mounts. Arrow keys pan the focused map (and so
   * move the point); with reduced motion every move is a jump. The outlet
   * shows as a quiet store marker when known.
   */
  interface LatLng {
    lat: number;
    lng: number;
  }

  interface Props {
    /** Where the map starts (and where it jumps when this changes from outside). */
    center: LatLng;
    /** Start zoomed in (a real pin) or out (just the outlet's city). */
    precise?: boolean;
    /** The zoom when not `precise` (13: the outlet's area; 4–5: the country). */
    wideZoom?: number;
    outlet?: LatLng | null;
    /** The centre after each move (pan, zoom, keys). */
    onMove: (at: LatLng) => void;
    class?: string;
  }

  let { center, precise = true, wideZoom = 13, outlet = null, onMove, class: className = '' }: Props = $props();

  let el = $state<HTMLDivElement | null>(null);
  let map: LeafletMap | undefined;
  let loading = $state(true);
  let tilesFailed = $state(false);
  let moving = $state(false);
  /** The last centre we reported or were given, so an outside change re-centres once. */
  let known: LatLng | null = null;

  const reduced = () =>
    typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const round = (at: LatLng): LatLng => ({
    lat: Math.round(at.lat * 1e6) / 1e6,
    lng: Math.round(at.lng * 1e6) / 1e6,
  });
  const same = (a: LatLng | null, b: LatLng) =>
    !!a && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;

  onMount(() => {
    let cancelled = false;
    void (async () => {
      const L = await loadLeaflet();
      if (cancelled || !el) return;
      map = L.map(el, {
        zoomControl: true,
        scrollWheelZoom: 'center',
        touchZoom: 'center',
        doubleClickZoom: 'center',
        keyboard: true,
        keyboardPanDelta: 60,
        attributionControl: true,
      }).setView(center, precise ? 17 : wideZoom);
      known = round(center);
      addTiles(L, map, () => (tilesFailed = true));
      if (outlet) {
        L.marker(outlet, { icon: outletIcon(L, m.store_map_outlet()), keyboard: false, interactive: false }).addTo(map);
      }
      map.on('movestart', () => (moving = true));
      map.on('moveend', () => {
        moving = false;
        const at = round(map!.getCenter());
        if (same(known, at)) return;
        known = at;
        onMove(at);
      });
      loading = false;
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  });

  // A new centre from outside (a saved address, "Use my location"): jump there.
  $effect(() => {
    const at = center;
    const ready = !loading;
    if (!ready || !map || same(known, at)) return;
    known = round(at);
    if (reduced()) map.setView(at, Math.max(map.getZoom(), 17), { animate: false });
    else map.flyTo(at, Math.max(map.getZoom(), 17), { duration: 0.2 });
  });
</script>

<div class={cn('relative isolate overflow-hidden bg-muted', className)}>
  <!-- An application region: the map owns pointer input; arrow keys pan it. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
  <div
    bind:this={el}
    class="size-full"
    role="application"
    aria-label={m.store_map_pin_help()}
    tabindex="0"
  ></div>
  <!-- The fixed centre pin: it lifts while the map moves. -->
  <div class="pointer-events-none absolute inset-0 z-[500] flex items-center justify-center" aria-hidden="true">
    <span
      class={cn(
        'relative -mt-10 block size-10 transition-transform duration-150 motion-reduce:transition-none',
        moving && '-translate-y-2',
      )}
    >
      <span class="absolute inset-0 rotate-45 rounded-full rounded-br-none border-[3px] border-background bg-primary shadow-lg"></span>
      <span class="absolute inset-[12px] rounded-full bg-background"></span>
    </span>
    <span
      class={cn(
        'absolute size-2 rounded-full bg-foreground/40 transition-transform duration-150 motion-reduce:transition-none',
        moving ? 'scale-150' : 'scale-100',
      )}
    ></span>
  </div>
  {#if loading}
    <div class="absolute inset-0 z-[501]">
      <Skeleton class="size-full rounded-none" />
      <span class="sr-only">{m.store_location_loading()}</span>
    </div>
  {/if}
  {#if tilesFailed}
    <p class="absolute inset-x-3 bottom-3 z-[502] rounded-xl bg-background/95 px-3 py-2 text-sm text-muted-foreground shadow-sm">
      {m.store_location_tiles_failed()}
    </p>
  {/if}
</div>

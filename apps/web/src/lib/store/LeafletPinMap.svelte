<script lang="ts">
  import { onMount } from 'svelte';
  import type { Map as LeafletMap, Marker } from 'leaflet';
  import { Spinner } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { INDIA } from '$lib/delivery/leaflet';
  import { leafletTiles } from '$lib/maps/provider';

  /**
   * `LocationPicker`'s Leaflet map (the no-token path and every caller not
   * yet on Mapbox): loaded only when this mounts, a draggable pin, tap to
   * drop it. The pin follows `value`; the picker owns the arrow-key nudge.
   */
  interface LatLng {
    lat: number;
    lng: number;
  }

  interface Props {
    value: LatLng | null;
    onPick: (at: LatLng) => void;
    readonly: boolean;
    class: string;
    /** The map region's accessible name. */
    label: string;
    hint: string;
    onTilesFailed: () => void;
  }

  let { value, onPick, readonly, class: className, label, hint, onTilesFailed }: Props = $props();

  let el = $state<HTMLDivElement | null>(null);
  let map: LeafletMap | undefined;
  let marker: Marker | undefined;
  let loading = $state(true);
  let addMarker: ((at: LatLng) => void) | undefined;

  onMount(() => {
    let cancelled = false;
    void (async () => {
      const [{ default: L }] = await Promise.all([
        import('leaflet'),
        import('leaflet/dist/leaflet.css'),
      ]);
      if (cancelled || !el) return;
      const tiles = leafletTiles();
      const start = value ?? INDIA;
      map = L.map(el, {
        zoomControl: !readonly,
        dragging: true,
        scrollWheelZoom: false,
        keyboard: false,
        attributionControl: true,
      }).setView(start, value ? 16 : 5);
      let errors = 0;
      L.tileLayer(tiles.url, { attribution: tiles.attribution, ...tiles.options })
        .addTo(map)
        .on('tileerror', () => {
          errors += 1;
          if (errors === 4) onTilesFailed();
        });
      const icon = L.divIcon({
        className: '',
        html: '<span class="relative block size-9 -translate-y-1"><span class="absolute inset-0 rounded-full rounded-br-none border-[3px] border-background bg-primary shadow-md rotate-45"></span><span class="absolute inset-[11px] rounded-full bg-background"></span></span>',
        iconSize: [36, 40],
        iconAnchor: [18, 40],
      });
      addMarker = (at) => {
        marker = L.marker(at, {
          icon,
          draggable: !readonly,
          keyboard: false,
          interactive: !readonly,
        }).addTo(map!);
        if (!readonly) marker.on('dragend', () => onPick(marker!.getLatLng()));
      };
      if (value) addMarker(value);
      if (!readonly) map.on('click', (e) => onPick(e.latlng));
      loading = false;
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  });

  // The pin follows `value` (a tap, a drag, the keys, "Use my location").
  $effect(() => {
    const at = value;
    if (loading || !map || !at) return;
    if (!marker) addMarker?.(at);
    else marker.setLatLng(at);
    map.setView(at, Math.max(map.getZoom(), 16));
  });
</script>

<!-- An application region: the map owns pointer input, the arrow keys nudge the pin. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  bind:this={el}
  class={className}
  role="application"
  aria-label={label}
  tabindex={readonly ? -1 : 0}
></div>
{#if loading}
  <div class="absolute inset-0 flex items-center justify-center bg-muted">
    <Spinner label={m.store_location_loading()} />
  </div>
{:else if !readonly && !value}
  <p
    class="pointer-events-none absolute inset-x-3 top-3 z-[500] rounded-full bg-background/95 px-4 py-2 text-center text-sm font-medium shadow-sm"
  >
    {hint}
  </p>
{/if}

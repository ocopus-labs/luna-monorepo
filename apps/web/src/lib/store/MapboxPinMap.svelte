<script lang="ts">
  import {
    MapPin,
    MapView,
    pinElement,
    type MapboxMap,
    type MapboxMarker,
    type MapboxModule,
    type MapMouseEvent,
  } from '@ocopus/ui/maps';
  import { m } from '@ocopus/i18n/messages';
  import { INDIA } from '$lib/delivery/leaflet';
  import type { MapboxSetup } from '$lib/maps/provider';

  /**
   * `LocationPicker`'s Mapbox map (MAP-1): nothing loads until the person
   * taps "Move the pin" / "Set it on the map" (one billed map load per edit,
   * not per visit). Until then a pinned location shows a static preview
   * (Static Images API, street zoom only) with our pin over its centre, and
   * an unpinned one a quiet placeholder. Live: tap to drop the pin, drag it,
   * or, with the map focused, arrow keys (the picker nudges the pin, or pans
   * an empty map), Enter drops it at the centre, plus and minus zoom.
   */
  interface LatLng {
    lat: number;
    lng: number;
  }

  interface Props {
    setup: MapboxSetup;
    value: LatLng | null;
    onPick: (at: LatLng) => void;
    readonly: boolean;
    class: string;
    /** The map's accessible name, with the keyboard help. */
    label: string;
    hint: string;
  }

  let { setup, value, onPick, readonly, class: className, label, hint }: Props = $props();

  let map: MapboxMap | null = null;
  let marker: MapboxMarker | null = null;
  let gl: MapboxModule | null = null;

  const center = $derived(value ?? INDIA);
  const zoom = $derived(value ? 16 : 4);
  const description = $derived(
    value
      ? m.store_location_pinned_at({ lat: value.lat.toFixed(5), lng: value.lng.toFixed(5) })
      : m.store_location_no_pin(),
  );

  function placeMarker(at: LatLng) {
    if (!map || !gl) return;
    if (marker) {
      marker.setLngLat([at.lng, at.lat]);
      return;
    }
    // A marker needs its position before it joins the map.
    const next = new gl.Marker({ element: pinElement(), anchor: 'bottom', draggable: !readonly });
    next.setLngLat([at.lng, at.lat]).addTo(map);
    next.on('dragend', () => {
      const p = next.getLngLat();
      onPick({ lat: p.lat, lng: p.lng });
    });
    marker = next;
  }

  function ready(next: MapboxMap, engine: MapboxModule) {
    map = next;
    gl = engine;
    if (value) placeMarker(value);
    if (!readonly) next.on('click', (e: MapMouseEvent) => onPick({ lat: e.lngLat.lat, lng: e.lngLat.lng }));
    return () => {
      marker?.remove();
      marker = null;
      map = null;
    };
  }

  // The pin follows `value`; Mapbox's own arrow keys pan only an empty map
  // (with a pin, the picker's arrow keys move the pin and the map follows).
  $effect(() => {
    const at = value;
    if (!map) return;
    if (at) {
      placeMarker(at);
      map.keyboard.disable();
    } else map.keyboard.enable();
  });

  function keys(e: KeyboardEvent) {
    if (!map || readonly) return;
    if (e.key === '+' || e.key === '=') map.zoomIn();
    else if (e.key === '-' || e.key === '_') map.zoomOut();
    else if (e.key === 'Enter' && !value) {
      const c = map.getCenter();
      onPick({ lat: c.lat, lng: c.lng });
    } else return;
    e.preventDefault();
  }
</script>

<!-- Keys from the focused map canvas bubble here. -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div onkeydown={keys}>
  <MapView
    token={setup.token}
    style={setup.style}
    {center}
    {zoom}
    {label}
    {description}
    class={className}
    start="interaction"
    activateLabel={value ? m.store_location_move_pin() : m.store_location_set_on_map()}
    keyboard={!readonly}
    controls={!readonly}
    onReady={ready}
  >
    {#snippet overlay(phase)}
      {#if phase === 'idle' && value}
        <!-- The preview is centred on the pin: draw ours over it. -->
        <div class="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden="true">
          <MapPin class="-mt-10" />
        </div>
      {:else if phase === 'ready' && !readonly && !value}
        <p
          class="pointer-events-none absolute top-3 right-16 left-3 z-10 rounded-full bg-background/95 px-4 py-2 text-center text-sm font-medium shadow-sm"
        >
          {hint}
        </p>
      {/if}
    {/snippet}
  </MapView>
</div>

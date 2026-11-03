<script lang="ts">
  import { onMount } from 'svelte';
  import { Button, Icon, Spinner } from '@ocopus/ui';
  import type { Map as LeafletMap, Marker } from 'leaflet';
  import { m } from '@ocopus/i18n/messages';
  import { publicEnv } from '$lib/env';

  /**
   * The delivery pin (PRD 06 ONL-FR-65, D14): a Leaflet map, loaded only when
   * this mounts (the menu bundle stays small), with a draggable pin, tap to
   * move it, arrow keys to nudge it, and "Use my location" (asked only on
   * tap). Tiles come from `PUBLIC_MAP_TILE_URL` with their attribution. If
   * the tiles fail, "Use my location" still works.
   */
  interface LatLng {
    lat: number;
    lng: number;
  }

  interface Props {
    value: LatLng | null;
    onChange: (at: LatLng) => void;
    /** Read-only (the tracker): no dragging, no controls. */
    readonly?: boolean;
    /** Map height class. */
    class?: string;
    label?: string;
    /** The line over an empty map (default: the guest's "where we should deliver"). */
    hint?: string;
  }

  let {
    value,
    onChange,
    readonly = false,
    class: className = 'h-56',
    label: labelProp,
    hint,
  }: Props = $props();
  const label = $derived(labelProp ?? m.store_location_label());

  const INDIA = { lat: 22.5, lng: 79 };
  const NUDGE = 0.00018; // ~20 m

  let el = $state<HTMLDivElement | null>(null);
  let map: LeafletMap | undefined;
  let marker: Marker | undefined;
  let loading = $state(true);
  let tilesFailed = $state(false);
  let locating = $state(false);
  let locateError = $state<string | null>(null);

  function place(at: LatLng, pan = true) {
    marker?.setLatLng(at);
    if (pan) map?.setView(at, Math.max(map.getZoom(), 16));
  }

  function set(at: LatLng) {
    const rounded = { lat: Math.round(at.lat * 1e6) / 1e6, lng: Math.round(at.lng * 1e6) / 1e6 };
    place(rounded);
    onChange(rounded);
  }

  onMount(() => {
    let cancelled = false;
    void (async () => {
      const [{ default: L }] = await Promise.all([
        import('leaflet'),
        import('leaflet/dist/leaflet.css'),
      ]);
      if (cancelled || !el) return;
      const { PUBLIC_MAP_TILE_URL, PUBLIC_MAP_TILE_ATTRIBUTION } = publicEnv();
      const start = value ?? INDIA;
      map = L.map(el, {
        zoomControl: !readonly,
        dragging: true,
        scrollWheelZoom: false,
        keyboard: false,
        attributionControl: true,
      }).setView(start, value ? 16 : 5);
      const tiles = L.tileLayer(PUBLIC_MAP_TILE_URL, {
        attribution: PUBLIC_MAP_TILE_ATTRIBUTION,
        maxZoom: 19,
      }).addTo(map);
      let errors = 0;
      tiles.on('tileerror', () => {
        errors += 1;
        if (errors > 3) tilesFailed = true;
      });
      const icon = L.divIcon({
        className: '',
        html: '<span class="relative block size-9 -translate-y-1"><span class="absolute inset-0 rounded-full rounded-br-none border-[3px] border-background bg-primary shadow-md rotate-45"></span><span class="absolute inset-[11px] rounded-full bg-background"></span></span>',
        iconSize: [36, 40],
        iconAnchor: [18, 40],
      });
      if (value || readonly) {
        marker = L.marker(start, {
          icon,
          draggable: !readonly,
          keyboard: false,
          interactive: !readonly,
        }).addTo(map);
      }
      if (!readonly) {
        const ensure = (at: LatLng) => {
          if (!marker) {
            marker = L.marker(at, { icon, draggable: true, keyboard: false }).addTo(map!);
            marker.on('dragend', () => set(marker!.getLatLng()));
          }
          set(at);
        };
        marker?.on('dragend', () => set(marker!.getLatLng()));
        map.on('click', (e) => ensure(e.latlng));
      }
      loading = false;
    })();
    return () => {
      cancelled = true;
      map?.remove();
    };
  });

  function locate() {
    if (!('geolocation' in navigator)) {
      locateError = m.store_location_unsupported();
      return;
    }
    locating = true;
    locateError = null;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        locating = false;
        const at = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        if (map && !marker) map.fire('click', { latlng: at });
        else set(at);
      },
      () => {
        locating = false;
        locateError = m.store_location_failed();
      },
      { enableHighAccuracy: true, timeout: 10_000 },
    );
  }

  function nudge(e: KeyboardEvent) {
    if (readonly || !value) return;
    const step = e.shiftKey ? NUDGE * 5 : NUDGE;
    const moves: Record<string, [number, number]> = {
      ArrowUp: [step, 0],
      ArrowDown: [-step, 0],
      ArrowLeft: [0, -step],
      ArrowRight: [0, step],
    };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    set({ lat: value.lat + m[0], lng: value.lng + m[1] });
  }
</script>

<div class="flex flex-col gap-3">
  <div class="relative isolate overflow-hidden rounded-2xl border border-border bg-muted">
    <!-- An application region: the map owns pointer input, the arrow keys nudge the pin. -->
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      bind:this={el}
      class={className}
      role="application"
      aria-label={readonly ? label : m.store_location_help({ label })}
      tabindex={readonly ? -1 : 0}
      onkeydown={nudge}
    ></div>
    {#if loading}
      <div class="absolute inset-0 flex items-center justify-center bg-muted">
        <Spinner label={m.store_location_loading()} />
      </div>
    {:else if !readonly && !value}
      <p
        class="pointer-events-none absolute inset-x-3 top-3 z-[500] rounded-full bg-background/95 px-4 py-2 text-center text-sm font-medium shadow-sm"
      >
        {hint ?? m.store_location_tap()}
      </p>
    {/if}
  </div>
  {#if !readonly}
    <div class="flex flex-wrap items-center gap-3">
      <Button variant="outline" class="gap-2 rounded-full" onclick={locate} disabled={locating}>
        <Icon name="locate" size={20} />
        {locating ? m.store_location_finding() : m.store_location_use_mine()}
      </Button>
      {#if value}
        <p class="text-sm text-success">{m.store_location_pinned()}</p>
      {/if}
    </div>
    {#if tilesFailed}
      <p class="text-sm text-muted-foreground">
        {m.store_location_tiles_failed()}
      </p>
    {/if}
    {#if locateError}<p class="text-sm text-destructive" role="alert">{locateError}</p>{/if}
  {/if}
</div>

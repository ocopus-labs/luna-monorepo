<script lang="ts">
  import { onMount } from 'svelte';
  import type * as Leaflet from 'leaflet';
  import type { DeliveryBand, DeliveryZone } from '@ocopus/client-core';
  import type { LatLng } from '@ocopus/domain/browser';
  import { m } from '@ocopus/i18n/messages';
  import { Skeleton, cn } from '@ocopus/ui';
  import { INDIA, addTiles, loadLeaflet, outletIcon, zoneClass } from './leaflet';

  /**
   * The zones map (delivery-brief §5): every zone drawn in its `chart-N`
   * colour at low fill (the selected one stronger, an overlapping one
   * highlighted), the outlet pin, distance-band rings, and the editor mode:
   * tap to add a point at the end, drag a point to move it, tap a mid-edge
   * handle to insert one, select a point and press Delete to remove it.
   * Other zones stay drawn, faint and read-only. "Test a point" drops a pin.
   * The coordinate list beside it is the keyboard alternative.
   */
  interface Props {
    zones: readonly DeliveryZone[];
    selectedId?: string | null;
    /** A zone the draft overlaps (client or server), drawn in warning. */
    highlightId?: string | null;
    /** The ring being edited, or null when not editing. */
    draft?: readonly LatLng[] | null;
    /** The zone being edited (hidden from the read-only layer). */
    editingId?: string | null;
    onDraftChange?: (ring: LatLng[]) => void;
    outlet?: { lat: number; lng: number } | null;
    bands?: readonly Pick<DeliveryBand, 'maxKm'>[];
    testing?: boolean;
    testPin?: { lat: number; lng: number } | null;
    onTest?: (at: { lat: number; lng: number }) => void;
    onSelect?: (zoneId: string) => void;
    /** Bump to fit the view again (selection, list change). */
    fitKey?: string;
    class?: string;
    label: string;
  }

  let {
    zones,
    selectedId = null,
    highlightId = null,
    draft = null,
    editingId = null,
    onDraftChange,
    outlet = null,
    bands = [],
    testing = false,
    testPin = null,
    onTest,
    onSelect,
    fitKey = '',
    class: className = 'h-96',
    label,
  }: Props = $props();

  let el = $state<HTMLDivElement | null>(null);
  let L = $state<typeof Leaflet | null>(null);
  let map = $state<Leaflet.Map | null>(null);
  let loading = $state(true);
  let tilesFailed = $state(false);
  let selectedVertex = $state<number | null>(null);

  let zoneLayer: Leaflet.LayerGroup | null = null;
  let editLayer: Leaflet.LayerGroup | null = null;
  let extraLayer: Leaflet.LayerGroup | null = null;

  let resize: ResizeObserver | null = null;

  onMount(() => {
    let cancelled = false;
    void (async () => {
      const lib = await loadLeaflet();
      if (cancelled || !el) return;
      const start = outlet ?? INDIA;
      const m0 = lib
        .map(el, { zoomControl: true, scrollWheelZoom: false, keyboard: false, attributionControl: true })
        .setView(start, outlet ? 13 : 5);
      addTiles(lib, m0, () => (tilesFailed = true));
      zoneLayer = lib.layerGroup().addTo(m0);
      extraLayer = lib.layerGroup().addTo(m0);
      editLayer = lib.layerGroup().addTo(m0);
      m0.on('click', (e: Leaflet.LeafletMouseEvent) => {
        const at = { lat: round(e.latlng.lat), lng: round(e.latlng.lng) };
        if (draftRef && onDraftChange) {
          selectedVertex = null;
          onDraftChange([...draftRef, [at.lat, at.lng]]);
        } else if (testingRef) {
          onTest?.(at);
        }
      });
      L = lib;
      map = m0;
      loading = false;
      // A resized container (rotation, a viewport change, the panel opening)
      // would leave Leaflet drawing into its old size: shapes clip away.
      resize = new ResizeObserver(() => m0.invalidateSize());
      resize.observe(el);
    })();
    return () => {
      cancelled = true;
      resize?.disconnect();
      map?.remove();
    };
  });

  const round = (x: number) => Math.round(x * 1e6) / 1e6;

  // Plain copies the Leaflet handlers read (not reactive reads inside callbacks).
  let draftRef: readonly LatLng[] | null = null;
  let testingRef = false;
  $effect(() => {
    draftRef = draft;
    testingRef = testing;
  });

  // Read-only zones.
  $effect(() => {
    if (!L || !map || !zoneLayer) return;
    const lib = L;
    zoneLayer.clearLayers();
    zones.forEach((z, i) => {
      if (z.id === editingId || z.polygon.length < 3) return;
      const strong = z.id === selectedId;
      const warn = z.id === highlightId;
      const poly = lib.polygon(
        z.polygon.map(([lat, lng]) => [lat, lng] as [number, number]),
        {
          className: warn ? 'stroke-warning fill-warning' : zoneClass(i),
          weight: strong || warn ? 3 : 2,
          opacity: draft ? 0.5 : 0.9,
          fillOpacity: warn ? 0.3 : strong ? 0.28 : draft ? 0.06 : 0.12,
          interactive: !draft,
        },
      );
      poly.bindTooltip(z.name, { sticky: true });
      if (!draft) poly.on('click', () => onSelect?.(z.id));
      poly.addTo(zoneLayer!);
    });
  });

  // Outlet, band rings, test pin.
  $effect(() => {
    if (!L || !map || !extraLayer) return;
    const lib = L;
    extraLayer.clearLayers();
    if (outlet) {
      lib.marker(outlet, { icon: outletIcon(lib, m.dlv_outlet_pin()), keyboard: false, interactive: false }).addTo(
        extraLayer,
      );
      bands.forEach((b, i) => {
        lib
          .circle(outlet, {
            radius: b.maxKm * 1000,
            className: zoneClass(i),
            weight: 2,
            opacity: 0.85,
            fillOpacity: i === 0 ? 0.1 : 0.05,
            interactive: false,
          })
          .addTo(extraLayer!);
      });
    }
    if (testPin) {
      lib
        .circleMarker(testPin, {
          radius: 8,
          className: 'stroke-background fill-primary',
          weight: 3,
          fillOpacity: 1,
          interactive: false,
        })
        .addTo(extraLayer);
    }
  });

  // The editor.
  $effect(() => {
    if (!L || !map || !editLayer) return;
    const lib = L;
    editLayer.clearLayers();
    if (!draft) return;
    const ring = draft.map(([lat, lng]) => [lat, lng] as [number, number]);
    const shape =
      ring.length >= 3
        ? lib.polygon(ring, { className: 'stroke-primary fill-primary', weight: 3, fillOpacity: 0.18, interactive: false })
        : lib.polyline(ring, { className: 'stroke-primary', weight: 3, interactive: false });
    shape.addTo(editLayer);
    const vertexIcon = (i: number) =>
      lib.divIcon({
        className: '',
        html: `<span class="flex size-11 items-center justify-center"><span class="${cn(
          'block size-4 rounded-full border-2 border-primary shadow-sm',
          selectedVertex === i ? 'bg-primary ring-4 ring-primary/30' : 'bg-background',
        )}"></span></span>`,
        iconSize: [44, 44],
        iconAnchor: [22, 22],
      });
    ring.forEach((p, i) => {
      const marker = lib.marker(p, { icon: vertexIcon(i), draggable: true, keyboard: false, title: m.dlv_zone_point({ n: String(i + 1) }) });
      marker.on('click', (e: Leaflet.LeafletMouseEvent) => {
        lib.DomEvent.stopPropagation(e);
        selectedVertex = selectedVertex === i ? null : i;
      });
      marker.on('drag', () => {
        const at = marker.getLatLng();
        const next = ring.slice();
        next[i] = [at.lat, at.lng];
        (shape as Leaflet.Polyline).setLatLngs(next);
      });
      marker.on('dragend', () => {
        const at = marker.getLatLng();
        const next = draft!.slice() as LatLng[];
        next[i] = [round(at.lat), round(at.lng)];
        onDraftChange?.(next);
      });
      marker.addTo(editLayer!);
    });
    if (ring.length >= 2) {
      const edges = ring.length >= 3 ? ring.length : ring.length - 1;
      for (let i = 0; i < edges; i += 1) {
        const a = ring[i]!;
        const b = ring[(i + 1) % ring.length]!;
        const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        const handle = lib.marker(mid, {
          icon: lib.divIcon({
            className: '',
            html: '<span class="flex size-11 items-center justify-center"><span class="block size-3 rounded-full border-2 border-primary bg-background/80"></span></span>',
            iconSize: [44, 44],
            iconAnchor: [22, 22],
          }),
          draggable: true,
          keyboard: false,
          title: m.dlv_zone_insert_point(),
        });
        const insert = (at: { lat: number; lng: number }) => {
          const next = draft!.slice() as LatLng[];
          next.splice(i + 1, 0, [round(at.lat), round(at.lng)]);
          selectedVertex = i + 1;
          onDraftChange?.(next);
        };
        handle.on('click', (e: Leaflet.LeafletMouseEvent) => {
          lib.DomEvent.stopPropagation(e);
          insert({ lat: mid[0], lng: mid[1] });
        });
        handle.on('dragend', () => insert(handle.getLatLng()));
        handle.addTo(editLayer!);
      }
    }
  });

  // Fit the view to the selection, the draft, the zones or the outer band.
  let lastFit = '';
  $effect(() => {
    if (!L || !map) return;
    const key = `${fitKey}`;
    if (key === lastFit) return;
    lastFit = key;
    const lib = L;
    const points: [number, number][] = [];
    const sel = zones.find((z) => z.id === selectedId);
    if (draft && draft.length > 0) points.push(...draft.map(([a, b]) => [a, b] as [number, number]));
    else if (sel) points.push(...sel.polygon.map(([a, b]) => [a, b] as [number, number]));
    else {
      for (const z of zones) points.push(...z.polygon.map(([a, b]) => [a, b] as [number, number]));
      if (outlet && bands.length > 0) {
        const outer = lib.latLng(outlet).toBounds(bands[bands.length - 1]!.maxKm * 2000);
        points.push([outer.getSouth(), outer.getWest()], [outer.getNorth(), outer.getEast()]);
      } else if (outlet) points.push([outlet.lat, outlet.lng]);
    }
    // No animation: a second fit while the first still animates is dropped.
    if (points.length === 1) map.setView(points[0]!, 14, { animate: false });
    else if (points.length > 1)
      map.fitBounds(lib.latLngBounds(points), { padding: [32, 32], maxZoom: 16, animate: false });
  });

  function onKey(e: KeyboardEvent) {
    if (!draft || selectedVertex === null) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      const next = draft.slice() as LatLng[];
      next.splice(selectedVertex, 1);
      selectedVertex = null;
      onDraftChange?.(next);
    } else if (e.key === 'Escape') {
      selectedVertex = null;
    }
  }
</script>

<div class={cn('relative isolate overflow-hidden rounded-2xl border bg-muted', className)}>
  <!-- An application region: the map owns pointer input; Delete removes the selected point. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    bind:this={el}
    class={cn('h-full w-full', (draft || testing) && 'cursor-crosshair')}
    role="application"
    aria-label={label}
    tabindex="0"
    onkeydown={onKey}
  ></div>
  {#if loading}
    <Skeleton class="absolute inset-0 rounded-none" />
    <span class="sr-only" role="status">{m.dlv_map_loading()}</span>
  {/if}
  {#if tilesFailed}
    <p
      class="absolute inset-x-3 bottom-8 z-[500] rounded-lg bg-background/95 px-3 py-2 text-[0.8125rem] text-muted-foreground shadow-sm"
    >
      {m.dlv_map_tiles_failed()}
    </p>
  {/if}
</div>

<style>
  /* Leaflet shapes take focus on click; the map region has its own ring. */
  :global(.leaflet-container path.leaflet-interactive:focus) {
    outline: none;
  }
</style>

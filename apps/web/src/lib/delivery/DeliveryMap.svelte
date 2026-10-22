<script lang="ts">
  import { onMount } from 'svelte';
  import type * as Leaflet from 'leaflet';
  import { callNumber, type DeliveryBoardItem, type DeliveryZone } from '@ocopus/client-core';
  import { m } from '@ocopus/i18n/messages';
  import { Skeleton, cn } from '@ocopus/ui';
  import { INDIA, addTiles, loadLeaflet, outletIcon, zoneClass } from './leaflet';
  import { statusLabel } from './workspace';

  /**
   * The board's map pane (delivery-brief §3.1, D4): an aid, not the tool.
   * Pinned deliveries as numbered dots in their stage colour (the same
   * words as the columns in each dot's name), the rider's shared point,
   * the outlet, and the zones as faint outlines. Hovering a ticket lifts its
   * dot; tapping a dot selects the ticket.
   */
  interface Props {
    items: readonly DeliveryBoardItem[];
    zones: readonly DeliveryZone[];
    outlet: { lat: number; lng: number } | null;
    selectedId: string | null;
    hoverId: string | null;
    onSelect: (item: DeliveryBoardItem) => void;
    class?: string;
  }

  let { items, zones, outlet, selectedId, hoverId, onSelect, class: className = '' }: Props = $props();

  let el = $state<HTMLDivElement | null>(null);
  let L = $state<typeof Leaflet | null>(null);
  let map = $state<Leaflet.Map | null>(null);
  let loading = $state(true);
  let tilesFailed = $state(false);
  let zoneLayer: Leaflet.LayerGroup | null = null;
  let pinLayer: Leaflet.LayerGroup | null = null;

  const DOT: Record<string, string> = {
    pending: 'bg-warning text-warning-foreground',
    assigned: 'bg-info text-info-foreground',
    picked_up: 'bg-info text-info-foreground',
    in_transit: 'bg-primary text-primary-foreground',
  };

  let resize: ResizeObserver | null = null;

  onMount(() => {
    let cancelled = false;
    void (async () => {
      const lib = await loadLeaflet();
      if (cancelled || !el) return;
      const m0 = lib
        .map(el, { zoomControl: true, scrollWheelZoom: false, keyboard: false })
        .setView(outlet ?? INDIA, outlet ? 13 : 5);
      addTiles(lib, m0, () => (tilesFailed = true));
      zoneLayer = lib.layerGroup().addTo(m0);
      pinLayer = lib.layerGroup().addTo(m0);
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

  const pinned = $derived(items.filter((d) => d.location));

  $effect(() => {
    if (!L || !zoneLayer) return;
    const lib = L;
    zoneLayer.clearLayers();
    zones.forEach((z, i) => {
      if (z.polygon.length < 3) return;
      lib
        .polygon(
          z.polygon.map(([a, b]) => [a, b] as [number, number]),
          { className: zoneClass(i), weight: 1.5, opacity: 0.6, fillOpacity: 0.05, interactive: false },
        )
        .addTo(zoneLayer!);
    });
  });

  $effect(() => {
    if (!L || !pinLayer) return;
    const lib = L;
    pinLayer.clearLayers();
    if (outlet) {
      lib.marker(outlet, { icon: outletIcon(lib, m.dlv_outlet_pin()), keyboard: false, interactive: false }).addTo(pinLayer);
    }
    for (const d of pinned) {
      const lifted = d.id === hoverId || d.id === selectedId;
      const call = callNumber(d.order);
      const icon = lib.divIcon({
        className: '',
        html: `<span class="flex size-11 items-center justify-center"><span class="${cn(
          'flex h-7 min-w-7 items-center justify-center rounded-full border-2 border-background px-1.5 text-xs font-semibold shadow-md tabular-nums transition-transform',
          DOT[d.status] ?? 'bg-muted text-foreground',
          lifted && 'scale-125 ring-4 ring-ring/40',
        )}">${call}</span></span>`,
        iconSize: [44, 44],
        iconAnchor: [22, 22],
      });
      const marker = lib.marker([d.location!.lat, d.location!.lng], {
        icon,
        keyboard: false,
        title: m.dlv_map_dot({ call, status: statusLabel(d.status) }),
        zIndexOffset: lifted ? 1000 : 0,
      });
      marker.on('click', () => onSelect(d));
      marker.addTo(pinLayer);
      if (d.riderLocation) {
        lib
          .circleMarker([d.riderLocation.lat, d.riderLocation.lng], {
            radius: 6,
            className: 'stroke-background fill-info',
            weight: 2,
            fillOpacity: 1,
            interactive: false,
          })
          .bindTooltip(m.dlv_map_rider({ call }))
          .addTo(pinLayer);
      }
    }
  });

  // Zoom to fit the pins (and the outlet) when the set of pins changes.
  let lastFit = '';
  $effect(() => {
    if (!L || !map) return;
    const key = pinned.map((d) => d.id).join(',');
    if (key === lastFit) return;
    lastFit = key;
    const pts: [number, number][] = pinned.map((d) => [d.location!.lat, d.location!.lng]);
    if (outlet) pts.push([outlet.lat, outlet.lng]);
    if (pts.length === 1) map.setView(pts[0]!, 14, { animate: false });
    else if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [28, 28], maxZoom: 15, animate: false });
  });
</script>

<div class={cn('relative isolate min-h-64 overflow-hidden rounded-2xl border bg-muted', className)}>
  <div bind:this={el} class="h-full w-full" role="region" aria-label={m.dlv_map_label()}></div>
  {#if loading}
    <Skeleton class="absolute inset-0 rounded-none" />
    <span class="sr-only" role="status">{m.dlv_map_loading()}</span>
  {:else if pinned.length === 0}
    <p
      class="pointer-events-none absolute inset-x-3 top-3 z-[500] rounded-full bg-background/95 px-4 py-2 text-center text-[0.8125rem] text-muted-foreground shadow-sm"
    >
      {m.dlv_map_no_pins()}
    </p>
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

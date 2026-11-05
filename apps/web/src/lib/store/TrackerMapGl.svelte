<script lang="ts">
  import { untrack } from 'svelte';
  import { m } from '@ocopus/i18n/messages';
  import {
    MapMarker,
    MapView,
    RouteLine,
    ZoneLayer,
    prefersReducedMotion,
    type LatLng,
    type MapboxMap,
    metresBetween,
  } from '@ocopus/ui/maps';
  import { boundsOf, easeRider, type RiderEase } from './tracker-ease';

  /**
   * The delivery tracker's map on Mapbox GL (MAP-5): the drop area (a soft
   * circle around the ~110 m area the API sends, never the exact pin) with
   * a pin, the outlet when the owner shows it, the rider's dot while the API
   * shares it, and the route line from the rider on. The rider glides from
   * ping to ping (a jump with reduced motion or in a hidden tab). One map
   * load when the box nears view; the camera fits everything once, then
   * moves only when the rider leaves the frame.
   *
   * Read-only for the guest's eyes: the summary (`description`) is the text
   * equivalent and the status sheet carries every fact in words.
   */
  interface Props {
    token: string;
    style?: string | null;
    area: LatLng;
    outlet?: LatLng | null;
    rider?: LatLng | null;
    /** The route still ahead (from the rider), or null. */
    path?: LatLng[] | null;
    /** The tracker's summary (ETA and distance), read with the map. */
    summary?: string | null;
    class?: string;
  }

  let {
    token,
    style = null,
    area,
    outlet = null,
    rider = null,
    path = null,
    summary = null,
    class: className = '',
  }: Props = $props();

  /**
   * The zoom the map is created at, before `frame` fits it. Low on purpose:
   * MapView moves to `center` whenever the map is zoomed out past this, and
   * each poll hands a fresh `area` object, so a fitted view must stay above it.
   */
  const OPEN_ZOOM = 11;

  /**
   * Room around what the camera fits: the ETA chip on top, the zoom buttons
   * on the right, and the status sheet that overlaps the map's bottom edge
   * on phones.
   */
  const FRAME_PADDING = { top: 72, right: 64, bottom: 80, left: 40 };

  /** The drop area's radius: the API rounds the pin to ~110 m. */
  const AREA_M = 140;

  let map = $state.raw<MapboxMap | null>(null);
  /** Where the rider's dot is drawn now (between pings while gliding). */
  let shown = $state.raw<LatLng | null>(null);
  let ease: RiderEase | null = null;

  const description = $derived(summary ?? m.store_track_area_line());

  /** Jump, not glide: reduced motion, a hidden tab, or a long way (a stale dot). */
  function riderJumps(from: LatLng, to: LatLng): boolean {
    return (
      prefersReducedMotion() ||
      (typeof document !== 'undefined' && document.hidden) ||
      metresBetween(from, to) > 2_000
    );
  }

  // The rider's dot: glide to each new point, or jump.
  $effect(() => {
    const to = rider;
    untrack(() => {
      ease?.cancel();
      ease = null;
      if (!to) return void (shown = null);
      const from = shown;
      if (!from || riderJumps(from, to)) return void (shown = to);
      ease = easeRider(from, to, (p) => (shown = p));
    });
  });
  $effect(() => () => ease?.cancel());

  function frame(gl: MapboxMap, animate: boolean) {
    const pts: LatLng[] = [area, ...(outlet ? [outlet] : []), ...(rider ? [rider] : [])];
    if (pts.length === 1) {
      gl.jumpTo({ center: [area.lng, area.lat], zoom: 15 });
      return;
    }
    const b = boundsOf(pts);
    gl.fitBounds(
      [
        [b.west, b.south],
        [b.east, b.north],
      ],
      { padding: FRAME_PADDING, maxZoom: 16, duration: animate && !prefersReducedMotion() ? 400 : 0 },
    );
  }

  // Fit once the map is ready, again when the rider first shows, and when
  // the rider leaves the frame (never on every ping).
  let framedWithRider = false;
  $effect(() => {
    const live = map;
    const at = rider;
    if (!live) return;
    untrack(() => {
      if (at && !framedWithRider) {
        framedWithRider = true;
        return frame(live, true);
      }
      if (!at) framedWithRider = false;
      if (at && !live.getBounds()?.contains([at.lng, at.lat])) frame(live, !document.hidden);
    });
  });

  function ready(gl: MapboxMap) {
    frame(gl, false);
    map = gl;
    return () => {
      map = null;
    };
  }
</script>

<MapView
  {token}
  {style}
  center={area}
  zoom={OPEN_ZOOM}
  label={m.store_track_map_label()}
  {description}
  class={className}
  onReady={ready}
>
  <ZoneLayer circle={{ center: area, radiusM: AREA_M }} label={m.store_track_area_line()} opacity={0.14} />
  {#if path && path.length > 1}
    <RouteLine {path} label={m.store_track_route_label()} />
  {/if}
  {#if outlet}
    <MapMarker at={outlet} tone="foreground" label={m.store_map_outlet()} />
  {/if}
  <MapMarker at={area} shape="pin" label={m.store_track_area_line()} />
  {#if shown}
    <MapMarker at={shown} pulse label={m.store_track_rider_here()} />
  {/if}
</MapView>

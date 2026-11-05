<script lang="ts" module>
  import type { LatLng } from './config';
  import type { LocationSource, Place } from './geocode';

  /** Where the pin settled, and how it got there. */
  export interface PinSettle {
    at: LatLng;
    source: Extract<LocationSource, 'pin' | 'gps'> | 'initial';
    /** GPS accuracy in metres (`source: 'gps'` only). */
    accuracyM: number | null;
  }

  /** The address near the pin, or null when none is known. `moved`: after the person moved the map. */
  export interface PinAddress {
    place: Place | null;
    moved: boolean;
  }
</script>

<script lang="ts">
  import { untrack, type Snippet } from 'svelte';
  import type { Map as MapboxMap } from 'mapbox-gl';
  import { m } from '@ocopus/i18n/messages';
  import { cn } from '../utils';
  import Alert from '../alert/Alert.svelte';
  import Button from '../button/Button.svelte';
  import Icon from '../icons/Icon.svelte';
  import MapView from './MapView.svelte';
  import MapPin from './MapPin.svelte';
  import MapMarker from './MapMarker.svelte';
  import ZoneLayer from './ZoneLayer.svelte';
  import { moveMap } from './create-map';
  import { createPlaceClient, createReverseGeocoder, type ReverseGeocoder } from './geocode';
  import {
    locateDevice,
    locateFailureMessage,
    type LocateFailure,
    type LocateResult,
  } from './locate';
  import { publicToken } from './config';

  /**
   * A map with a **fixed centre pin** (MAP-2): move the map, not the pin.
   *
   * - When the map settles the spot under the pin is reverse geocoded
   *   (throttled, cached by rounded point) and shown and announced: "Near
   *   Hotel Sai, Baner Rd, Pune 411045".
   * - Focus the map: arrow keys pan (Shift: further), plus and minus zoom.
   * - "Use my location" (the shared `locateDevice`: a quick precise fix, then
   *   the network position) jumps there and draws the accuracy circle. A
   *   blocked permission gets its own clear state.
   *
   * The map loads when the picker comes into view (one billed map load).
   */
  interface Props {
    token: string;
    style?: string | null;
    /** Where the map opens (and moves to when this changes). */
    center: LatLng;
    zoom?: number;
    /** The map's accessible name ("Outlet location"). */
    label: string;
    class?: string;
    /** Reverse geocoder (tests, or one shared with the field); default from `token`. */
    geocoder?: ReverseGeocoder;
    /** Device location (tests); default `locateDevice`. */
    locate?: () => Promise<LocateResult>;
    /** Ask for the device's location as soon as the map is ready. */
    locateOnStart?: boolean;
    onSettle?: (s: PinSettle) => void;
    onAddress?: (a: PinAddress) => void;
    /** The picked place's own line (a search pick), shown until the person moves the map. */
    placeLabel?: string | null;
    /** Under the address line (a Confirm button). */
    actions?: Snippet;
    /** More map primitives drawn on the live map (an outlet `MapMarker`). */
    markers?: Snippet;
  }

  let {
    token,
    style = null,
    center,
    zoom = 17,
    label,
    class: className = 'h-72',
    geocoder: geocoderProp,
    locate = () => locateDevice(),
    locateOnStart = false,
    onSettle,
    onAddress,
    placeLabel = null,
    actions,
    markers,
  }: Props = $props();

  const geocoder = $derived.by<ReverseGeocoder | null>(() => {
    if (geocoderProp) return geocoderProp;
    const pk = publicToken(token);
    return pk ? createReverseGeocoder(createPlaceClient({ token: pk })) : null;
  });

  let map: MapboxMap | null = null;
  let here = $state<LatLng>(untrack(() => center));
  let address = $state<string | null>(null);
  let looking = $state(false);
  /** A lookup has answered (so "no address here" means it). */
  let looked = $state(false);
  let locating = $state(false);
  let failure = $state<LocateFailure | null>(null);
  let fix = $state<{ at: LatLng; accuracyM: number } | null>(null);
  /** The next settle comes from "Use my location". */
  let pendingGps: { accuracyM: number } | null = null;
  let moved = false;

  const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
  /** "Near …", unless Mapbox's own name already says it ("Near Baner 2"). */
  const nearLine = (a: string) => (/^near\s/i.test(a) ? a : m.ui_pin_near({ address: a }));
  const description = $derived(
    address
      ? nearLine(address)
      : m.ui_pin_at({ lat: here.lat.toFixed(5), lng: here.lng.toFixed(5) }),
  );

  async function describe(at: LatLng) {
    if (!geocoder) return;
    looking = true;
    const place = await geocoder.lookup(at);
    // A newer settle superseded this one.
    if (here.lat !== at.lat || here.lng !== at.lng) return;
    looking = false;
    looked = true;
    // At the picked spot the search result names it better than the reverse geocode.
    address = (!moved && placeLabel) || place?.label || null;
    onAddress?.({ place, moved });
  }

  function settled(initial: boolean) {
    if (!map) return;
    const c = map.getCenter();
    const at = { lat: round6(c.lat), lng: round6(c.lng) };
    if (!initial && Math.abs(at.lat - here.lat) < 1e-6 && Math.abs(at.lng - here.lng) < 1e-6)
      return;
    here = at;
    const gps = pendingGps;
    // Settling on `center` itself is the caller's move (a search pick), not the person's.
    const c0 = untrack(() => center);
    const external =
      initial || (Math.abs(c0.lat - at.lat) < 2e-6 && Math.abs(c0.lng - at.lng) < 2e-6);
    pendingGps = null;
    moved = !external;
    onSettle?.({
      at,
      source: external && !gps ? 'initial' : gps ? 'gps' : 'pin',
      accuracyM: gps ? Math.round(gps.accuracyM) : null,
    });
    void describe(at);
  }

  function ready(next: MapboxMap) {
    map = next;
    const onMoveEnd = () => settled(false);
    next.on('moveend', onMoveEnd);
    settled(true);
    if (locateOnStart) void useMine();
    return () => {
      next.off('moveend', onMoveEnd);
      geocoder?.cancel();
      map = null;
    };
  }

  async function useMine() {
    locating = true;
    failure = null;
    const r = await locate();
    locating = false;
    if (!r.ok) {
      failure = r.reason;
      return;
    }
    fix = { at: { lat: r.lat, lng: r.lng }, accuracyM: r.accuracy };
    pendingGps = { accuracyM: r.accuracy };
    if (map) {
      // Close enough to see the accuracy circle (wider when the fix is rough).
      const z = r.accuracy > 1500 ? 13 : r.accuracy > 300 ? 15 : 17;
      moveMap(map, fix.at, z);
    }
  }
</script>

<div class="flex flex-col gap-3">
  <div class="relative isolate overflow-hidden rounded-2xl border border-border">
    <MapView
      {token}
      {style}
      {center}
      {zoom}
      label={m.ui_pin_label({ label })}
      {description}
      class={className}
      start="visible"
      keyboard
      onReady={ready}
    >
      {@render markers?.()}
      {#if fix}
        <ZoneLayer
          circle={{ center: fix.at, radiusM: Math.min(fix.accuracyM, 3000) }}
          tone="info"
          opacity={0.14}
          label={m.ui_pin_accuracy_label({ meters: Math.round(fix.accuracyM) })}
        />
        <MapMarker at={fix.at} tone="info" label={m.ui_pin_you()} />
      {/if}
      {#snippet overlay(phase)}
        {#if phase === 'ready'}
          <!-- The fixed pin: its tip is the map's centre. -->
          <div
            class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
            aria-hidden="true"
          >
            <MapPin class="-mt-10" />
          </div>
          <p
            class="pointer-events-none absolute top-3 right-16 left-3 z-10 w-fit rounded-full bg-background/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm"
            aria-hidden="true"
          >
            {m.ui_pin_hint()}
          </p>
        {/if}
      {/snippet}
    </MapView>
  </div>

  <div class="flex min-h-11 items-start gap-2">
    <Icon name="map-point" size={20} class="mt-0.5 shrink-0 text-muted-foreground" />
    <p
      class="min-w-0 flex-1 text-sm text-pretty text-foreground"
      aria-live="polite"
      aria-atomic="true"
    >
      {#if looking && !address}
        <span class="text-muted-foreground">{m.ui_pin_looking()}</span>
      {:else if address}
        {nearLine(address)}
      {:else if geocoder && looked}
        <span class="text-muted-foreground">{m.ui_pin_unknown()}</span>
      {:else}
        {description}
      {/if}
    </p>
  </div>

  <div class="flex flex-wrap items-center gap-3">
    <Button variant="outline" class="gap-2 rounded-full" onclick={useMine} disabled={locating}>
      <Icon name="locate" size={20} />
      {locating ? m.store_location_finding() : m.store_location_use_mine()}
    </Button>
    {#if fix && !failure}
      <p class="text-sm text-muted-foreground">
        {m.ui_pin_accuracy({ meters: Math.round(fix.accuracyM) })}
      </p>
    {/if}
    {@render actions?.()}
  </div>

  {#if failure === 'denied'}
    <Alert tone="warning" title={m.ui_pin_denied_title()} class={cn('max-w-prose')}>
      {m.ui_pin_denied_body()}
    </Alert>
  {:else if failure}
    <p class="text-sm text-destructive" role="alert">{locateFailureMessage(failure)}</p>
  {/if}
</div>

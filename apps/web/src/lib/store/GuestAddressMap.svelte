<script lang="ts" module>
  import {
    createPlaceClient,
    createReverseGeocoder,
    type ReverseGeocoder,
  } from '@ocopus/ui/maps';

  /**
   * One reverse geocoder for the whole page (MAP-2's throttle + cache by
   * the point rounded to ~11 m): reopening the sheet or the address book
   * on a spot already looked up costs nothing.
   */
  let shared: { token: string; geocoder: ReverseGeocoder } | null = null;
  function pageGeocoder(token: string): ReverseGeocoder {
    if (shared?.token !== token) {
      shared = { token, geocoder: createReverseGeocoder(createPlaceClient({ token })) };
    }
    return shared.geocoder;
  }

  export interface GuestPinMove {
    at: { lat: number; lng: number };
    /** How it got there: moving the map, "Use my location", or a search pick. */
    source: 'pin' | 'gps' | 'search';
  }
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { Button, Field, Icon, cn } from '@ocopus/ui';
  import { MapMarker, PinPicker, PlaceSearch, type PinAddress, type PinSettle, type Place } from '@ocopus/ui/maps';
  import { m } from '@ocopus/i18n/messages';
  import { mapboxSetup } from '$lib/maps/provider';
  import CenterPinMap from './CenterPinMap.svelte';
  import { locateDevice, locateFailureMessage } from './locate-device';

  /**
   * The map part of a guest's address (MAP-4): pin first.
   *
   * - **With Mapbox:** MAP-2's `PinPicker` (fixed centre pin, "Use my
   *   location" with its accuracy circle and blocked-permission state,
   *   reverse geocode on settle, throttled and cached for the page). The map
   *   loads only once this mounts, i.e. when the sheet opens. "Search for
   *   your address" is a tap away: the search box (one Search Box session
   *   per address) mounts only then. No recents: a guest's addresses are
   *   their saved address book (signed in, on our server), never a list on
   *   a device that may be shared.
   * - **Without a token:** the Leaflet centre-pin map and "Use my location",
   *   as before MAP-4.
   *
   * Mapbox gets the search text and points only, never the guest's name,
   * phone or account (`geocode.ts`).
   */
  interface Props {
    /** Where the map opens (and moves to when this changes from outside). */
    center: { lat: number; lng: number };
    /** A real spot (zoom in) or just the outlet's area (zoom out). */
    precise: boolean;
    outlet?: { lat: number; lng: number } | null;
    /** The pin moved (a pan, "Use my location" or a search pick). */
    onMove: (move: GuestPinMove) => void;
    /** What the geocoder knows near the pin; `mode` says how to merge it. */
    onAddress?: (address: Place['address'], mode: 'replace' | 'refresh' | 'fill-empty') => void;
    /** Map height. */
    class?: string;
    /** Side padding for the Mapbox layout (the Leaflet map stays full-bleed). */
    inset?: string;
    /** The zoom before a spot is set: the outlet's area (13), or the whole country (4). */
    wideZoom?: number;
  }

  let {
    center,
    precise,
    outlet = null,
    onMove,
    onAddress,
    class: className = 'h-[42dvh] min-h-64 md:h-80',
    inset = '',
    wideZoom = 13,
  }: Props = $props();

  const mapbox = mapboxSetup();
  const geocoder = mapbox ? pageGeocoder(mapbox.token) : null;

  /** A search pick moves the map here (else `center`). */
  let picked = $state<{ at: { lat: number; lng: number }; label: string } | null>(null);
  const mapCenter = $derived(picked?.at ?? center);
  /** The guest set the spot (moved, located or searched): from then on the geocode fills the form. */
  let engaged = $state(false);
  $effect.pre(() => {
    // A new outside spot (a saved address) is a spot the guest chose.
    void center;
    picked = null;
    engaged = untrack(() => precise);
  });

  let searching = $state(false);
  let searchBox = $state<HTMLDivElement | null>(null);
  async function openSearch() {
    searching = true;
    await tick();
    searchBox?.querySelector<HTMLInputElement>('input')?.focus();
  }

  function pick(place: Place) {
    picked = { at: place.at, label: place.label };
    engaged = true;
    searching = false;
    onMove({ at: place.at, source: 'search' });
    onAddress?.(place.address, 'replace');
  }

  function settle(s: PinSettle) {
    // The opening spot and a search pick's own landing aren't new moves.
    if (s.source === 'initial') return;
    engaged = true;
    onMove({ at: s.at, source: s.source });
  }

  function addressed({ place, moved }: PinAddress) {
    if (!place || !engaged) return;
    onAddress?.(place.address, moved ? 'refresh' : 'fill-empty');
  }

  // ── No token: Leaflet, as before ──
  let locating = $state(false);
  let locateError = $state<string | null>(null);
  let leafletCenter = $state<{ lat: number; lng: number } | null>(null);
  $effect.pre(() => {
    void center;
    leafletCenter = null;
  });
  async function locate() {
    locating = true;
    locateError = null;
    const r = await locateDevice();
    locating = false;
    if (!r.ok) {
      locateError = locateFailureMessage(r.reason);
      return;
    }
    const at = { lat: Math.round(r.lat * 1e6) / 1e6, lng: Math.round(r.lng * 1e6) / 1e6 };
    leafletCenter = at;
    onMove({ at, source: 'gps' });
  }
</script>

{#if mapbox}
  <div class={cn('flex flex-col gap-3', inset)} data-testid="guest-address-map">
    {#if searching}
      <div bind:this={searchBox}>
        <Field.Root>
          <Field.Label>{m.store_dlv_search_label()}</Field.Label>
          <PlaceSearch
            token={mapbox.token}
            bias={{ proximity: outlet ?? center, country: 'IN' }}
            placeholder={m.store_dlv_search_placeholder()}
            onPick={pick}
          />
        </Field.Root>
      </div>
    {:else}
      <Button variant="outline" class="h-12 justify-start gap-2 rounded-full text-muted-foreground" onclick={openSearch}>
        <Icon name="search" size={20} />
        {m.store_dlv_search_open()}
      </Button>
    {/if}
    <PinPicker
      token={mapbox.token}
      style={mapbox.style || null}
      center={mapCenter}
      zoom={picked || precise ? 17 : wideZoom}
      label={m.store_location_label()}
      geocoder={geocoder ?? undefined}
      placeLabel={picked?.label ?? null}
      onSettle={settle}
      onAddress={addressed}
      class={className}
    >
      {#snippet markers()}
        {#if outlet}<MapMarker at={outlet} tone="foreground" label={m.store_map_outlet()} />{/if}
      {/snippet}
    </PinPicker>
  </div>
{:else}
  <div class="relative">
    <CenterPinMap center={leafletCenter ?? center} {precise} {wideZoom} {outlet} onMove={(at) => onMove({ at, source: 'pin' })} class={className} />
    <Button
      variant="secondary"
      size="sm"
      class="absolute right-3 bottom-3 z-[600] gap-2 rounded-full shadow-md"
      onclick={locate}
      disabled={locating}
    >
      <Icon name="locate" size={16} />
      {locating ? m.store_location_finding() : m.store_location_use_mine()}
    </Button>
  </div>
  {#if locateError}<p class="pt-2 text-sm text-destructive" role="alert">{locateError}</p>{/if}
{/if}

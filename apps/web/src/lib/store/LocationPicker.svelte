<script lang="ts">
  import { locateDevice, locateFailureMessage } from './locate-device';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { mapboxSetup } from '$lib/maps/provider';
  import LeafletPinMap from './LeafletPinMap.svelte';
  import MapboxPinMap from './MapboxPinMap.svelte';

  /**
   * The location pin (PRD 06 ONL-FR-65, D14): a map with a draggable pin,
   * tap to move it, arrow keys to nudge it, and "Use my location" (asked
   * only on tap). If the map fails, "Use my location" still works.
   *
   * The map is Leaflet (`LeafletPinMap`) unless the caller opts in with
   * `mapbox` and a Mapbox token is set (MAP-1: the business location in
   * Settings; MAP-3/MAP-4 move the other callers): then `MapboxPinMap`,
   * which loads the map only when the person asks to move the pin.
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
    /** Draw with Mapbox when a token is configured (else Leaflet). */
    mapbox?: boolean;
  }

  let {
    value,
    onChange,
    readonly = false,
    class: className = 'h-56',
    label: labelProp,
    hint,
    mapbox = false,
  }: Props = $props();
  const label = $derived(labelProp ?? m.store_location_label());
  const setup = $derived(mapbox ? mapboxSetup() : null);

  const NUDGE = 0.00018; // ~20 m

  let tilesFailed = $state(false);
  let locating = $state(false);
  let locateError = $state<string | null>(null);

  function set(at: LatLng) {
    onChange({ lat: Math.round(at.lat * 1e6) / 1e6, lng: Math.round(at.lng * 1e6) / 1e6 });
  }

  async function locate() {
    locating = true;
    locateError = null;
    const r = await locateDevice();
    locating = false;
    if (!r.ok) {
      locateError = locateFailureMessage(r.reason);
      return;
    }
    set({ lat: r.lat, lng: r.lng });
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
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    set({ lat: value.lat + move[0], lng: value.lng + move[1] });
  }
</script>

<div class="flex flex-col gap-3">
  <!-- Keys from the focused map bubble here: the arrow keys nudge the pin. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="relative isolate overflow-hidden rounded-2xl border border-border bg-muted" onkeydown={nudge}>
    {#if setup}
      <MapboxPinMap
        {setup}
        {value}
        onPick={set}
        {readonly}
        class={className}
        label={readonly ? label : m.store_location_map_keys({ label })}
        hint={hint ?? m.store_location_tap()}
      />
    {:else}
      <LeafletPinMap
        {value}
        onPick={set}
        {readonly}
        class={className}
        label={readonly ? label : m.store_location_help({ label })}
        hint={hint ?? m.store_location_tap()}
        onTilesFailed={() => (tilesFailed = true)}
      />
    {/if}
  </div>
  {#if !readonly}
    <div class="flex flex-wrap items-center gap-3">
      <Button variant="outline" class="gap-2 rounded-full" onclick={locate} disabled={locating}>
        <Icon name="locate" size={20} />
        {locating ? m.store_location_finding() : m.store_location_use_mine()}
      </Button>
      <p class="text-sm text-success" aria-live="polite">
        {#if value}{m.store_location_pinned()}{/if}
      </p>
    </div>
    {#if tilesFailed}
      <p class="text-sm text-muted-foreground">
        {m.store_location_tiles_failed()}
      </p>
    {/if}
    {#if locateError}<p class="text-sm text-destructive" role="alert">{locateError}</p>{/if}
  {/if}
</div>

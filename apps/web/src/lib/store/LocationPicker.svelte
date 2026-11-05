<script lang="ts">
  import { locateDevice, locateFailureMessage } from './locate-device';
  import { Button, Icon } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import LeafletPinMap from './LeafletPinMap.svelte';

  /**
   * The location pin (PRD 06 ONL-FR-65, D14): a map with a draggable pin,
   * tap to move it, arrow keys to nudge it, and "Use my location" (asked
   * only on tap). If the map fails, "Use my location" still works.
   *
   * The map is Leaflet (`LeafletPinMap`; with a Mapbox token it draws
   * Mapbox raster tiles, MAP-1). The Mapbox surfaces use `LocationField` /
   * `PinPicker` from `@ocopus/ui/maps` instead (MAP-2: Settings › General;
   * MAP-4 moves the guest callers).
   */
  interface LatLng {
    lat: number;
    lng: number;
  }

  interface Props {
    value: LatLng | null;
    /**
     * The new pin; `how` says whether it came from "Use my location" (`gps`,
     * with the fix's accuracy) or a tap, drag or nudge (`pin`). MAP-3 stores it.
     */
    onChange: (at: LatLng, how: { source: 'gps' | 'pin'; accuracyM: number | null }) => void;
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

  const NUDGE = 0.00018; // ~20 m
  const PINNED = { source: 'pin', accuracyM: null } as const;

  let tilesFailed = $state(false);
  let locating = $state(false);
  let locateError = $state<string | null>(null);

  function set(at: LatLng, how: { source: 'gps' | 'pin'; accuracyM: number | null } = PINNED) {
    onChange({ lat: Math.round(at.lat * 1e6) / 1e6, lng: Math.round(at.lng * 1e6) / 1e6 }, how);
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
    set({ lat: r.lat, lng: r.lng }, { source: 'gps', accuracyM: r.accuracy });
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
  <div
    class="relative isolate overflow-hidden rounded-2xl border border-border bg-muted"
    onkeydown={nudge}
  >
    <LeafletPinMap
      {value}
      onPick={set}
      {readonly}
      class={className}
      label={readonly ? label : m.store_location_help({ label })}
      hint={hint ?? m.store_location_tap()}
      onTilesFailed={() => (tilesFailed = true)}
    />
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

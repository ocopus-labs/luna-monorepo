<script lang="ts">
  import { Skeleton, cn } from '@ocopus/ui';
  import type { LatLng } from '@ocopus/ui/maps';
  import { mapboxSetup } from '$lib/maps/provider';
  import TrackerMapLeaflet from './TrackerMapLeaflet.svelte';

  /**
   * The delivery tracker's map (MAP-5): Mapbox GL when the deploy has a
   * token (`TrackerMapGl`, its own chunk with the engine: route line, eased
   * rider), else the Leaflet map as before (no route: Directions needs
   * Mapbox). Both show the drop area, the outlet and the rider only while
   * the API shares it.
   */
  interface Props {
    area: LatLng;
    outlet?: LatLng | null;
    rider?: LatLng | null;
    path?: LatLng[] | null;
    summary?: string | null;
    class?: string;
  }

  let { area, outlet = null, rider = null, path = null, summary = null, class: className = '' }: Props = $props();

  const mapbox = mapboxSetup();
</script>

{#if mapbox}
  {#await import('./TrackerMapGl.svelte')}
    <div class={cn('relative bg-muted', className)}>
      <Skeleton class="size-full rounded-none" />
    </div>
  {:then { default: TrackerMapGl }}
    <TrackerMapGl
      token={mapbox.token}
      style={mapbox.style || null}
      {area}
      {outlet}
      {rider}
      {path}
      {summary}
      class={className}
    />
  {/await}
{:else}
  <TrackerMapLeaflet {area} {outlet} {rider} class={className} />
{/if}

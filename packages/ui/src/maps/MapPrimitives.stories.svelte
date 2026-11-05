<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import MapView from './MapView.svelte';
  import MapMarker from './MapMarker.svelte';
  import RouteLine from './RouteLine.svelte';
  import ZoneLayer from './ZoneLayer.svelte';

  /** MAP-2: markers, a route and zones in token colours (needs `STORYBOOK_MAPBOX_TOKEN`). */
  const { Story } = defineMeta({
    title: 'Maps/Primitives',
    component: MapView,
    tags: ['autodocs'],
  });

  const token = (import.meta.env.STORYBOOK_MAPBOX_TOKEN as string | undefined) ?? '';
  const OUTLET = { lat: 18.559, lng: 73.7868 };
  const RIDER = { lat: 18.5525, lng: 73.7995 };
  const PATH = [OUTLET, { lat: 18.5572, lng: 73.7915 }, { lat: 18.5541, lng: 73.7951 }, RIDER];
  const ZONE = [
    { lat: 18.575, lng: 73.77 },
    { lat: 18.575, lng: 73.81 },
    { lat: 18.54, lng: 73.815 },
    { lat: 18.538, lng: 73.772 },
  ];
</script>

<Story name="Delivery view">
  {#snippet template()}
    <MapView
      {token}
      center={OUTLET}
      zoom={13.6}
      label="Delivery map"
      class="h-96 w-full rounded-2xl"
    >
      <ZoneLayer ring={ZONE} label="Delivery zone A" tone="success" />
      <ZoneLayer
        circle={{ center: OUTLET, radiusM: 1500 }}
        label="Free delivery, up to 1.5 km"
        tone="info"
        dashed
      />
      <RouteLine path={PATH} label="Route from the outlet to the rider, 1.8 km" />
      <MapMarker at={OUTLET} label="Outlet" shape="pin" onclick={() => {}} />
      <MapMarker at={RIDER} label="Rider (live)" pulse />
    </MapView>
  {/snippet}
</Story>

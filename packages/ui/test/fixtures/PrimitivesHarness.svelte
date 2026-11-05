<script lang="ts">
  import MapView from '../../src/maps/MapView.svelte';
  import MapMarker from '../../src/maps/MapMarker.svelte';
  import RouteLine from '../../src/maps/RouteLine.svelte';
  import ZoneLayer from '../../src/maps/ZoneLayer.svelte';

  let { onMarker }: { onMarker?: () => void } = $props();
  const PUNE = { lat: 18.5204, lng: 73.8567 };
  const RIDER = { lat: 18.53, lng: 73.86 };
</script>

<MapView
  token="pk.eyJ1IjoibHVuYSJ9.abc-DEF_123"
  center={PUNE}
  zoom={14}
  label="Delivery map"
  class="h-64"
>
  <ZoneLayer
    circle={{ center: PUNE, radiusM: 3000 }}
    label="Delivery zone, up to 3 km"
    tone="success"
  />
  <RouteLine path={[PUNE, RIDER]} label="Route from the outlet to the rider, 1.4 km" />
  <MapMarker at={PUNE} label="Outlet" shape="pin" onclick={onMarker} />
  <MapMarker at={RIDER} label="Rider" tone="info" pulse />
</MapView>

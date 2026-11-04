<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import MapView from './MapView.svelte';

  /**
   * MAP-1: the Mapbox host. The live stories need a public token in
   * `STORYBOOK_MAPBOX_TOKEN` (never committed); without one they show the
   * failure state, which is also what a missing or secret token looks like.
   * "Leh" is the India-boundary check (worldview IN; docs/legal/india-map-boundary.md).
   */
  const { Story } = defineMeta({ title: 'Maps/MapView', component: MapView, tags: ['autodocs'] });

  const token = (import.meta.env.STORYBOOK_MAPBOX_TOKEN as string | undefined) ?? '';
  const PUNE = { lat: 18.5204, lng: 73.8567 };
</script>

<Story
  name="Show on tap"
  args={{ token, center: PUNE, zoom: 16, label: 'Outlet location', start: 'interaction', class: 'h-64 w-full' }}
/>

<Story name="Live" args={{ token, center: PUNE, zoom: 15, label: 'Outlet location', class: 'h-80 w-full' }} />

<Story
  name="India boundary (Leh)"
  args={{ token, center: { lat: 35.2, lng: 76.8 }, zoom: 5, label: 'Northern India', class: 'h-96 w-full' }}
/>

<Story
  name="India boundary (Arunachal)"
  args={{ token, center: { lat: 28, lng: 93.8 }, zoom: 5.2, label: 'North-east India', class: 'h-96 w-full' }}
/>

<Story
  name="India boundary (whole country)"
  args={{ token, center: { lat: 23, lng: 80 }, zoom: 3.6, label: 'India', class: 'h-[36rem] w-full' }}
/>

<Story
  name="No token"
  args={{ token: '', center: PUNE, zoom: 16, label: 'Outlet location', class: 'h-64 w-full' }}
/>

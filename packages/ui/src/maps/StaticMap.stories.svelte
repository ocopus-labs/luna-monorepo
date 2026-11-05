<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import StaticMap from './StaticMap.svelte';

  /** MAP-2: a Static Images preview (needs `STORYBOOK_MAPBOX_TOKEN`); zoom below 12 never draws. */
  const { Story } = defineMeta({
    title: 'Maps/StaticMap',
    component: StaticMap,
    tags: ['autodocs'],
  });

  const token = (import.meta.env.STORYBOOK_MAPBOX_TOKEN as string | undefined) ?? '';
  const BANER = { lat: 18.559, lng: 73.7868 };
  const address = 'Gopal Hari Deshmukh Marg 45, Baner, Pune 411045, Maharashtra';
</script>

<Story
  name="Preview"
  args={{ token, center: BANER, zoom: 16, address, class: 'h-48 w-full max-w-xl rounded-2xl' }}
/>

<Story
  name="Too wide (placeholder)"
  args={{ token, center: BANER, zoom: 8, address, class: 'h-48 w-full max-w-xl rounded-2xl' }}
/>

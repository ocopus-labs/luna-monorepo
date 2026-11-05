<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import PinPicker from './PinPicker.svelte';

  /**
   * MAP-2: a fixed centre pin; move the map. Needs `STORYBOOK_MAPBOX_TOKEN`
   * (else the map's failure state). "Location blocked" fakes a denied
   * permission so the state can be seen without changing the browser.
   */
  const { Story } = defineMeta({
    title: 'Maps/PinPicker',
    component: PinPicker,
    tags: ['autodocs'],
  });

  const token = (import.meta.env.STORYBOOK_MAPBOX_TOKEN as string | undefined) ?? '';
  const BANER = { lat: 18.559, lng: 73.7868 };
  const denied = async () => ({ ok: false as const, reason: 'denied' as const });
</script>

<Story
  name="Baner, Pune"
  args={{ token, center: BANER, zoom: 17, label: 'Outlet location', class: 'h-80 w-full' }}
/>

<Story
  name="Location blocked"
  args={{
    token,
    center: BANER,
    zoom: 16,
    label: 'Outlet location',
    locate: denied,
    locateOnStart: true,
    class: 'h-72 w-full',
  }}
/>

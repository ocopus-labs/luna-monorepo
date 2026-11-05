<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import LocationFieldStory from './LocationFieldStory.svelte';

  /**
   * MAP-2: the one location control: search, confirm the pin, edit the
   * prefilled parts. Needs `STORYBOOK_MAPBOX_TOKEN`; "Typed only" is the
   * no-token form.
   */
  const { Story } = defineMeta({
    title: 'Maps/LocationField',
    component: LocationFieldStory,
    tags: ['autodocs'],
  });

  const label = 'Outlet location';
  const token = (import.meta.env.STORYBOOK_MAPBOX_TOKEN as string | undefined) ?? '';
</script>

<Story name="Empty" args={{ token, label }} />
<Story name="Prefilled (Baner)" args={{ token, label, prefilled: true }} />
<Story name="Business address parts" args={{ token, label, prefilled: true, business: true }} />
<Story name="Typed only (no token)" args={{ token: '', label }} />

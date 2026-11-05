<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import PlaceSearch from './PlaceSearch.svelte';
  import type { PlaceClient } from './geocode';

  /**
   * MAP-2: place search on Mapbox Search Box. "Live (Pune)" needs a public
   * token in `STORYBOOK_MAPBOX_TOKEN` (never committed); "Sample results"
   * works without one.
   */
  const { Story } = defineMeta({
    title: 'Maps/PlaceSearch',
    component: PlaceSearch,
    tags: ['autodocs'],
  });

  const token = (import.meta.env.STORYBOOK_MAPBOX_TOKEN as string | undefined) ?? '';
  const PUNE = { lat: 18.5204, lng: 73.8567 };

  const sample: PlaceClient = {
    suggest: async () => [
      {
        id: 'a',
        name: 'Hotel Neelayam',
        detail: 'Sai Empire, Baner Rd, Pune, 411021, India',
        kind: 'poi',
      },
      { id: 'b', name: 'Baner Road', detail: 'Mulshi, 411045, India', kind: 'street' },
      { id: 'c', name: 'Baner Gaon', detail: 'Pune, Maharashtra, India', kind: 'neighborhood' },
    ],
    retrieve: async () => ({
      placeId: 'a',
      at: { lat: 18.5597, lng: 73.79 },
      name: 'Hotel Neelayam',
      label: 'Hotel Neelayam, Sai Empire, Baner Rd, Pune 411021',
      address: {
        line1: 'Sai Empire, Baner Rd',
        landmark: 'Hotel Neelayam',
        area: 'Baner',
        city: 'Pune',
        state: '',
        pincode: '411021',
        country: 'IN',
      },
    }),
    reverse: async () => null,
  };
</script>

<Story
  name="Live (Pune)"
  args={{ token, bias: { country: 'IN', proximity: PUNE }, onPick: () => {}, class: 'max-w-md' }}
/>

<Story name="Sample results" args={{ client: sample, onPick: () => {}, class: 'max-w-md' }} />

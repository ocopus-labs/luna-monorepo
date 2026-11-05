<script lang="ts">
  import LocationField from './LocationField.svelte';
  import { emptyLocation, type LocationValue } from './location';

  /** Story host for `LocationField`: holds the value and prints its output. */
  let {
    token,
    label,
    prefilled = false,
    business = false,
  }: { token: string; label: string; prefilled?: boolean; business?: boolean } = $props();

  const BANER: LocationValue = {
    address: {
      line1: 'Gopal Hari Deshmukh Marg 45',
      landmark: 'Opposite Baner Gaon bus stop',
      area: 'Baner Gaon',
      city: 'Pune',
      state: 'Maharashtra',
      pincode: '411045',
    },
    at: { lat: 18.559, lng: 73.7868 },
    placeId: null,
    source: 'pin',
    accuracyM: null,
  };
  // svelte-ignore state_referenced_locally
  let value = $state<LocationValue>(prefilled ? BANER : emptyLocation());
  const output = $derived(
    JSON.stringify({
      at: value.at,
      placeId: value.placeId,
      source: value.source,
      accuracyM: value.accuracyM,
    }),
  );
</script>

<div class="flex max-w-2xl flex-col gap-6">
  <LocationField
    {value}
    onChange={(v) => (value = v)}
    {token}
    {label}
    bias={{ country: 'IN', proximity: { lat: 18.5204, lng: 73.8567 } }}
    fields={business ? ['line1', 'city', 'state', 'pincode'] : undefined}
  />
  <pre class="overflow-x-auto rounded-lg bg-muted p-3 text-xs text-muted-foreground">{output}</pre>
</div>

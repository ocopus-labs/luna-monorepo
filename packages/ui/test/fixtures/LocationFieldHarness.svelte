<script lang="ts">
  import LocationField from '../../src/maps/LocationField.svelte';
  import { emptyLocation, type AddressPart, type LocationValue } from '../../src/maps/location';
  import type { PlaceClient, ReverseGeocoder } from '../../src/maps/geocode';
  import type { LocateResult } from '../../src/maps/locate';

  interface Props {
    token?: string;
    client?: PlaceClient;
    geocoder?: ReverseGeocoder;
    locate?: () => Promise<LocateResult>;
    initial?: LocationValue;
    fields?: readonly AddressPart[];
    errors?: Partial<Record<AddressPart, string>>;
    onValue?: (v: LocationValue) => void;
  }
  let { token = '', client, geocoder, locate, initial, fields, errors, onValue }: Props = $props();
  // svelte-ignore state_referenced_locally
  let value = $state<LocationValue>(initial ?? emptyLocation());
</script>

<LocationField
  {value}
  onChange={(v) => {
    value = v;
    onValue?.(v);
  }}
  {token}
  {client}
  {geocoder}
  {locate}
  {fields}
  {errors}
  label="Outlet location"
  bias={{ country: 'IN', proximity: { lat: 18.5204, lng: 73.8567 } }}
>
  {#snippet fallbackMap()}<p>Fallback map</p>{/snippet}
</LocationField>

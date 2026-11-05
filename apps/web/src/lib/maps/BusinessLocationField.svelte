<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { LocationField } from '@ocopus/ui/maps';
  import { page } from '$app/state';
  import LocationPicker from '$lib/store/LocationPicker.svelte';
  import {
    BUSINESS_ADDRESS_FIELDS,
    fromLocationValue,
    toLocationValue,
    withFallbackPin,
    type BusinessLocation,
  } from './business-location';
  import { mapboxSetup } from './provider';
  import { recentPlacesStore } from './recent-places';

  /**
   * A business's or an outlet's location (MAP-3): the shared `LocationField`
   * (search → confirm the pin → address parts) with the business's search
   * bias and recents, and the Leaflet `LocationPicker` under typed fields
   * when the deploy has no Mapbox token. Onboarding, Settings › General and
   * HQ › Outlets all use it, so a pin is set and stored the same way.
   */
  interface Props {
    value: BusinessLocation;
    onChange: (next: BusinessLocation) => void;
    /** The map's name ("Outlet location"). */
    label: string;
    errors?: { line1?: string; city?: string; state?: string; pincode?: string };
    disabled?: boolean;
    /** Recents are kept per user and business; none before the business exists. */
    businessId?: string | null;
    /** The line over the fallback map before a pin is dropped. */
    fallbackHint?: string;
  }

  let {
    value,
    onChange,
    label,
    errors = {},
    disabled = false,
    businessId = null,
    fallbackHint,
  }: Props = $props();

  const mapbox = mapboxSetup();
  const userId = $derived(page.data.user?.id as string | undefined);
  const recent = $derived(userId && businessId ? recentPlacesStore(userId, businessId) : null);
</script>

<LocationField
  value={toLocationValue(value)}
  onChange={(v) => onChange(fromLocationValue(v, value))}
  token={mapbox?.token ?? ''}
  style={mapbox?.style ?? null}
  bias={{ country: 'IN', proximity: value.pin }}
  {label}
  fields={BUSINESS_ADDRESS_FIELDS}
  {errors}
  {disabled}
  {recent}
>
  {#snippet fallbackMap()}
    <LocationPicker
      value={value.pin}
      onChange={(at, how) => onChange(withFallbackPin(value, at, how))}
      readonly={disabled}
      {label}
      hint={fallbackHint ?? m.settings_u4_general_pin_tap()}
      class="h-56"
    />
  {/snippet}
</LocationField>

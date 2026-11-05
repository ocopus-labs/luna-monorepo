import { LAUNCH_CONFIG, isLocationSource, type StoredLocationSource } from '@ocopus/domain/browser';
import type { AddressFields, LocationValue } from '@ocopus/ui/maps';

/**
 * A business's (or an outlet's) location as the staff forms edit it
 * (MAP-3): the address parts the API stores, the pin, and how the pin was
 * set. No Mapbox place id: it is never stored (temporary-use results), so
 * it lives only inside the field while a search pick is being confirmed.
 */
export interface BusinessLocation {
  street: string;
  city: string;
  state: string;
  postalCode: string;
  pin: { lat: number; lng: number } | null;
  /** How the pin was set; null = unknown (set before MAP-3) or no pin. */
  source: StoredLocationSource | null;
  /** A GPS fix's accuracy in metres. */
  accuracyM: number | null;
}

export function emptyBusinessLocation(): BusinessLocation {
  return {
    street: '',
    city: '',
    state: '',
    postalCode: '',
    pin: null,
    source: null,
    accuracyM: null,
  };
}

/** The parts `LocationField` shows for a business: line 1, city, state, pincode. */
export const BUSINESS_ADDRESS_FIELDS = ['line1', 'city', 'state', 'pincode'] as const;

export function locationAddress(l: BusinessLocation): AddressFields {
  return {
    line1: l.street,
    landmark: '',
    area: '',
    city: l.city,
    state: l.state,
    pincode: l.postalCode,
  };
}

/**
 * The field's value. A pin set before MAP-3 (or by the re-geocode script)
 * shows as a pin; the field only reports a new source once it is moved.
 */
export function toLocationValue(l: BusinessLocation): LocationValue {
  return {
    address: locationAddress(l),
    at: l.pin,
    placeId: null,
    source: isLocationSource(l.source) ? l.source : l.pin ? 'pin' : 'typed',
    accuracyM: l.accuracyM,
  };
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * The field's output back into the form. `keep` is the location before the
 * change: when the pin didn't move, its stored source stays (an edit to the
 * street isn't a new pin).
 */
export function fromLocationValue(v: LocationValue, keep: BusinessLocation): BusinessLocation {
  const pin = v.at ? { lat: round6(v.at.lat), lng: round6(v.at.lng) } : null;
  return {
    street: v.address.line1,
    city: v.address.city,
    state: v.address.state,
    postalCode: v.address.pincode,
    pin,
    ...(samePin(pin, keep.pin)
      ? { source: keep.source, accuracyM: keep.accuracyM }
      : pinSource(pin, v.source, v.accuracyM)),
  };
}

/** Both set and equal (a pin that didn't move keeps its stored source). */
function samePin(a: BusinessLocation['pin'], b: BusinessLocation['pin']): boolean {
  return !!a && !!b && a.lat === b.lat && a.lng === b.lng;
}

/** The Leaflet fallback's pin (no token): a tap/drag (`pin`) or "Use my location" (`gps`). */
export function withFallbackPin(
  l: BusinessLocation,
  at: { lat: number; lng: number },
  how: { source: 'gps' | 'pin'; accuracyM: number | null },
): BusinessLocation {
  return { ...l, pin: at, ...pinSource(at, how.source, how.accuracyM) };
}

function pinSource(
  pin: BusinessLocation['pin'],
  source: StoredLocationSource,
  accuracyM: number | null,
): Pick<BusinessLocation, 'source' | 'accuracyM'> {
  if (!pin) return { source: null, accuracyM: null };
  return { source, accuracyM: source === 'gps' ? accuracyM : null };
}

/**
 * The `address` body the API takes (`AddressDto`). The API rewrites the
 * whole address, so the pin and its source always go back with it (a save
 * without them would drop the pin distance bands need).
 */
export function addressBody(l: BusinessLocation, country: string = LAUNCH_CONFIG.defaultCountry) {
  const street = l.street.trim();
  return {
    ...(street ? { street } : {}),
    city: l.city.trim(),
    state: l.state,
    postalCode: l.postalCode.trim(),
    country,
    ...(l.pin
      ? {
          lat: l.pin.lat,
          lng: l.pin.lng,
          ...(l.source ? { source: l.source } : {}),
          ...(l.source === 'gps' && l.accuracyM !== null
            ? { accuracyM: Math.round(l.accuracyM) }
            : {}),
        }
      : {}),
  };
}

/** The saved location of a business record (Settings, onboarding, HQ). */
export function businessLocationOf(a: {
  street: string;
  city: string;
  state: string;
  postalCode: string;
  pin?: { lat: number; lng: number } | null;
  lat?: number | null;
  lng?: number | null;
  source: StoredLocationSource | null;
  accuracyM: number | null;
}): BusinessLocation {
  const pin = a.pin ?? (a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null);
  return {
    street: a.street,
    city: a.city,
    state: a.state,
    postalCode: a.postalCode,
    pin,
    source: pin ? a.source : null,
    accuracyM: pin ? a.accuracyM : null,
  };
}

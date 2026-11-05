import type { LatLng } from './config';
import type { GeocodedAddress, LocationSource } from './geocode';

/**
 * `LocationField`'s value and its prefill rules (MAP-2), pure so they are
 * tested on their own.
 *
 * `placeId`, `source` and `accuracyM` are component output only for now:
 * storing them on the business or an address is MAP-3's migration.
 */
export const ADDRESS_PARTS = ['line1', 'landmark', 'area', 'city', 'state', 'pincode'] as const;
export type AddressPart = (typeof ADDRESS_PARTS)[number];
export type AddressFields = Record<AddressPart, string>;

export interface LocationValue {
  address: AddressFields;
  at: LatLng | null;
  /** Mapbox's id of the place picked in search, else null. */
  placeId: string | null;
  source: LocationSource;
  /** GPS accuracy in metres when `source` is `gps`. */
  accuracyM: number | null;
}

export const emptyAddress = (): AddressFields => ({
  line1: '',
  landmark: '',
  area: '',
  city: '',
  state: '',
  pincode: '',
});

export const emptyLocation = (): LocationValue => ({
  address: emptyAddress(),
  at: null,
  placeId: null,
  source: 'typed',
  accuracyM: null,
});

/**
 * A geocoded address shaped to the parts a form shows: a hidden `area` joins
 * line 1 ("Gopal Hari Deshmukh Marg 45, Baner"); a hidden `landmark` is
 * dropped (for a business it is usually its own name).
 */
export function shapeAddress(g: GeocodedAddress, shown: readonly AddressPart[]): AddressFields {
  const out: AddressFields = {
    line1: withArea(g, shown),
    landmark: g.landmark,
    area: g.area,
    city: g.city,
    state: g.state,
    pincode: g.pincode,
  };
  for (const part of ADDRESS_PARTS) if (part !== 'line1' && !shown.includes(part)) out[part] = '';
  return out;
}

/** Line 1, with the area added when the form has no area field (and line 1 doesn't name it). */
function withArea(g: GeocodedAddress, shown: readonly AddressPart[]): string {
  if (shown.includes('area') || !g.area) return g.line1;
  if (g.line1.toLowerCase().includes(g.area.toLowerCase())) return g.line1;
  return [g.line1, g.area].filter(Boolean).join(', ');
}

export type FillMode =
  /** A new place was picked in search: take every part the geocoder knows. */
  | 'replace'
  /** The person moved the pin: refresh the parts they haven't typed over. */
  | 'refresh'
  /** More detail for the same spot: fill only the empty parts. */
  | 'fill-empty';

/**
 * Merge a geocoded address into the form. `auto` is what the last prefill
 * put in each part: a part still equal to it (or empty) wasn't edited.
 * Returns the new fields and the new `auto`, and which parts changed.
 */
export function prefill(
  current: AddressFields,
  incoming: AddressFields,
  auto: Partial<AddressFields>,
  mode: FillMode,
): { fields: AddressFields; auto: Partial<AddressFields>; changed: AddressPart[] } {
  const fields = { ...current };
  const nextAuto = { ...auto };
  const changed: AddressPart[] = [];
  for (const part of ADDRESS_PARTS) {
    const value = incoming[part].trim();
    const now = current[part].trim();
    if (value === now || !takes(mode, value, now, auto[part])) continue;
    fields[part] = value;
    nextAuto[part] = value;
    changed.push(part);
  }
  return { fields, auto: nextAuto, changed };
}

/** Does a geocoded value replace what the part holds now? */
function takes(mode: FillMode, value: string, now: string, autoValue: string | undefined): boolean {
  // Untouched: empty, or still what the last prefill wrote.
  const untouched = !now || now === (autoValue ?? '').trim();
  if (mode === 'fill-empty') return !now && !!value;
  if (mode === 'replace') return !!value || untouched;
  return untouched;
}

/** The address as one line (the static map's alt text, the read-only view). */
export function addressLine(a: AddressFields): string {
  const cityPin = [a.city, a.pincode].filter(Boolean).join(' ');
  return [a.line1, a.landmark, a.area, cityPin, a.state]
    .map((p) => p.trim())
    .filter(Boolean)
    .join(', ');
}

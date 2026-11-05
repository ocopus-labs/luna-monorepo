import { prefill, type AddressFields, type FillMode, type GeocodedAddress } from '@ocopus/ui/maps';
import type { AddressDraft } from './AddressFields.svelte';

/**
 * A guest's delivery address from the map (MAP-4): what the geocoder says
 * about the spot under the pin fills the guest's form, never over what they
 * typed (MAP-2's `prefill` rules).
 *
 * - **House or flat (line 1) is never prefilled.** The rider needs the
 *   door, which no geocoder knows; a street there would look finished.
 * - The street and the area go to **Area** ("Baner Rd, Baner"); then city,
 *   state and pincode. **Landmark stays the guest's**: a Mapbox place name
 *   would be stored with the address without the guest choosing it (and
 *   Search Box results are for temporary use); the picker still shows
 *   "Near Hotel Sai" while they set the pin.
 *
 * Only address text and the point ever go to Mapbox (`geocode.ts`); this
 * file only reads what came back.
 */

/** What the last prefill wrote, per part (equal = not typed over since). */
export type GuestAutoFill = Partial<AddressFields>;

const clean = (s: string) => s.trim();

/** "Baner Rd" + "Baner" → "Baner Rd, Baner"; a part once ("12, Baner" + "Baner" → "12, Baner"). */
function areaLine(g: GeocodedAddress): string {
  const street = clean(g.line1);
  const area = clean(g.area);
  if (!area) return street;
  const parts = street.toLowerCase().split(',').map(clean);
  if (parts.includes(area.toLowerCase())) return street;
  return [street, area].filter(Boolean).join(', ');
}

const toFields = (d: AddressDraft): AddressFields => ({
  line1: '',
  landmark: d.landmark,
  area: d.line2,
  city: d.city,
  state: d.state,
  pincode: d.pincode,
});

/** The geocode as the guest form's parts (line 1 left to the guest). */
export function guestFields(g: GeocodedAddress): AddressFields {
  return {
    line1: '',
    landmark: '',
    area: areaLine(g),
    city: clean(g.city),
    state: clean(g.state),
    pincode: clean(g.pincode),
  };
}

/**
 * Merge a geocode into the draft. `replace`: a search pick (take what it
 * knows); `refresh`: the guest moved the pin (refresh untouched parts);
 * `fill-empty`: more detail for the same spot.
 */
export function prefillGuestAddress(
  draft: AddressDraft,
  g: GeocodedAddress,
  auto: GuestAutoFill,
  mode: FillMode,
): { draft: AddressDraft; auto: GuestAutoFill; changed: boolean } {
  const r = prefill(toFields(draft), guestFields(g), auto, mode);
  return {
    draft: {
      ...draft,
      line2: r.fields.area,
      landmark: r.fields.landmark,
      city: r.fields.city,
      state: r.fields.state,
      pincode: r.fields.pincode,
    },
    auto: r.auto,
    changed: r.changed.length > 0,
  };
}

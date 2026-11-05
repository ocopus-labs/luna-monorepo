import { describe, expect, it } from 'vitest';
import type { LocationValue } from '@ocopus/ui/maps';
import {
  addressBody,
  businessLocationOf,
  emptyBusinessLocation,
  fromLocationValue,
  toLocationValue,
  withFallbackPin,
  type BusinessLocation,
} from './business-location';

/** MAP-3: the business location between the form, the field and the API. */
const saved: BusinessLocation = {
  street: 'Baner Rd',
  city: 'Pune',
  state: 'Maharashtra',
  postalCode: '411045',
  pin: { lat: 18.55912, lng: 73.78644 },
  source: 'geocoded',
  accuracyM: null,
};
const value = (patch: Partial<LocationValue>): LocationValue => ({
  ...toLocationValue(saved),
  ...patch,
});

describe('business location', () => {
  it('shows a stored pin as a pin, whatever set it', () => {
    expect(toLocationValue(saved)).toMatchObject({ at: saved.pin, source: 'pin', placeId: null });
    expect(toLocationValue({ ...saved, source: 'gps' }).source).toBe('gps');
    expect(toLocationValue(emptyBusinessLocation()).source).toBe('typed');
  });

  it('keeps the stored source while the pin stays put', () => {
    const next = fromLocationValue(
      value({ address: { ...toLocationValue(saved).address, line1: 'Baner Road 45' } }),
      saved,
    );
    expect(next).toMatchObject({ street: 'Baner Road 45', source: 'geocoded', pin: saved.pin });
  });

  it('takes the new source when the pin moves, and drops the place id', () => {
    const next = fromLocationValue(
      value({
        at: { lat: 18.5601234567, lng: 73.7801 },
        source: 'search',
        placeId: 'dXJuOm1ieHBvaTo',
        accuracyM: null,
      }),
      saved,
    );
    expect(next).toEqual({
      ...saved,
      pin: { lat: 18.560123, lng: 73.7801 },
      source: 'search',
      accuracyM: null,
    });
    expect(next).not.toHaveProperty('placeId');
  });

  it('keeps an accuracy only for a GPS fix, and nothing without a pin', () => {
    const gps = fromLocationValue(
      value({ at: { lat: 18.6, lng: 73.7 }, source: 'gps', accuracyM: 25 }),
      saved,
    );
    expect(gps).toMatchObject({ source: 'gps', accuracyM: 25 });
    const none = fromLocationValue(value({ at: null, source: 'typed' }), saved);
    expect(none).toMatchObject({ pin: null, source: null, accuracyM: null });
  });

  it('the Leaflet fallback reports a tap or "Use my location"', () => {
    expect(
      withFallbackPin(saved, { lat: 1, lng: 2 }, { source: 'gps', accuracyM: 40 }),
    ).toMatchObject({ pin: { lat: 1, lng: 2 }, source: 'gps', accuracyM: 40 });
    expect(
      withFallbackPin(saved, { lat: 1, lng: 2 }, { source: 'pin', accuracyM: 40 }),
    ).toMatchObject({ source: 'pin', accuracyM: null });
  });

  it('sends the whole address back, with the pin and its source', () => {
    expect(addressBody({ ...saved, source: 'gps', accuracyM: 12.4 })).toEqual({
      street: 'Baner Rd',
      city: 'Pune',
      state: 'Maharashtra',
      postalCode: '411045',
      country: 'IN',
      lat: 18.55912,
      lng: 73.78644,
      source: 'gps',
      accuracyM: 12,
    });
    expect(addressBody({ ...saved, pin: null, source: null })).toEqual({
      street: 'Baner Rd',
      city: 'Pune',
      state: 'Maharashtra',
      postalCode: '411045',
      country: 'IN',
    });
    expect(addressBody({ ...saved, source: null })).not.toHaveProperty('source');
  });

  it('reads a saved business either way it carries the pin', () => {
    const base = {
      street: '',
      city: '',
      state: '',
      postalCode: '',
      source: 'pin' as const,
      accuracyM: null,
    };
    expect(businessLocationOf({ ...base, lat: 1, lng: 2 }).pin).toEqual({ lat: 1, lng: 2 });
    expect(businessLocationOf({ ...base, pin: { lat: 3, lng: 4 } }).pin).toEqual({
      lat: 3,
      lng: 4,
    });
    expect(businessLocationOf({ ...base, lat: null, lng: null })).toMatchObject({
      pin: null,
      source: null,
    });
  });
});

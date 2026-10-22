import { describe, expect, it } from 'vitest';
import {
  DELIVERY_STATUSES,
  DELIVERY_TRANSITIONS,
  SETTABLE_DELIVERY_STATUSES,
  canMoveDelivery,
  fromGeoJsonRing,
  fromLeafletLatLng,
  normalizeDriverPhone,
  normalizeRing,
  parseRing,
  pointInRing,
  ringProblem,
  ringSelfIntersects,
  ringsOverlap,
  toGeoJsonRing,
  toLeafletLatLng,
  vehicleLabel,
  type LatLng,
} from '../src';

// A tall, thin zone in Bengaluru: 0.10° of latitude by 0.01° of longitude.
// Not symmetric about lat = lng, so swapped axes can't pass (G3, CUS-15).
const TALL: LatLng[] = [
  [12.9, 77.6],
  [13.0, 77.6],
  [13.0, 77.61],
  [12.9, 77.61],
];

describe('delivery transitions', () => {
  it('covers every status and only moves forward', () => {
    for (const s of DELIVERY_STATUSES) expect(DELIVERY_TRANSITIONS[s]).toBeDefined();
    expect(canMoveDelivery('pending', 'assigned')).toBe(true);
    expect(canMoveDelivery('assigned', 'picked_up')).toBe(true);
    expect(canMoveDelivery('in_transit', 'delivered')).toBe(true);
    expect(canMoveDelivery('assigned', 'delivered')).toBe(false);
    expect(canMoveDelivery('delivered', 'failed')).toBe(false);
    expect(canMoveDelivery('cancelled', 'assigned')).toBe(false);
  });

  it('never lets a client set cancelled', () => {
    expect(SETTABLE_DELIVERY_STATUSES).not.toContain('cancelled');
  });
});

describe('LatLng converters', () => {
  it('round-trips through GeoJSON order', () => {
    const geo = toGeoJsonRing(TALL);
    expect(geo[0]).toEqual([77.6, 12.9]);
    expect(geo).toHaveLength(TALL.length + 1);
    expect(geo[geo.length - 1]).toEqual(geo[0]);
    expect(fromGeoJsonRing(geo)).toEqual(TALL);
  });

  it('round-trips through Leaflet objects', () => {
    expect(toLeafletLatLng([12.9, 77.6])).toEqual({ lat: 12.9, lng: 77.6 });
    expect(fromLeafletLatLng({ lat: 12.9, lng: 77.6 })).toEqual([12.9, 77.6]);
  });
});

describe('pointInRing axis order', () => {
  it('matches a point inside the tall zone and rejects its lat/lng mirror', () => {
    const inside: LatLng = [12.95, 77.605];
    expect(pointInRing(inside, TALL)).toBe(true);
    expect(pointInRing([inside[1], inside[0]], TALL)).toBe(false);
    // Inside the latitude band but east of the thin strip.
    expect(pointInRing([12.95, 77.62], TALL)).toBe(false);
  });
});

describe('ring validation', () => {
  it('collapses duplicate consecutive vertices and a closing vertex', () => {
    expect(normalizeRing([[1, 1], [1, 1], [1, 2], [2, 2], [1, 1]])).toEqual([
      [1, 1],
      [1, 2],
      [2, 2],
    ]);
  });

  it('rejects a bow tie', () => {
    const bowTie: LatLng[] = [
      [0, 0],
      [1, 1],
      [1, 0],
      [0, 1],
    ];
    expect(ringSelfIntersects(bowTie)).toBe(true);
    expect(ringProblem(bowTie)).toBe('self_intersects');
    expect(ringSelfIntersects(TALL)).toBe(false);
    expect(ringProblem(TALL)).toBeNull();
  });

  it('rejects too few points and bad coordinates', () => {
    expect(ringProblem([[0, 0], [1, 1]])).toBe('too_few');
    expect(ringProblem([[0, 0], [1, 1], [100, 1]])).toBe('invalid');
    expect(parseRing([[0, 0], [1, 'x']])).toBeNull();
    expect(parseRing([[0, 0], [1, 1], [1, 0]])).toHaveLength(3);
  });

  it('flags a collinear triangle', () => {
    expect(ringSelfIntersects([[0, 0], [1, 1], [2, 2]])).toBe(true);
  });
});

describe('ringsOverlap', () => {
  const square = (lat: number, lng: number, size: number): LatLng[] => [
    [lat, lng],
    [lat + size, lng],
    [lat + size, lng + size],
    [lat, lng + size],
  ];

  it('detects crossing edges and containment', () => {
    expect(ringsOverlap(square(0, 0, 2), square(1, 1, 2))).toBe(true);
    expect(ringsOverlap(square(0, 0, 4), square(1, 1, 1))).toBe(true);
    expect(ringsOverlap(square(1, 1, 1), square(0, 0, 4))).toBe(true);
    expect(ringsOverlap(square(0, 0, 1), square(0, 0, 1))).toBe(true);
  });

  it('allows touching edges and separate zones', () => {
    expect(ringsOverlap(square(0, 0, 1), square(0, 1, 1))).toBe(false);
    expect(ringsOverlap(square(0, 0, 1), square(5, 5, 1))).toBe(false);
    expect(ringsOverlap(square(0, 0, 1), square(1, 1, 1))).toBe(false);
  });
});

describe('drivers', () => {
  it('normalises Indian numbers to E.164', () => {
    expect(normalizeDriverPhone('98765 43210')).toBe('+919876543210');
    expect(normalizeDriverPhone('098765-43210')).toBe('+919876543210');
    expect(normalizeDriverPhone('+91 98765 43210')).toBe('+919876543210');
    expect(normalizeDriverPhone('919876543210')).toBe('+919876543210');
    expect(normalizeDriverPhone('+44 20 7946 0958')).toBe('+442079460958');
  });

  it('rejects implausible numbers', () => {
    expect(normalizeDriverPhone('12345')).toBeNull();
    expect(normalizeDriverPhone('5876543210')).toBeNull();
    expect(normalizeDriverPhone('+91 12345 67890')).toBeNull();
    expect(normalizeDriverPhone('')).toBeNull();
  });

  it('labels vehicles and passes unknown values through', () => {
    expect(vehicleLabel('scooter')).toBe('Scooter');
    expect(vehicleLabel('tuk-tuk')).toBe('tuk-tuk');
    expect(vehicleLabel(null)).toBe('');
  });
});

import { BadRequestException } from '@nestjs/common';
import {
  findZoneForPoint,
  isPointInPolygon,
  resolveDeliveryCharge,
} from './delivery-zone-charge';

/**
 * A tall, thin zone: 1° of latitude by 0.1° of longitude, far from the lat=lng
 * diagonal. A point inside it and its mirror (lat and lng swapped) tell the
 * axes apart (CUS-15).
 */
const TALL: [number, number][] = [
  [18.0, 73.8],
  [19.0, 73.8],
  [19.0, 73.9],
  [18.0, 73.9],
];

describe('isPointInPolygon: [lat, lng] axes (CUS-15)', () => {
  it('matches a point inside the tall zone', () => {
    expect(isPointInPolygon({ lat: 18.5, lng: 73.85 }, TALL)).toBe(true);
  });

  it('does not match the mirrored point', () => {
    expect(isPointInPolygon({ lat: 73.85, lng: 18.5 }, TALL)).toBe(false);
  });

  it('does not match a point east of the zone at the same latitude', () => {
    expect(isPointInPolygon({ lat: 18.5, lng: 74.2 }, TALL)).toBe(false);
  });

  it('rejects a degenerate polygon', () => {
    expect(isPointInPolygon({ lat: 18.5, lng: 73.85 }, TALL.slice(0, 2))).toBe(
      false,
    );
  });

  it('findZoneForPoint returns the containing zone', () => {
    const zones = [
      {
        id: 'far',
        polygon: [
          [0, 0],
          [0, 1],
          [1, 1],
          [1, 0],
        ],
      },
      { id: 'tall', polygon: TALL },
    ];
    expect(findZoneForPoint(zones, { lat: 18.2, lng: 73.81 })?.id).toBe('tall');
  });
});

describe('resolveDeliveryCharge (BE-24)', () => {
  const zone = {
    id: 'z-1',
    name: 'Kothrud',
    polygon: TALL,
    deliveryFee: '40.00',
    minOrderAmount: '200.00',
    estimatedMinutes: 35,
  };
  const prismaWith = (zones: unknown[], bands: unknown[] = []) => ({
    deliveryZone: { findMany: jest.fn().mockResolvedValue(zones) },
    deliveryBand: { findMany: jest.fn().mockResolvedValue(bands) },
  });
  const inside = { lat: 18.5, lng: 73.85 };

  it('charges the matched zone fee', async () => {
    const prisma = prismaWith([zone]);
    const charge = await resolveDeliveryCharge(
      prisma as never,
      'r-1',
      inside,
      250,
    );
    expect(charge).toEqual({
      fee: 40,
      source: 'zone',
      zoneId: 'z-1',
      zoneName: 'Kothrud',
      bandId: null,
      bandMaxKm: null,
      distanceKm: null,
      estimatedMinutes: 35,
      minOrderAmount: 200,
    });
    expect(prisma.deliveryZone.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'r-1', isActive: true },
      }),
    );
  });

  it('no zones set up: fee 0 and no pin needed', async () => {
    const charge = await resolveDeliveryCharge(
      prismaWith([]) as never,
      'r-1',
      undefined,
      10,
    );
    expect(charge.fee).toBe(0);
    expect(charge.zoneId).toBeNull();
  });

  it.each([
    ['DELIVERY_LOCATION_REQUIRED', undefined, 250],
    ['DELIVERY_OUT_OF_ZONE', { lat: 73.85, lng: 18.5 }, 250],
    ['DELIVERY_BELOW_MINIMUM', inside, 150],
  ])('refuses with %s', async (code, location, subtotal) => {
    const err = await resolveDeliveryCharge(
      prismaWith([zone]) as never,
      'r-1',
      location,
      subtotal,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as BadRequestException).getResponse()).toMatchObject({ code });
  });
});

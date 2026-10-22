import { BadRequestException } from '@nestjs/common';
import { resolveDeliveryCharge } from './delivery-zone-charge';

/**
 * CX5 (plan §4.7): distance bands from the outlet's pin, straight-line km.
 * Outlet at Shaniwar Wada, Pune; 1 km north ≈ 1/111.195 ° of latitude.
 */
describe('resolveDeliveryCharge: distance bands (CX5)', () => {
  const outlet = { coordinates: { lat: 18.5195, lng: 73.8553 } };
  const north = (km: number) => ({
    lat: 18.5195 + km / 111.195,
    lng: 73.8553,
  });
  const band = (
    id: string,
    maxKm: number,
    fee: string,
    min = '0.00',
    extra = 10,
  ) => ({
    id,
    maxKm: { toString: () => String(maxKm), valueOf: () => maxKm },
    fee,
    minOrder: min,
    extraMinutes: extra,
    isActive: true,
  });
  const bands = [
    band('b3', 3, '20.00', '150.00', 15),
    band('b6', 6, '45.00', '300.00', 25),
  ];
  const prisma = (zones: unknown[] = []) => ({
    deliveryZone: { findMany: jest.fn().mockResolvedValue(zones) },
    deliveryBand: { findMany: jest.fn().mockResolvedValue(bands) },
  });
  const codeOf = (e: unknown) =>
    (e as BadRequestException).getResponse() as Record<string, unknown>;

  it('charges the nearest band covering the distance, with its minutes', async () => {
    const c = await resolveDeliveryCharge(
      prisma() as never,
      'r-1',
      north(2),
      500,
      outlet,
    );
    expect(c).toMatchObject({
      source: 'band',
      bandId: 'b3',
      bandMaxKm: 3,
      fee: 20,
      estimatedMinutes: 15,
      minOrderAmount: 150,
      zoneId: null,
    });
    expect(c.distanceKm).toBeCloseTo(2, 1);
    const far = await resolveDeliveryCharge(
      prisma() as never,
      'r-1',
      north(5),
      500,
      outlet,
    );
    expect(far).toMatchObject({ bandId: 'b6', fee: 45 });
  });

  it('scopes both lookups to the business and active rows', async () => {
    const p = prisma();
    await resolveDeliveryCharge(p as never, 'r-1', north(2), 500, outlet);
    expect(p.deliveryBand.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'r-1', isActive: true },
      }),
    );
    expect(p.deliveryZone.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { restaurantId: 'r-1', isActive: true },
      }),
    );
  });

  it('beyond the last band is out of the area', async () => {
    const err = await resolveDeliveryCharge(
      prisma() as never,
      'r-1',
      north(7),
      500,
      outlet,
    ).catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({ code: 'DELIVERY_OUT_OF_ZONE' });
  });

  it('below the band minimum is refused with the minimum', async () => {
    const err = await resolveDeliveryCharge(
      prisma() as never,
      'r-1',
      north(5),
      299,
      outlet,
    ).catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({
      code: 'DELIVERY_BELOW_MINIMUM',
      details: { minOrderAmount: 300, bandMaxKm: 6 },
    });
  });

  it('a polygon zone wins over a band', async () => {
    const zone = {
      id: 'z-1',
      name: 'Old city',
      polygon: [
        [18.5, 73.84],
        [18.56, 73.84],
        [18.56, 73.87],
        [18.5, 73.87],
      ],
      deliveryFee: '10.00',
      minOrderAmount: '0.00',
      estimatedMinutes: 20,
    };
    const c = await resolveDeliveryCharge(
      prisma([zone]) as never,
      'r-1',
      north(2),
      500,
      outlet,
    );
    expect(c).toMatchObject({
      source: 'zone',
      zoneId: 'z-1',
      fee: 10,
      bandId: null,
    });
  });

  it('bands without an outlet pin match nothing (never a free delivery)', async () => {
    const err = await resolveDeliveryCharge(
      prisma() as never,
      'r-1',
      north(1),
      500,
      {},
    ).catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({ code: 'DELIVERY_OUT_OF_ZONE' });
  });

  it('bands alone still need a pin', async () => {
    const err = await resolveDeliveryCharge(
      prisma() as never,
      'r-1',
      undefined,
      500,
      outlet,
    ).catch((e: unknown) => e);
    expect(codeOf(err)).toMatchObject({ code: 'DELIVERY_LOCATION_REQUIRED' });
  });

  it('a pin-only lookup (subtotal null) skips the minimum', async () => {
    const c = await resolveDeliveryCharge(
      prisma() as never,
      'r-1',
      north(5),
      null,
      outlet,
    );
    expect(c.fee).toBe(45);
  });
});

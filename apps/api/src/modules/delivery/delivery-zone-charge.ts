import { BadRequestException } from '@nestjs/common';
import {
  haversineKm,
  matchDeliveryBand,
  parseRing,
  pointInRing,
  storefrontMapPoint,
} from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * Delivery zones and distance bands: which area a pin is in, and the
 * server-side delivery fee (BE-24, CX5).
 *
 * A zone's `polygon` is stored as `[lat, lng][]` (≥ 3 vertices, implicitly
 * closed). A band is "up to `maxKm` km from the outlet's pin", matched on
 * straight-line (haversine) distance (plan §4.7). When both exist, a polygon
 * match wins. A customer's location is a map pin `{lat, lng}` (decision
 * 2026-10-06). Plain functions so the order paths (POS, online) can use them
 * inside their own services without a module dependency.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * Ray casting with y = latitude and x = longitude (one implementation, in
 * `@ocopus/domain`, shared with the web's zone editor).
 *
 * CUS-15: this used to compare latitudes against the point's longitude (and
 * vice versa), so any zone that wasn't symmetric about the lat = lng diagonal
 * matched the wrong points.
 */
export function isPointInPolygon(
  point: LatLng,
  polygon: ReadonlyArray<readonly [number, number]>,
): boolean {
  const ring = parseRing(polygon);
  if (!ring) return false;
  return pointInRing([point.lat, point.lng], ring);
}

export function findZoneForPoint<T extends { polygon: unknown }>(
  zones: readonly T[],
  point: LatLng,
): T | null {
  for (const zone of zones) {
    if (isPointInPolygon(point, zone.polygon as [number, number][])) {
      return zone;
    }
  }
  return null;
}

export interface DeliveryCharge {
  /** The fee to charge before GST: the matched zone's or band's, or 0 when the business has neither. */
  fee: number;
  /** What matched: a polygon zone, a distance band, or nothing configured. */
  source: 'zone' | 'band' | 'none';
  zoneId: string | null;
  zoneName: string | null;
  bandId: string | null;
  /** The matched band's reach, km. */
  bandMaxKm: number | null;
  /** Straight-line km from the outlet's pin, when both pins are known. */
  distanceKm: number | null;
  /** Minutes on the road (zone ETA, or the band's extra minutes). */
  estimatedMinutes: number | null;
  minOrderAmount: number | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function validPin(location: LatLng | null | undefined): location is LatLng {
  return (
    !!location &&
    Number.isFinite(location.lat) &&
    Number.isFinite(location.lng) &&
    Math.abs(location.lat) <= 90 &&
    Math.abs(location.lng) <= 180
  );
}

const outOfArea = () =>
  new BadRequestException({
    code: 'DELIVERY_OUT_OF_ZONE',
    message: 'We don’t deliver to this location yet.',
  });

/**
 * The delivery fee for a pin, from the business's active zones and bands.
 *
 * - Neither configured: the business doesn't use areas; fee 0, no pin needed.
 * - Otherwise the pin is required (`DELIVERY_LOCATION_REQUIRED`); a zone
 *   containing it wins; else the nearest band covering its distance from the
 *   outlet's pin; else `DELIVERY_OUT_OF_ZONE`. Bands without an outlet pin
 *   can't be measured, so they match nothing (never a free delivery).
 * - The order subtotal must reach the matched minimum
 *   (`DELIVERY_BELOW_MINIMUM`, `details.minOrderAmount`).
 *
 * `subtotal` null skips the minimum check (a pin-only fee lookup).
 * `outletAddress` is `Restaurant.address` (its pin is the band centre).
 */
export async function resolveDeliveryCharge(
  prisma: Pick<PrismaService, 'deliveryZone' | 'deliveryBand'>,
  businessId: string,
  location: LatLng | null | undefined,
  subtotal: number | null,
  outletAddress?: unknown,
): Promise<DeliveryCharge> {
  const [zones, bandRows] = await Promise.all([
    prisma.deliveryZone.findMany({
      where: { restaurantId: businessId, isActive: true },
      orderBy: { name: 'asc' },
    }),
    prisma.deliveryBand.findMany({
      where: { restaurantId: businessId, isActive: true },
      orderBy: { maxKm: 'asc' },
    }),
  ]);
  if (zones.length === 0 && bandRows.length === 0) {
    return {
      fee: 0,
      source: 'none',
      zoneId: null,
      zoneName: null,
      bandId: null,
      bandMaxKm: null,
      distanceKm: null,
      estimatedMinutes: null,
      minOrderAmount: null,
    };
  }
  if (!validPin(location)) {
    throw new BadRequestException({
      code: 'DELIVERY_LOCATION_REQUIRED',
      message: 'Drop a pin on the delivery address so we can check delivery.',
    });
  }
  const outlet = storefrontMapPoint(outletAddress);
  // Matched on the exact distance (the web's band preview does the same);
  // rounded only for display.
  const exactKm = outlet
    ? haversineKm([outlet.lat, outlet.lng], [location.lat, location.lng])
    : null;
  const distanceKm = exactKm !== null ? round2(exactKm) : null;

  let charge: DeliveryCharge;
  const zone = findZoneForPoint(zones, location);
  if (zone) {
    charge = {
      fee: round2(Number(zone.deliveryFee)),
      source: 'zone',
      zoneId: zone.id,
      zoneName: zone.name,
      bandId: null,
      bandMaxKm: null,
      distanceKm,
      estimatedMinutes: zone.estimatedMinutes,
      minOrderAmount: round2(Number(zone.minOrderAmount)),
    };
  } else {
    const bands = bandRows.map((b) => ({ ...b, maxKm: Number(b.maxKm) }));
    const band = exactKm !== null ? matchDeliveryBand(bands, exactKm) : null;
    if (!band) throw outOfArea();
    charge = {
      fee: round2(Number(band.fee)),
      source: 'band',
      zoneId: null,
      zoneName: null,
      bandId: band.id,
      bandMaxKm: band.maxKm,
      distanceKm,
      estimatedMinutes: band.extraMinutes > 0 ? band.extraMinutes : null,
      minOrderAmount: round2(Number(band.minOrder)),
    };
  }

  const min = charge.minOrderAmount ?? 0;
  if (subtotal !== null && min > 0 && subtotal < min) {
    const where = charge.zoneName ?? `${charge.bandMaxKm} km`;
    throw new BadRequestException({
      code: 'DELIVERY_BELOW_MINIMUM',
      message: `Delivery to ${charge.zoneName ?? 'this address'} needs an order of at least ${min}.`,
      details: {
        minOrderAmount: min,
        zoneName: charge.zoneName ?? where,
        ...(charge.bandId && { bandMaxKm: charge.bandMaxKm }),
      },
    });
  }
  return charge;
}

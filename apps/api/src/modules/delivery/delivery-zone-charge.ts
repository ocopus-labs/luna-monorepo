import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * Delivery zones: point-in-polygon and the server-side delivery fee (BE-24).
 *
 * A zone's `polygon` is stored as `[lat, lng][]` (≥ 3 vertices, implicitly
 * closed). A customer's location is a map pin `{lat, lng}` (decision
 * 2026-10-06). Plain functions so the order paths (POS, online) can use them
 * inside their own services without a module dependency.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * Ray casting with y = latitude and x = longitude: a horizontal ray from the
 * point counts edge crossings; odd means inside.
 *
 * CUS-15: this used to compare latitudes against the point's longitude (and
 * vice versa), so any zone that wasn't symmetric about the lat = lng diagonal
 * matched the wrong points.
 */
export function isPointInPolygon(
  point: LatLng,
  polygon: ReadonlyArray<readonly [number, number]>,
): boolean {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  const { lat: y, lng: x } = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [yi, xi] = polygon[i];
    const [yj, xj] = polygon[j];
    const crosses =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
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
  /** The fee to charge: the matched zone's fee, or 0 when no zones exist. */
  fee: number;
  zoneId: string | null;
  zoneName: string | null;
  estimatedMinutes: number | null;
  minOrderAmount: number | null;
}

/**
 * The delivery fee for a pin, from the business's active zones.
 *
 * - No active zones: the business doesn't use zones; fee 0, no pin needed.
 * - Zones exist: the pin is required (`DELIVERY_LOCATION_REQUIRED`), must fall
 *   in a zone (`DELIVERY_OUT_OF_ZONE`), and the order subtotal must reach the
 *   zone's minimum (`DELIVERY_BELOW_MINIMUM`, `details.minOrderAmount`).
 *
 * `subtotal` null skips the minimum check (a pin-only fee lookup).
 */
export async function resolveDeliveryCharge(
  prisma: Pick<PrismaService, 'deliveryZone'>,
  businessId: string,
  location: LatLng | null | undefined,
  subtotal: number | null,
): Promise<DeliveryCharge> {
  const zones = await prisma.deliveryZone.findMany({
    where: { restaurantId: businessId, isActive: true },
    orderBy: { name: 'asc' },
  });
  if (zones.length === 0) {
    return {
      fee: 0,
      zoneId: null,
      zoneName: null,
      estimatedMinutes: null,
      minOrderAmount: null,
    };
  }
  if (
    !location ||
    !Number.isFinite(location.lat) ||
    !Number.isFinite(location.lng)
  ) {
    throw new BadRequestException({
      code: 'DELIVERY_LOCATION_REQUIRED',
      message: 'Drop a pin on the delivery address so we can check delivery.',
    });
  }
  const zone = findZoneForPoint(zones, location);
  if (!zone) {
    throw new BadRequestException({
      code: 'DELIVERY_OUT_OF_ZONE',
      message: 'We don’t deliver to this location yet.',
    });
  }
  const minOrderAmount = Number(zone.minOrderAmount);
  if (subtotal !== null && minOrderAmount > 0 && subtotal < minOrderAmount) {
    throw new BadRequestException({
      code: 'DELIVERY_BELOW_MINIMUM',
      message: `Delivery to ${zone.name} needs an order of at least ${minOrderAmount}.`,
      details: { minOrderAmount, zoneName: zone.name },
    });
  }
  return {
    fee: Number(zone.deliveryFee),
    zoneId: zone.id,
    zoneName: zone.name,
    estimatedMinutes: zone.estimatedMinutes,
    minOrderAmount,
  };
}

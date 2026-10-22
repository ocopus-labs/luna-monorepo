import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BAND_PROBLEM_MESSAGES,
  DELIVERY_LIMITS,
  RING_PROBLEM_MESSAGES,
  bandsProblem,
  normalizeRing,
  parseRing,
  ringProblem,
  ringsOverlap,
  storefrontMapPoint,
  type LatLng,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { DeliveryBandInputDto } from './dto';
import {
  findZoneForPoint,
  resolveDeliveryCharge,
} from './delivery-zone-charge';

/** Zone fields as the service takes them (money as number or decimal string). */
export interface ZoneInput {
  name?: string;
  polygon?: unknown;
  deliveryFee?: number | string;
  minOrderAmount?: number | string;
  estimatedMinutes?: number;
  isActive?: boolean;
}

/**
 * A money amount as the decimal string Prisma stores (BE-DLV-06): ≥ 0, at
 * most 2 decimals, at most 99,999,999.99. Numbers read as their decimal
 * string, so `40.123` is refused rather than rounded.
 */
export function moneyString(value: number | string, field: string): string {
  const s = typeof value === 'number' ? String(value) : String(value).trim();
  if (!DELIVERY_LIMITS.moneyPattern.test(s)) {
    throw new BadRequestException(
      `${field} must be an amount with at most 2 decimals, like "40" or "40.50"`,
    );
  }
  return s;
}

/**
 * A zone outline as stored (BE-DLV-04): `[lat, lng]` points in range,
 * rounded to 6 dp with consecutive duplicates collapsed, 3–200 points, not
 * crossing itself. One geometry module (`@ocopus/domain`) with the web.
 */
export function checkedRing(polygon: unknown): LatLng[] {
  const parsed = parseRing(polygon);
  const ring = parsed ? normalizeRing(parsed) : null;
  const problem = ring ? ringProblem(ring) : 'invalid';
  if (!ring || problem) {
    const p = problem ?? 'invalid';
    throw new BadRequestException({
      code: 'DELIVERY_ZONE_INVALID_POLYGON',
      message: RING_PROBLEM_MESSAGES[p],
      details: { problem: p },
    });
  }
  return ring;
}

@Injectable()
export class DeliveryZoneService {
  private readonly logger = new Logger(DeliveryZoneService.name);

  constructor(private prisma: PrismaService) {}

  /**
   * Refuse an outline that shares area with another active zone (BE-DLV-05,
   * D12): touching edges are fine; the first overlapping zone is named.
   */
  private async assertNoOverlap(
    businessId: string,
    ring: LatLng[],
    exceptZoneId?: string,
  ) {
    const others = await this.prisma.deliveryZone.findMany({
      where: {
        restaurantId: businessId,
        isActive: true,
        ...(exceptZoneId && { id: { not: exceptZoneId } }),
      },
      select: { id: true, name: true, polygon: true },
    });
    for (const other of others) {
      const otherRing = parseRing(other.polygon);
      if (otherRing && ringsOverlap(ring, normalizeRing(otherRing))) {
        throw new BadRequestException({
          code: 'DELIVERY_ZONE_OVERLAP',
          message: `This zone overlaps ${other.name}. Zones can touch but not overlap.`,
          details: { zoneId: other.id, zoneName: other.name },
        });
      }
    }
  }

  async createZone(businessId: string, dto: ZoneInput) {
    const ring = checkedRing(dto.polygon);
    await this.assertNoOverlap(businessId, ring);
    const zone = await this.prisma.deliveryZone.create({
      data: {
        restaurantId: businessId,
        name: String(dto.name ?? '').trim(),
        polygon: ring as unknown as object,
        deliveryFee: moneyString(dto.deliveryFee ?? 0, 'deliveryFee'),
        minOrderAmount: moneyString(dto.minOrderAmount ?? 0, 'minOrderAmount'),
        estimatedMinutes: dto.estimatedMinutes ?? 30,
      },
    });

    this.logger.log(
      `Delivery zone created: ${zone.id} for business ${businessId}`,
    );
    return zone;
  }

  async updateZone(businessId: string, zoneId: string, dto: ZoneInput) {
    const zone = await this.prisma.deliveryZone.findFirst({
      where: { id: zoneId, restaurantId: businessId },
    });

    if (!zone) {
      throw new NotFoundException('Delivery zone not found');
    }

    const ring =
      dto.polygon !== undefined ? checkedRing(dto.polygon) : undefined;
    const willBeActive = dto.isActive ?? zone.isActive;
    if (willBeActive && (ring || (dto.isActive === true && !zone.isActive))) {
      const current = ring ?? parseRing(zone.polygon);
      if (current) await this.assertNoOverlap(businessId, current, zoneId);
    }

    const updated = await this.prisma.deliveryZone.update({
      where: { id: zoneId },
      data: {
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(ring && { polygon: ring as unknown as object }),
        ...(dto.deliveryFee !== undefined && {
          deliveryFee: moneyString(dto.deliveryFee, 'deliveryFee'),
        }),
        ...(dto.minOrderAmount !== undefined && {
          minOrderAmount: moneyString(dto.minOrderAmount, 'minOrderAmount'),
        }),
        ...(dto.estimatedMinutes !== undefined && {
          estimatedMinutes: dto.estimatedMinutes,
        }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });

    return updated;
  }

  async getZones(businessId: string) {
    return this.prisma.deliveryZone.findMany({
      where: { restaurantId: businessId, isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  // ==================== Distance bands (CX5) ====================

  async getBands(businessId: string) {
    const bands = await this.prisma.deliveryBand.findMany({
      where: { restaurantId: businessId, isActive: true },
      orderBy: { maxKm: 'asc' },
    });
    return bands.map((b) => DeliveryZoneService.presentBand(b));
  }

  static presentBand(b: {
    id: string;
    maxKm: unknown;
    fee: unknown;
    minOrder: unknown;
    extraMinutes: number;
    sort: number;
  }) {
    return {
      id: b.id,
      maxKm: Number(b.maxKm),
      fee: Number(b.fee).toFixed(2),
      minOrder: Number(b.minOrder).toFixed(2),
      extraMinutes: b.extraMinutes,
      sort: b.sort,
    };
  }

  /**
   * `PUT …/delivery/bands` (plan §12.3): save the whole list, nearest first.
   * At most 6, reaches strictly increasing within (0, 50] km, and the
   * business needs a map pin (bands are measured from it). Rows keep their
   * ids when edited; bands left out are deactivated, never deleted, so a
   * delivery priced by one keeps its reference. One transaction, audited.
   */
  async replaceBands(
    businessId: string,
    input: DeliveryBandInputDto[],
    actorId: string | null,
  ) {
    const bands = input.map((b) => ({
      ...b,
      maxKm: Math.round(Number(b.maxKm) * 100) / 100,
    }));
    const problem = bandsProblem(bands);
    if (problem) {
      throw new BadRequestException({
        code: 'DELIVERY_BANDS_INVALID',
        message: BAND_PROBLEM_MESSAGES[problem],
        details: { problem },
      });
    }
    if (bands.length > 0) {
      const business = await this.prisma.restaurant.findUnique({
        where: { id: businessId },
        select: { address: true },
      });
      if (!storefrontMapPoint(business?.address)) {
        throw new BadRequestException({
          code: 'DELIVERY_OUTLET_PIN_REQUIRED',
          message:
            'Distance bands are measured from your business’s map pin. Set it in Settings › Business first.',
        });
      }
    }

    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.deliveryBand.findMany({
        where: { restaurantId: businessId, isActive: true },
        select: { id: true },
      });
      const existingIds = new Set(existing.map((b) => b.id));
      const keep = new Set<string>();
      for (const [sort, b] of bands.entries()) {
        const data = {
          maxKm: b.maxKm.toFixed(2),
          fee: moneyString(b.fee, 'fee'),
          minOrder: moneyString(b.minOrder, 'minOrder'),
          extraMinutes: b.extraMinutes,
          sort,
          isActive: true,
        };
        if (b.id && existingIds.has(b.id)) {
          await tx.deliveryBand.updateMany({
            where: { id: b.id, restaurantId: businessId },
            data,
          });
          keep.add(b.id);
        } else {
          await tx.deliveryBand.create({
            data: { restaurantId: businessId, ...data },
          });
        }
      }
      const retired = [...existingIds].filter((id) => !keep.has(id));
      if (retired.length > 0) {
        await tx.deliveryBand.updateMany({
          where: { restaurantId: businessId, id: { in: retired } },
          data: { isActive: false },
        });
      }
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actorId,
          action: 'delivery.bands_updated',
          resource: 'delivery_band',
          details: {
            bands: bands.map((b) => ({
              maxKm: b.maxKm,
              fee: b.fee,
              minOrder: b.minOrder,
              extraMinutes: b.extraMinutes,
            })),
          } as object,
        },
      });
      return tx.deliveryBand.findMany({
        where: { restaurantId: businessId, isActive: true },
        orderBy: { maxKm: 'asc' },
      });
    });
    return saved.map((b) => DeliveryZoneService.presentBand(b));
  }

  // ==================== Lookups ====================

  /** The first active zone containing the point (`[lat, lng]` polygons). */
  findZoneForPoint<T extends { polygon: unknown }>(
    zones: T[],
    lat: number,
    lng: number,
  ): T | null {
    return findZoneForPoint(zones, { lat, lng });
  }

  async findZoneForPointByBusiness(
    businessId: string,
    lat: number,
    lng: number,
  ) {
    const zones = await this.prisma.deliveryZone.findMany({
      where: { restaurantId: businessId, isActive: true },
    });

    return this.findZoneForPoint(zones, lat, lng);
  }

  /**
   * The fee for a pin (`GET delivery/fee`, the zone editor's "Test a
   * point", BE-DLV-13): zones first, then bands. Null when the business
   * doesn't deliver there (or doesn't have delivery switched on).
   */
  async calculateDeliveryFee(businessId: string, lat: number, lng: number) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { enabledFeatures: true, address: true },
    });
    if (!business?.enabledFeatures?.includes('delivery')) return null;
    try {
      const charge = await resolveDeliveryCharge(
        this.prisma,
        businessId,
        { lat, lng },
        null,
        business.address,
      );
      if (charge.source === 'none') return null;
      return {
        zoneId: charge.zoneId,
        zoneName: charge.zoneName,
        bandId: charge.bandId,
        bandMaxKm: charge.bandMaxKm,
        distanceKm: charge.distanceKm,
        deliveryFee: charge.fee.toFixed(2),
        minOrderAmount: (charge.minOrderAmount ?? 0).toFixed(2),
        estimatedMinutes: charge.estimatedMinutes,
      };
    } catch (error) {
      if (error instanceof BadRequestException) return null;
      throw error;
    }
  }
}

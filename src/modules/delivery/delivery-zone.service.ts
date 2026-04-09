import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateZoneDto } from './dto';

@Injectable()
export class DeliveryZoneService {
  private readonly logger = new Logger(DeliveryZoneService.name);

  constructor(private prisma: PrismaService) {}

  async createZone(businessId: string, dto: CreateZoneDto) {
    const zone = await this.prisma.deliveryZone.create({
      data: {
        restaurantId: businessId,
        name: dto.name,
        polygon: dto.polygon,
        deliveryFee: dto.deliveryFee,
        minOrderAmount: dto.minOrderAmount,
        estimatedMinutes: dto.estimatedMinutes,
      },
    });

    this.logger.log(
      `Delivery zone created: ${zone.id} for business ${businessId}`,
    );
    return zone;
  }

  async updateZone(
    businessId: string,
    zoneId: string,
    dto: Partial<CreateZoneDto> & { isActive?: boolean },
  ) {
    const zone = await this.prisma.deliveryZone.findFirst({
      where: { id: zoneId, restaurantId: businessId },
    });

    if (!zone) {
      throw new NotFoundException('Delivery zone not found');
    }

    const updated = await this.prisma.deliveryZone.update({
      where: { id: zoneId },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.polygon !== undefined && { polygon: dto.polygon }),
        ...(dto.deliveryFee !== undefined && { deliveryFee: dto.deliveryFee }),
        ...(dto.minOrderAmount !== undefined && {
          minOrderAmount: dto.minOrderAmount,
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

  /**
   * Point-in-polygon check using the ray casting algorithm.
   * Polygon is stored as a JSON array of [lat, lng] coordinate pairs.
   */
  findZoneForPoint<T extends { polygon: unknown }>(
    zones: T[],
    lat: number,
    lng: number,
  ): T | null {
    for (const zone of zones) {
      const polygon = zone.polygon as [number, number][];
      if (this.isPointInPolygon(lat, lng, polygon)) {
        return zone;
      }
    }
    return null;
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

  async calculateDeliveryFee(businessId: string, lat: number, lng: number) {
    const zone = await this.findZoneForPointByBusiness(businessId, lat, lng);

    if (!zone) {
      return null;
    }

    return {
      zoneId: zone.id,
      zoneName: zone.name,
      deliveryFee: zone.deliveryFee,
      minOrderAmount: zone.minOrderAmount,
      estimatedMinutes: zone.estimatedMinutes,
    };
  }

  /**
   * Ray casting algorithm for point-in-polygon detection.
   * Casts a ray from the point to the right and counts how many
   * polygon edges it crosses. An odd count means the point is inside.
   */
  private isPointInPolygon(
    lat: number,
    lng: number,
    polygon: [number, number][],
  ): boolean {
    let inside = false;
    const n = polygon.length;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const [yi, xi] = polygon[i];
      const [yj, xj] = polygon[j];

      const intersect =
        yi > lng !== yj > lng &&
        lat < ((xj - xi) * (lng - yi)) / (yj - yi) + xi;

      if (intersect) {
        inside = !inside;
      }
    }

    return inside;
  }
}

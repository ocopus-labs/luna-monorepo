import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateZoneDto } from './dto';
import { findZoneForPoint } from './delivery-zone-charge';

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
}

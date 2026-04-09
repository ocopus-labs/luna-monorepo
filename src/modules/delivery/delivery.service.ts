import * as crypto from 'crypto';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateDriverDto, UpdateDriverDto } from './dto';

const VALID_TRANSITIONS: Record<string, string[]> = {
  pending: ['assigned'],
  assigned: ['picked_up', 'failed'],
  picked_up: ['in_transit', 'failed'],
  in_transit: ['delivered', 'failed'],
};

const TERMINAL_STATUSES = ['delivered', 'failed'];

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(private prisma: PrismaService) {}

  async createDriver(businessId: string, dto: CreateDriverDto) {
    const driver = await this.prisma.deliveryDriver.create({
      data: {
        restaurantId: businessId,
        name: dto.name,
        phone: dto.phone,
        vehicleType: dto.vehicleType,
      },
    });

    this.logger.log(`Driver created: ${driver.id} for business ${businessId}`);
    return driver;
  }

  async updateDriver(
    businessId: string,
    driverId: string,
    dto: UpdateDriverDto,
  ) {
    const driver = await this.prisma.deliveryDriver.findFirst({
      where: { id: driverId, restaurantId: businessId },
    });

    if (!driver) {
      throw new NotFoundException('Driver not found');
    }

    const updated = await this.prisma.deliveryDriver.update({
      where: { id: driverId },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.phone !== undefined && { phone: dto.phone }),
        ...(dto.vehicleType !== undefined && { vehicleType: dto.vehicleType }),
        ...(dto.status !== undefined && { status: dto.status }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      },
    });

    return updated;
  }

  async getDrivers(businessId: string, status?: string) {
    const where: Record<string, unknown> = { restaurantId: businessId };
    if (status) {
      where.status = status;
    }

    return this.prisma.deliveryDriver.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });
  }

  async assignDelivery(businessId: string, orderId: string, driverId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const driver = await this.prisma.deliveryDriver.findFirst({
      where: { id: driverId, restaurantId: businessId, isActive: true },
    });

    if (!driver) {
      throw new NotFoundException('Driver not found or inactive');
    }

    if (driver.status === 'busy') {
      throw new BadRequestException('Driver is currently busy');
    }

    const trackingToken = crypto.randomBytes(16).toString('hex');

    const [delivery] = await this.prisma.$transaction([
      this.prisma.delivery.create({
        data: {
          restaurantId: businessId,
          orderId,
          driverId,
          status: 'assigned',
          customerAddress:
            ((order as Record<string, unknown>).deliveryAddress as string) ||
            '',
          customerPhone:
            ((order as Record<string, unknown>).customerPhone as string) || '',
          customerName:
            ((order as Record<string, unknown>).customerName as string) || null,
          deliveryFee:
            ((order as Record<string, unknown>).deliveryFee as number) || 0,
          trackingToken,
          assignedAt: new Date(),
        },
        include: {
          driver: true,
          order: true,
        },
      }),
      this.prisma.deliveryDriver.update({
        where: { id: driverId },
        data: { status: 'busy' },
      }),
    ]);

    this.logger.log(
      `Delivery assigned: order=${orderId} driver=${driverId} token=${trackingToken}`,
    );

    return delivery;
  }

  async updateDeliveryStatus(
    businessId: string,
    deliveryId: string,
    status: string,
  ) {
    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, restaurantId: businessId },
    });

    if (!delivery) {
      throw new NotFoundException('Delivery not found');
    }

    const allowedNext = VALID_TRANSITIONS[delivery.status];
    if (!allowedNext || !allowedNext.includes(status)) {
      throw new BadRequestException(
        `Cannot transition from '${delivery.status}' to '${status}'. Allowed: ${allowedNext?.join(', ') || 'none'}`,
      );
    }

    const timestamps: Record<string, Date> = {};
    if (status === 'picked_up') {
      timestamps.pickedUpAt = new Date();
    } else if (status === 'delivered' || status === 'failed') {
      timestamps.deliveredAt = new Date();
    }

    const updated = await this.prisma.delivery.update({
      where: { id: deliveryId },
      data: {
        status,
        ...timestamps,
      },
      include: {
        driver: true,
        order: true,
      },
    });

    // Free up driver when delivery reaches a terminal status
    if (TERMINAL_STATUSES.includes(status) && updated.driverId) {
      await this.prisma.deliveryDriver.update({
        where: { id: updated.driverId },
        data: { status: 'available' },
      });
    }

    this.logger.log(`Delivery ${deliveryId} status updated to '${status}'`);

    return updated;
  }

  async getActiveDeliveries(businessId: string) {
    return this.prisma.delivery.findMany({
      where: {
        restaurantId: businessId,
        status: { notIn: TERMINAL_STATUSES },
      },
      include: {
        driver: true,
        order: true,
        zone: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async trackDelivery(trackingToken: string) {
    const delivery = await this.prisma.delivery.findUnique({
      where: { trackingToken },
      include: {
        driver: {
          select: {
            id: true,
            name: true,
            phone: true,
            vehicleType: true,
            status: true,
          },
        },
      },
    });

    if (!delivery) {
      throw new NotFoundException('Delivery not found');
    }

    return {
      id: delivery.id,
      status: delivery.status,
      customerAddress: delivery.customerAddress,
      customerName: delivery.customerName,
      deliveryFee: delivery.deliveryFee,
      estimatedMinutes: delivery.estimatedMinutes,
      driver: delivery.driver,
      assignedAt: delivery.assignedAt,
      pickedUpAt: delivery.pickedUpAt,
      deliveredAt: delivery.deliveredAt,
      createdAt: delivery.createdAt,
    };
  }
}

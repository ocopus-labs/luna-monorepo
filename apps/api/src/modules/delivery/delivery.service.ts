import {
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { assertBusinessPubliclyUsable } from 'src/lib/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateDriverDto, UpdateDriverDto } from './dto';
import {
  createPendingDelivery,
  formatDeliveryAddress,
} from './delivery-record';
import { openContact, openText, presentOrderContact } from 'src/lib/crypto';

const VALID_TRANSITIONS: Record<string, string[]> = {
  pending: ['assigned'],
  assigned: ['picked_up', 'failed'],
  picked_up: ['in_transit', 'failed'],
  in_transit: ['delivered', 'failed'],
};

const TERMINAL_STATUSES = ['delivered', 'failed', 'cancelled'];

/**
 * Days a public delivery link keeps answering after the delivery ended, the
 * same window as the order tracker that links to it (BE-PUB-08).
 */
export const DELIVERY_TRACKING_TTL_DAYS = 30;

/** The rider's number shows only while the delivery is under way. */
const RIDER_CONTACT_STATUSES = ['assigned', 'picked_up', 'in_transit'];

/**
 * A delivery as the board and the rider see it (compliance PR-2): the guest's
 * phone and address decrypted, the included order's contact masked.
 */
function presentDelivery<T>(delivery: T): T {
  if (!delivery || typeof delivery !== 'object') return delivery;
  const d = delivery as Record<string, unknown>;
  return {
    ...d,
    ...(typeof d.customerPhone === 'string' && {
      customerPhone: openText(d.customerPhone),
    }),
    ...(typeof d.customerAddress === 'string' && {
      customerAddress: openText(d.customerAddress),
    }),
    ...(d.order != null && { order: presentOrderContact(d.order) }),
  } as T;
}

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

  /**
   * Assign a driver to an order's delivery (BE-14).
   *
   * Updates the order's one delivery row (created `pending` with the order,
   * BE-DLV-01) instead of inserting another. An order placed before that
   * existed gets its row here, filled from the order. Only a `pending`
   * delivery can be assigned; the conditional updates make two concurrent
   * assigns of the same order, or of the same driver, resolve to one winner.
   */
  async assignDelivery(businessId: string, orderId: string, driverId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.status === 'cancelled') {
      throw new BadRequestException('This order is cancelled');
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

    const delivery = await this.prisma.$transaction(async (tx) => {
      // Claim the driver first: only one assign can flip them to busy.
      const claimed = await tx.deliveryDriver.updateMany({
        where: {
          id: driverId,
          restaurantId: businessId,
          isActive: true,
          status: { not: 'busy' },
        },
        data: { status: 'busy' },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Driver is currently busy');
      }

      const existing = await tx.delivery.findFirst({
        where: { orderId, restaurantId: businessId },
        select: { id: true, status: true },
      });

      let deliveryId: string;
      if (!existing) {
        // An order from before deliveries were created with the order.
        // Sealed copies (compliance PR-2): open, then createPendingDelivery
        // seals its own.
        const info = openContact(order.customerInfo) as {
          name?: string;
          phone?: string;
          address?: Parameters<typeof formatDeliveryAddress>[0];
        };
        const pricing = (order.pricing ?? {}) as { deliveryFee?: number };
        const row = await createPendingDelivery(tx, {
          restaurantId: businessId,
          orderId,
          customerName: info.name,
          customerPhone: typeof info.phone === 'string' ? info.phone : null,
          customerAddress:
            openText(order.deliveryAddress) ||
            formatDeliveryAddress(info.address),
          deliveryFee: Number(pricing.deliveryFee ?? 0),
          notes: order.deliveryNotes,
        });
        deliveryId = row.id;
      } else {
        deliveryId = existing.id;
      }

      const assigned = await tx.delivery.updateMany({
        where: { id: deliveryId, restaurantId: businessId, status: 'pending' },
        data: { driverId, status: 'assigned', assignedAt: new Date() },
      });
      if (assigned.count !== 1) {
        throw new ConflictException({
          code: 'DELIVERY_ALREADY_ASSIGNED',
          message:
            'This delivery already has a driver. Refresh the board to see its current state.',
        });
      }

      return tx.delivery.findFirst({
        where: { id: deliveryId, restaurantId: businessId },
        include: { driver: true, order: true },
      });
    });

    this.logger.log(
      `Delivery assigned: order=${orderId} driver=${driverId} delivery=${delivery?.id}`,
    );

    return presentDelivery(delivery);
  }

  /**
   * Close an order's delivery when the order is cancelled (BE-DLV-01): it
   * leaves the board, and its driver, if any, is free again. A delivery that
   * already finished is left as it is.
   */
  async closeForCancelledOrder(businessId: string, orderId: string) {
    const delivery = await this.prisma.delivery.findFirst({
      where: {
        orderId,
        restaurantId: businessId,
        status: { notIn: TERMINAL_STATUSES },
      },
      select: { id: true, driverId: true },
    });
    if (!delivery) return null;

    await this.prisma.$transaction(async (tx) => {
      const closed = await tx.delivery.updateMany({
        where: {
          id: delivery.id,
          restaurantId: businessId,
          status: { notIn: TERMINAL_STATUSES },
        },
        data: { status: 'cancelled' },
      });
      if (closed.count === 1 && delivery.driverId) {
        await tx.deliveryDriver.updateMany({
          where: { id: delivery.driverId, restaurantId: businessId },
          data: { status: 'available' },
        });
      }
    });
    this.logger.log(
      `Delivery ${delivery.id} closed: order ${orderId} cancelled`,
    );
    return delivery.id;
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

    return presentDelivery(updated);
  }

  async getActiveDeliveries(businessId: string) {
    const rows = await this.prisma.delivery.findMany({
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
    return rows.map((d) => presentDelivery(d));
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
      customerAddress: openText(delivery.customerAddress),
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

  /**
   * `GET public/delivery/track/:token` (consumer-pages-plan v2 §12.2, CX1):
   * the delivery tracker for guests, under `public/` so the guest host's API
   * proxy forwards it. Unlike the legacy `delivery/track/:token` it carries
   * nothing about the guest (no name, address, phone or pin) and nothing
   * internal (no driver id or availability): status, times, the fee, and
   * the rider's name and vehicle, with their number only while the delivery
   * is under way. Answers like an unknown link when the business turned
   * delivery off, 403/404 for a suspended or deleted business, and 410
   * `TRACKING_EXPIRED` {@link DELIVERY_TRACKING_TTL_DAYS} days after the end.
   */
  async trackDeliveryPublic(trackingToken: string, now: Date = new Date()) {
    const delivery = await this.prisma.delivery.findUnique({
      where: { trackingToken },
      select: {
        status: true,
        deliveryFee: true,
        estimatedMinutes: true,
        assignedAt: true,
        pickedUpAt: true,
        deliveredAt: true,
        createdAt: true,
        updatedAt: true,
        driver: { select: { name: true, phone: true, vehicleType: true } },
        restaurant: {
          select: {
            name: true,
            slug: true,
            status: true,
            enabledFeatures: true,
          },
        },
      },
    });
    if (
      !delivery ||
      !delivery.restaurant?.enabledFeatures?.includes('delivery')
    ) {
      throw new NotFoundException('Delivery not found');
    }
    const business = delivery.restaurant;
    assertBusinessPubliclyUsable(business.status);

    const ended = TERMINAL_STATUSES.includes(delivery.status);
    const endedAt = ended
      ? (delivery.deliveredAt ?? delivery.updatedAt)
      : null;
    if (
      endedAt &&
      now.getTime() - endedAt.getTime() >
        DELIVERY_TRACKING_TTL_DAYS * 86_400_000
    ) {
      throw new GoneException({
        code: 'TRACKING_EXPIRED',
        message: 'This delivery link has expired.',
        details: { business: { name: business.name, slug: business.slug } },
      });
    }

    const driver = delivery.driver;
    return {
      delivery: {
        status: delivery.status,
        deliveryFee: Number(delivery.deliveryFee),
        estimatedMinutes: delivery.estimatedMinutes,
        assignedAt: delivery.assignedAt,
        pickedUpAt: delivery.pickedUpAt,
        deliveredAt: delivery.deliveredAt,
        createdAt: delivery.createdAt,
        driver: driver
          ? {
              name: driver.name,
              vehicleType: driver.vehicleType ?? null,
              phone: RIDER_CONTACT_STATUSES.includes(delivery.status)
                ? driver.phone
                : null,
            }
          : null,
      },
      business: { name: business.name, slug: business.slug },
    };
  }
}

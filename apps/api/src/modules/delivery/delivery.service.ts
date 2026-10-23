import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import {
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ACTIVE_DELIVERY_STATUSES,
  DELIVERY_RECENT_HOURS,
  DELIVERY_TRACKING_TTL_DAYS,
  REASSIGNABLE_DELIVERY_STATUSES,
  RIDER_LINK_GRACE_MINUTES,
  RIDER_LINK_MAX_HOURS,
  TERMINAL_DELIVERY_STATUSES,
  VEHICLE_TYPES,
  RIDER_FAIL_REASON_TEXT,
  RIDER_LOCATION_FRESH_MS,
  RIDER_LOCATION_MAX_ACCURACY_M,
  canMoveDelivery,
  canRiderMove,
  collectionMatches,
  deliveryDispatchBlock,
  deliveryNeedsAction,
  deliverySettingsOf,
  isPayAtDoorMethod,
  normalizeDriverPhone,
  isTerminalDeliveryStatus,
  orderCallNumber,
  riderLocationAccepted,
  riderMoveSettled,
  riderMovesFrom,
  riderNextMove,
  storefrontAddressLine,
  storefrontMapPoint,
  type DeliveryUpdateReason,
  type DispatchBlock,
  type RiderCollectMethod,
  type RiderFailReason,
  type RiderTargetStatus,
} from '@ocopus/domain';
import { assertBusinessPubliclyUsable } from 'src/lib/common';
import { riderLinkUrl } from 'src/lib/common/utils/frontend-url.util';
import { scrubContactDetails } from 'src/lib/common/utils/audit-redaction.util';
import { emitDeliveryUpdated } from 'src/lib/events/delivery.events';
import { OrderMoneyChangedEvent } from 'src/lib/events/order.events';
import {
  gatewayAttemptPending,
  gatewayPaymentInFlight,
} from 'src/lib/payments';
import { GuestChannelsService } from 'src/modules/guest-notify';
import { OrderService } from 'src/modules/order/order.service';
import { PaymentService } from 'src/modules/payment/payment.service';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateDriverDto, UpdateDriverDto } from './dto';
import type {
  DeliveryBoardItemDto,
  DeliveryBoardResponseDto,
} from './dto/delivery-board.dto';
import {
  createPendingDelivery,
  formatDeliveryAddress,
  initialEtaWindow,
} from './delivery-record';
import { openContact, openText } from 'src/lib/crypto';
import {
  guestRiderLocation,
  guestRiderPosition,
  hashRiderToken,
  trackingExpiresAt,
} from './delivery-tracking-rules';

export {
  guestRiderLocation,
  guestRiderPosition,
  hashRiderToken,
  trackingExpiresAt,
};

const TERMINAL_STATUSES: string[] = [...TERMINAL_DELIVERY_STATUSES];

// Days a public delivery link keeps answering after the delivery ended (the
// same window as the order tracker that links to it, BE-PUB-08).
export { DELIVERY_TRACKING_TTL_DAYS };

/** The rider's number shows only while the delivery is under way. */
const RIDER_CONTACT_STATUSES = ['assigned', 'picked_up', 'in_transit'];

/** A rider link token as issued: 16 random bytes in base64url (22 chars). */
const RIDER_TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

/** The board hears a rider's moving point at most this often (it polls too). */
const RIDER_LOCATION_EMIT_MS = 30_000;

/** The rider's own view of a delivery (`GET public/rider/:token`, CX7). */
export interface RiderJob {
  state: 'active' | 'ended';
  status: string;
  /** The moves the rider may make now (Picked up, On the way, Delivered, Couldn't deliver). */
  moves: RiderTargetStatus[];
  /** The big button: the forward move, or null. */
  next: RiderTargetStatus | null;
  linkExpiresAt: string | null;
  eta: { from: string; to: string } | null;
  order: {
    callNumber: string;
    lines: { name: string; quantity: number }[];
    /** Cash (or UPI) to collect at the door; null when paid or nothing due. */
    collect: { amount: string; currency: string } | null;
  };
  pickup: {
    name: string;
    address: string | null;
    location: { lat: number; lng: number } | null;
    phone: string | null;
  };
  /** Who and where to deliver: only while the delivery is under way. */
  dropoff: {
    name: string | null;
    phone: string | null;
    address: string;
    location: { lat: number; lng: number } | null;
    notes: string | null;
  } | null;
  liveLocation: {
    /** The business lets riders share (they still opt in per delivery). */
    allowed: boolean;
    /** Accepted now (picked up or on the way). */
    accepting: boolean;
    /** The last shared point is fresh. */
    sharing: boolean;
  };
  business: { name: string; logo: string | null; timezone: string };
}

/** How many finished deliveries the board's "Done" column carries. */
const RECENT_LIMIT = 30;

/** The columns a delivery's end writes (BE-DLV-08, plan §14.2). */
function endColumns(
  now: Date,
  riderTokenExpiresAt: Date | null | undefined,
): Record<string, unknown> {
  const grace = new Date(now.getTime() + RIDER_LINK_GRACE_MINUTES * 60_000);
  return {
    endedAt: now,
    // The rider's location is theirs: cleared the moment it ends.
    riderLat: null,
    riderLng: null,
    riderLocatedAt: null,
    // A rider link keeps working a short while after the end, never longer.
    ...(riderTokenExpiresAt && {
      riderTokenExpiresAt:
        riderTokenExpiresAt < grace ? riderTokenExpiresAt : grace,
    }),
  };
}

type BoardRow = Awaited<ReturnType<DeliveryService['boardRows']>>[number];

/** QA-5: what a rider says they collected at the door. */
export interface RiderCollection {
  method: RiderCollectMethod;
  /** Decimal string as sent; checked against the balance due. */
  amount: string;
  idempotencyKey: string;
}

/** The guest's checkout method on an order's contact JSON (a plain key, never sealed). */
function orderPaymentMethod(customerInfo: unknown): string | null {
  const m = (customerInfo as { paymentMethod?: unknown } | null)?.paymentMethod;
  return typeof m === 'string' && m ? m : null;
}

/** QA-5: why a delivery can't go out yet, as the coded 409 the board explains. */
function dispatchBlockError(block: DispatchBlock, balanceDue: number) {
  return block === 'not_accepted'
    ? new ConflictException({
        code: 'DELIVERY_ORDER_NOT_ACCEPTED',
        message:
          'Accept this order first. The kitchen hasn’t seen it yet, so it can’t go out for delivery.',
      })
    : new ConflictException({
        code: 'DELIVERY_AWAITING_ONLINE_PAYMENT',
        message:
          'The guest chose to pay online and hasn’t paid yet. Wait for the payment, or switch it to cash on delivery.',
        details: { balanceDue: balanceDue.toFixed(2), canConvert: true },
      });
}

@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
    /** CX10: texts the rider link (flag-gated, off by default). */
    @Optional() private readonly guestChannels?: GuestChannelsService,
    /** QA-5: picked up = kitchen done, delivered closes the order. */
    @Optional() private readonly orders?: OrderService,
    /** QA-5: the rider's collection becomes a real payment. */
    @Optional() private readonly payments?: PaymentService,
  ) {}

  /**
   * QA-5: the order follows its delivery (best effort, after the delivery
   * commits; a failure is logged and the settled-order sweep or staff close
   * it). Picked up = kitchen done: every live line served, off the KDS;
   * a prepaid order stays open while the rider has it. Delivered = closed
   * when settled, else kitchen done and on the till until it is paid (its
   * payment closes it, QA-1).
   */
  private async moveOrderWithDelivery(
    businessId: string,
    orderId: string,
    move: 'picked_up' | 'delivered',
    actorId: string | null,
  ): Promise<void> {
    if (!this.orders) return;
    try {
      await this.orders.updateOrderStatus(
        businessId,
        orderId,
        actorId ?? '',
        { status: move === 'picked_up' ? 'serving' : 'completed' },
        undefined,
        { deliveryMove: move },
      );
    } catch (err) {
      this.logger.warn(
        `Order ${orderId} not moved after delivery ${move}: ${(err as Error).message}`,
      );
    }
  }

  /** QA-5: the order's dispatch facts (status, balance, checkout method). */
  private async orderDispatchFacts(businessId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
      select: {
        id: true,
        status: true,
        balanceDue: true,
        paymentStatus: true,
        currency: true,
        customerInfo: true,
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const paymentMethod = orderPaymentMethod(order.customerInfo);
    const balanceDue = Number(order.balanceDue ?? 0);
    return {
      order,
      paymentMethod,
      balanceDue,
      block: deliveryDispatchBlock({
        status: order.status,
        paymentMethod,
        balanceDue,
      }),
    };
  }

  private emit(
    businessId: string,
    deliveryId: string | null,
    orderId: string,
    status: string | null,
    reason: DeliveryUpdateReason,
  ) {
    emitDeliveryUpdated(this.events, businessId, {
      deliveryId,
      orderId,
      status,
      reason,
    });
  }

  // ==================== Drivers (BE-DLV-11) ====================

  private static vehicle(value: string | null | undefined): string | null {
    if (value == null || value === '') return null;
    if (!(VEHICLE_TYPES as readonly string[]).includes(value)) {
      throw new BadRequestException(
        `vehicleType must be one of: ${VEHICLE_TYPES.join(', ')}`,
      );
    }
    return value;
  }

  private static driverPhone(input: string): string {
    // A rider's mobile (the web's form uses the same rule): Indian local
    // input becomes +91…, an international number keeps its code.
    const phone = normalizeDriverPhone(input);
    if (!phone) {
      throw new BadRequestException({
        code: 'DRIVER_PHONE_INVALID',
        message: 'Enter the driver’s mobile number.',
      });
    }
    return phone;
  }

  async createDriver(businessId: string, dto: CreateDriverDto) {
    const driver = await this.prisma.deliveryDriver.create({
      data: {
        restaurantId: businessId,
        name: dto.name.trim(),
        phone: DeliveryService.driverPhone(dto.phone),
        vehicleType: DeliveryService.vehicle(dto.vehicleType),
        // D3: availability is server-derived; a new driver is free.
        status: 'available',
      },
    });

    this.logger.log(`Driver created: ${driver.id} for business ${businessId}`);
    return driver;
  }

  /**
   * Edit a driver. Availability is never set by the client (D3): active and
   * free → available, on a delivery → busy (a deactivated busy driver keeps
   * their delivery), inactive → offline.
   */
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

    let status: string | undefined;
    if (dto.isActive !== undefined && dto.isActive !== driver.isActive) {
      const onDelivery = await this.prisma.delivery.count({
        where: {
          restaurantId: businessId,
          driverId,
          status: { in: [...ACTIVE_DELIVERY_STATUSES] },
        },
      });
      status = onDelivery > 0 ? 'busy' : dto.isActive ? 'available' : 'offline';
    }

    const data = {
      ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(dto.phone !== undefined && {
        phone: DeliveryService.driverPhone(dto.phone),
      }),
      ...(dto.vehicleType !== undefined && {
        vehicleType: DeliveryService.vehicle(dto.vehicleType),
      }),
      ...(dto.isActive !== undefined && { isActive: dto.isActive }),
      ...(status && { status }),
    };
    const deactivating = dto.isActive === false && driver.isActive;
    if (!deactivating) {
      return this.prisma.deliveryDriver.update({
        where: { id: driverId },
        data,
      });
    }

    // CX8: a deactivated driver's live rider links stop at once (410
    // RIDER_LINK_EXPIRED on the rider page) and their shared point is
    // cleared, in the same transaction as the deactivation. Their delivery
    // stays assigned for staff to reassign.
    const now = new Date();
    const { updated, revoked } = await this.prisma.$transaction(async (tx) => {
      const u = await tx.deliveryDriver.update({
        where: { id: driverId },
        data,
      });
      const r = await tx.delivery.updateMany({
        where: {
          restaurantId: businessId,
          driverId,
          OR: [
            { riderTokenExpiresAt: { gt: now } },
            { riderLat: { not: null } },
            { riderLocatedAt: { not: null } },
          ],
        },
        data: {
          riderTokenExpiresAt: now,
          riderLat: null,
          riderLng: null,
          riderLocatedAt: null,
        },
      });
      return { updated: u, revoked: r.count };
    });
    if (revoked > 0) {
      const affected = await this.prisma.delivery.findMany({
        where: {
          restaurantId: businessId,
          driverId,
          status: { in: [...ACTIVE_DELIVERY_STATUSES] },
        },
        select: { id: true, orderId: true, status: true },
      });
      for (const d of affected) {
        this.emit(businessId, d.id, d.orderId, d.status, 'rider_link');
      }
    }
    return updated;
  }

  async getDrivers(businessId: string, status?: string) {
    return this.prisma.deliveryDriver.findMany({
      where: { restaurantId: businessId, ...(status && { status }) },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Free a driver once their delivery is over: available when still active,
   * offline when deactivated meanwhile.
   */
  private static async freeDriver(
    tx: Pick<PrismaService, 'deliveryDriver'>,
    businessId: string,
    driverId: string,
  ) {
    await tx.deliveryDriver.updateMany({
      where: { id: driverId, restaurantId: businessId, isActive: true },
      data: { status: 'available' },
    });
    await tx.deliveryDriver.updateMany({
      where: { id: driverId, restaurantId: businessId, isActive: false },
      data: { status: 'offline' },
    });
  }

  /**
   * Claim a driver for a delivery: only one claim can flip an active, free
   * driver to busy (the conditional update is the lock).
   */
  private static async claimDriver(
    tx: Pick<PrismaService, 'deliveryDriver'>,
    businessId: string,
    driverId: string,
  ) {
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
      throw new ConflictException({
        code: 'DRIVER_BUSY',
        message: 'This driver is on another delivery. Choose someone else.',
      });
    }
  }

  // ==================== Assign / reassign ====================

  /**
   * Assign a driver to an order's delivery (BE-14).
   *
   * Updates the order's one delivery row (created `pending` with the order,
   * BE-DLV-01) instead of inserting another. An order placed before that
   * existed gets its row here, filled from the order. Only a `pending`
   * delivery can be assigned; the conditional updates make two concurrent
   * assigns of the same order, or of the same driver, resolve to one winner
   * (the loser's transaction rolls back, so its driver stays free).
   */
  async assignDelivery(
    businessId: string,
    orderId: string,
    driverId: string,
    actorId: string | null = null,
    opts: { convertToCod?: boolean } = {},
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }
    if (order.status === 'cancelled') {
      throw new BadRequestException('This order is cancelled');
    }
    // QA-5 P1-1: never before the restaurant accepted it (the kitchen never
    // saw it), never an online-pay order the guest hasn't paid unless a
    // manager switches it to cash on delivery on purpose.
    const paymentMethod = orderPaymentMethod(order.customerInfo);
    const block = deliveryDispatchBlock({
      status: order.status,
      paymentMethod,
      balanceDue: Number(order.balanceDue ?? 0),
    });
    const convertToCod =
      block === 'awaiting_online_payment' && opts.convertToCod === true;
    if (block && !convertToCod) {
      throw dispatchBlockError(block, Number(order.balanceDue ?? 0));
    }
    // Never switch to cash while the guest's online payment may still
    // capture (the bill would be collected twice).
    if (convertToCod) {
      const armed = await this.prisma.pendingGatewayAttempt.findFirst({
        where: { restaurantId: businessId, orderId },
        select: { id: true },
      });
      if (armed || gatewayPaymentInFlight(order.timestamps)) {
        throw gatewayAttemptPending();
      }
    }

    const driver = await this.prisma.deliveryDriver.findFirst({
      where: { id: driverId, restaurantId: businessId, isActive: true },
    });

    if (!driver) {
      throw new NotFoundException('Driver not found or inactive');
    }

    if (driver.status === 'busy') {
      throw new ConflictException({
        code: 'DRIVER_BUSY',
        message: 'This driver is on another delivery. Choose someone else.',
      });
    }

    const deliveryId = await this.prisma.$transaction(async (tx) => {
      await DeliveryService.claimDriver(tx, businessId, driverId);

      const existing = await tx.delivery.findFirst({
        where: { orderId, restaurantId: businessId },
        select: { id: true, status: true },
      });

      if (convertToCod) {
        // The guest's choice is kept (`paymentMethodChosen`); the order now
        // reads as cash on delivery everywhere (the rider collects it, the
        // unpaid-online sweep leaves it alone). Conditional on the method
        // and the money read above: a payment landing meanwhile wins.
        // Only the two plain keys are patched in SQL, never the whole JSON
        // written back: an erasure or sweep that removed the guest's sealed
        // contact meanwhile must not be undone (PII audit).
        const converted = await tx.$executeRaw(
          Prisma.sql`UPDATE orders SET customer_info = customer_info || jsonb_build_object('paymentMethod', 'cash', 'paymentMethodChosen', ${paymentMethod ?? ''}::text) WHERE id = ${orderId} AND restaurant_id = ${businessId} AND payment_status IN ('pending', 'partial') AND customer_info->>'paymentMethod' = ${paymentMethod ?? ''}`,
        );
        if (converted !== 1) {
          throw new ConflictException({
            code: 'DELIVERY_ALREADY_PAID',
            message:
              'This order’s payment changed meanwhile. Refresh the board to see it.',
          });
        }
        await tx.auditLog.create({
          data: {
            restaurantId: businessId,
            userId: actorId,
            action: 'order.converted_to_cod',
            resource: 'order',
            resourceId: orderId,
            details: {
              from: paymentMethod,
              to: 'cash',
              balanceDue: Number(order.balanceDue ?? 0),
            } as object,
          },
        });
      }

      let id: string;
      if (!existing) {
        // An order from before deliveries were created with the order.
        // Sealed copies (compliance PR-2): open, then createPendingDelivery
        // seals its own.
        const info = openContact(order.customerInfo) as {
          name?: string;
          phone?: string;
          address?: Parameters<typeof formatDeliveryAddress>[0];
        };
        const pricing = (order.pricing ?? {}) as {
          deliveryFee?: number;
          deliveryFeeTax?: number;
        };
        const row = await createPendingDelivery(tx, {
          restaurantId: businessId,
          orderId,
          customerName: info.name,
          customerPhone: typeof info.phone === 'string' ? info.phone : null,
          customerAddress:
            openText(order.deliveryAddress) ||
            formatDeliveryAddress(info.address),
          deliveryFee: Number(pricing.deliveryFee ?? 0),
          feeTax: Number(pricing.deliveryFeeTax ?? 0),
          notes: order.deliveryNotes,
        });
        id = row.id;
      } else {
        id = existing.id;
      }

      const assigned = await tx.delivery.updateMany({
        where: { id, restaurantId: businessId, status: 'pending' },
        data: { driverId, status: 'assigned', assignedAt: new Date() },
      });
      if (assigned.count !== 1) {
        throw new ConflictException({
          code: 'DELIVERY_ALREADY_ASSIGNED',
          message:
            'This delivery already has a driver. Refresh the board to see its current state.',
        });
      }

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actorId,
          action: 'delivery.assigned',
          resource: 'delivery',
          resourceId: id,
          details: { orderId, driverId } as object,
        },
      });
      return id;
    });

    this.logger.log(
      `Delivery assigned: order=${orderId} driver=${driverId} delivery=${deliveryId}`,
    );
    this.emit(businessId, deliveryId, orderId, 'assigned', 'assigned');
    return this.boardItem(businessId, deliveryId);
  }

  /**
   * Give an assigned or picked-up delivery to another driver (BE-DLV-03,
   * Q60). One transaction: claim the new driver (conditional), swap the row
   * only if it still has the old driver and a reassignable status, free the
   * old driver, revoke the old rider link and its shared location, and write
   * an audit row with the actor.
   */
  async reassignDelivery(
    businessId: string,
    deliveryId: string,
    driverId: string,
    reason: string | undefined,
    actorId: string | null,
  ) {
    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, restaurantId: businessId },
      select: { id: true, orderId: true, status: true, driverId: true },
    });
    if (!delivery) throw new NotFoundException('Delivery not found');
    if (
      !(REASSIGNABLE_DELIVERY_STATUSES as readonly string[]).includes(
        delivery.status,
      ) ||
      !delivery.driverId
    ) {
      throw new ConflictException({
        code: 'DELIVERY_NOT_REASSIGNABLE',
        message:
          'Only a delivery with a driver that hasn’t left yet or is picked up can be reassigned.',
      });
    }
    if (delivery.driverId === driverId) {
      throw new BadRequestException('This driver already has the delivery.');
    }
    const oldDriverId = delivery.driverId;

    await this.prisma.$transaction(async (tx) => {
      await DeliveryService.claimDriver(tx, businessId, driverId);
      const swapped = await tx.delivery.updateMany({
        where: {
          id: deliveryId,
          restaurantId: businessId,
          driverId: oldDriverId,
          status: { in: [...REASSIGNABLE_DELIVERY_STATUSES] },
        },
        data: {
          driverId,
          assignedAt: new Date(),
          // The old rider's link and location go with them.
          riderToken: null,
          riderTokenExpiresAt: null,
          riderLat: null,
          riderLng: null,
          riderLocatedAt: null,
        },
      });
      if (swapped.count !== 1) {
        throw new ConflictException({
          code: 'DELIVERY_NOT_REASSIGNABLE',
          message:
            'This delivery changed meanwhile. Refresh the board to see its current state.',
        });
      }
      await DeliveryService.freeDriver(tx, businessId, oldDriverId);
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actorId,
          action: 'delivery.reassigned',
          resource: 'delivery',
          resourceId: deliveryId,
          details: {
            orderId: delivery.orderId,
            fromDriverId: oldDriverId,
            toDriverId: driverId,
            ...(reason?.trim() && {
              reason: scrubContactDetails(reason.trim()),
            }),
          } as object,
        },
      });
    });

    this.emit(
      businessId,
      deliveryId,
      delivery.orderId,
      delivery.status,
      'reassigned',
    );
    return this.boardItem(businessId, deliveryId);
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
      select: { id: true, driverId: true, riderTokenExpiresAt: true },
    });
    if (!delivery) return null;

    const now = new Date();
    const closed = await this.prisma.$transaction(async (tx) => {
      const res = await tx.delivery.updateMany({
        where: {
          id: delivery.id,
          restaurantId: businessId,
          status: { notIn: TERMINAL_STATUSES },
        },
        data: {
          status: 'cancelled',
          ...endColumns(now, delivery.riderTokenExpiresAt),
        },
      });
      if (res.count === 1 && delivery.driverId) {
        await DeliveryService.freeDriver(tx, businessId, delivery.driverId);
      }
      return res.count === 1;
    });
    if (closed) {
      this.logger.log(
        `Delivery ${delivery.id} closed: order ${orderId} cancelled`,
      );
      this.emit(businessId, delivery.id, orderId, 'cancelled', 'cancelled');
    }
    return delivery.id;
  }

  /**
   * Move a delivery along `DELIVERY_TRANSITIONS` (BE-DLV-10). The write is
   * conditional on the status read, inside a transaction that also frees the
   * driver at the end and writes an audit row; a concurrent move makes this
   * one a 409 instead of overwriting it. The end stamps `endedAt` (tracking
   * expiry), clears the rider's location and starts the rider link's grace
   * period. At pick-up the arrival window is re-estimated from now.
   */
  async updateDeliveryStatus(
    businessId: string,
    deliveryId: string,
    status: string,
    reason?: string,
    actorId: string | null = null,
    /**
     * CX7: a move from the rider link. The write is also conditional on the
     * link's hash (a rotated link or a reassign meanwhile makes it a 409)
     * and the audit row says it came from the rider link.
     */
    rider?: { tokenHash: string; now: Date },
  ) {
    const delivery = await this.prisma.delivery.findFirst({
      where: {
        id: deliveryId,
        restaurantId: businessId,
        ...(rider && {
          riderToken: rider.tokenHash,
          riderTokenExpiresAt: { gt: rider.now },
        }),
      },
      select: {
        id: true,
        orderId: true,
        status: true,
        driverId: true,
        estimatedMinutes: true,
        riderTokenExpiresAt: true,
      },
    });

    if (!delivery) {
      // A rider link rotated or reassigned meanwhile says so in its own words.
      throw rider
        ? new NotFoundException({
            code: 'RIDER_LINK_NOT_FOUND',
            message:
              'This rider link isn’t valid any more. Ask the restaurant for a new one.',
          })
        : new NotFoundException('Delivery not found');
    }

    if (!canMoveDelivery(delivery.status, status)) {
      throw new ConflictException({
        code: 'DELIVERY_INVALID_TRANSITION',
        message: `This delivery can’t move from ${delivery.status.replace('_', ' ')} to ${status.replace('_', ' ')}. Refresh the board.`,
        details: { from: delivery.status, to: status },
      });
    }
    // QA-5 P1-1: the food doesn't leave for an order that can't go out
    // (not accepted, or online payment still due). A delivery already on
    // its way may still finish.
    if (status === 'picked_up') {
      const facts = await this.orderDispatchFacts(businessId, delivery.orderId);
      if (facts.block) throw dispatchBlockError(facts.block, facts.balanceDue);
    }

    const now = new Date();
    const data: Record<string, unknown> = { status };
    if (status === 'picked_up') {
      data.pickedUpAt = now;
      const eta = initialEtaWindow(now, 0, delivery.estimatedMinutes);
      if (eta) {
        data.etaFrom = eta.from;
        data.etaTo = eta.to;
      }
    }
    if (status === 'delivered' || status === 'failed') {
      data.deliveredAt = now;
      Object.assign(data, endColumns(now, delivery.riderTokenExpiresAt));
    }
    if (status === 'failed' && reason?.trim()) {
      data.failedReason = scrubContactDetails(reason.trim(), 200);
    }

    await this.prisma.$transaction(async (tx) => {
      const moved = await tx.delivery.updateMany({
        where: {
          id: deliveryId,
          restaurantId: businessId,
          status: delivery.status,
          ...(rider && {
            riderToken: rider.tokenHash,
            riderTokenExpiresAt: { gt: rider.now },
          }),
        },
        data,
      });
      if (moved.count !== 1) {
        throw new ConflictException({
          code: 'DELIVERY_INVALID_TRANSITION',
          message: 'This delivery changed meanwhile. Refresh the board.',
          details: { from: delivery.status, to: status },
        });
      }
      if (isTerminalDeliveryStatus(status) && delivery.driverId) {
        await DeliveryService.freeDriver(tx, businessId, delivery.driverId);
      }
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actorId,
          action: 'delivery.status_changed',
          resource: 'delivery',
          resourceId: deliveryId,
          details: {
            orderId: delivery.orderId,
            from: delivery.status,
            to: status,
            ...(data.failedReason ? { reason: data.failedReason } : {}),
            ...(rider && { via: 'rider_link' }),
          } as object,
        },
      });
    });

    this.logger.log(`Delivery ${deliveryId} status updated to '${status}'`);
    if (status === 'picked_up' || status === 'delivered') {
      await this.moveOrderWithDelivery(
        businessId,
        delivery.orderId,
        status,
        actorId,
      );
    }
    this.emit(businessId, deliveryId, delivery.orderId, status, 'status');
    return this.boardItem(businessId, deliveryId);
  }

  // ==================== Failed delivery: staff decide (QA-5 P1-6) ====================

  /** A failed delivery still waiting for staff, or the coded 409. */
  private async undecidedFailure(businessId: string, deliveryId: string) {
    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, restaurantId: businessId },
      select: {
        id: true,
        orderId: true,
        status: true,
        resolution: true,
        order: { select: { status: true } },
      },
    });
    if (!delivery) throw new NotFoundException('Delivery not found');
    if (
      !deliveryNeedsAction({
        status: delivery.status,
        resolution: delivery.resolution,
        orderStatus: delivery.order.status,
      })
    ) {
      throw new ConflictException({
        code: 'DELIVERY_NOT_FAILED',
        message:
          'This delivery isn’t waiting for a decision any more. Refresh the board.',
        details: { status: delivery.status },
      });
    }
    return delivery;
  }

  /**
   * Send a failed delivery again (QA-5 P1-6): back to `assigned` with a
   * driver (claimed like an assign: one winner), its end, rider link and
   * reason cleared (the audit row keeps the reason). The order stays held
   * open until the new delivery ends.
   */
  async retryDelivery(
    businessId: string,
    deliveryId: string,
    driverId: string,
    actorId: string | null,
  ) {
    const delivery = await this.undecidedFailure(businessId, deliveryId);
    const facts = await this.orderDispatchFacts(businessId, delivery.orderId);
    if (facts.block) throw dispatchBlockError(facts.block, facts.balanceDue);
    const driver = await this.prisma.deliveryDriver.findFirst({
      where: { id: driverId, restaurantId: businessId, isActive: true },
      select: { id: true },
    });
    if (!driver) throw new NotFoundException('Driver not found or inactive');

    await this.prisma.$transaction(async (tx) => {
      await DeliveryService.claimDriver(tx, businessId, driverId);
      const moved = await tx.delivery.updateMany({
        where: {
          id: deliveryId,
          restaurantId: businessId,
          status: 'failed',
          resolution: null,
        },
        data: {
          status: 'assigned',
          driverId,
          assignedAt: new Date(),
          pickedUpAt: null,
          deliveredAt: null,
          endedAt: null,
          failedReason: null,
          etaFrom: null,
          etaTo: null,
          riderToken: null,
          riderTokenExpiresAt: null,
          riderLat: null,
          riderLng: null,
          riderLocatedAt: null,
        },
      });
      if (moved.count !== 1) {
        throw new ConflictException({
          code: 'DELIVERY_NOT_FAILED',
          message:
            'This delivery changed meanwhile. Refresh the board to see its current state.',
        });
      }
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actorId,
          action: 'delivery.sent_again',
          resource: 'delivery',
          resourceId: deliveryId,
          // The failure's reason is already on its `delivery.status_changed`
          // row; free text isn't copied again (PII audit).
          details: { orderId: delivery.orderId, driverId } as object,
        },
      });
    });
    this.emit(businessId, deliveryId, delivery.orderId, 'assigned', 'assigned');
    return this.boardItem(businessId, deliveryId);
  }

  /**
   * The guest collects a failed delivery from the restaurant instead (QA-5
   * P1-6). The delivery stays `failed` with the resolution `pickup`, so it
   * leaves "Needs action" and no longer holds the order: a paid kitchen-done
   * order closes like a prepaid takeaway, an unpaid one waits on the till
   * and closes on its payment. The bill isn't changed (a fee refund, if
   * any, is a normal refund).
   */
  async switchToPickup(
    businessId: string,
    deliveryId: string,
    actorId: string | null,
  ) {
    const delivery = await this.undecidedFailure(businessId, deliveryId);
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.delivery.updateMany({
        where: {
          id: deliveryId,
          restaurantId: businessId,
          status: 'failed',
          resolution: null,
        },
        data: { resolution: 'pickup', resolvedAt: new Date() },
      });
      if (res.count !== 1) {
        throw new ConflictException({
          code: 'DELIVERY_NOT_FAILED',
          message:
            'This delivery changed meanwhile. Refresh the board to see its current state.',
        });
      }
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actorId,
          action: 'delivery.switched_to_pickup',
          resource: 'delivery',
          resourceId: deliveryId,
          details: { orderId: delivery.orderId } as object,
        },
      });
    });
    // A settled kitchen-done order is no longer held: close it now (the
    // settled-order sweep would within a minute). Never throws.
    await this.orders?.closeWhenSettled(
      new OrderMoneyChangedEvent(businessId, delivery.orderId, 'settlement'),
    );
    this.emit(businessId, deliveryId, delivery.orderId, 'failed', 'status');
    return this.boardItem(businessId, deliveryId);
  }

  // ==================== Rider link (plan §4.9) ====================

  /**
   * Issue (or rotate) the rider link for a delivery with a driver that
   * hasn't ended (plan §12.3). 128 random bits; only the SHA-256 is stored,
   * so the URL is shown once and a new share rotates it (the old link stops
   * working). Valid at most {@link RIDER_LINK_MAX_HOURS} h, and only
   * {@link RIDER_LINK_GRACE_MINUTES} min after the delivery ends.
   */
  async issueRiderLink(
    businessId: string,
    deliveryId: string,
    actorId: string | null,
    now: Date = new Date(),
  ): Promise<{ url: string; expiresAt: string }> {
    const token = crypto.randomBytes(16).toString('base64url');
    const expiresAt = new Date(
      now.getTime() + RIDER_LINK_MAX_HOURS * 3_600_000,
    );
    const row = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, restaurantId: businessId },
      select: { id: true, orderId: true },
    });
    if (!row) throw new NotFoundException('Delivery not found');
    // QA-5 P1-1: no rider link for an order that can't go out yet.
    const facts = await this.orderDispatchFacts(businessId, row.orderId);
    if (facts.block) throw dispatchBlockError(facts.block, facts.balanceDue);
    const issued = await this.prisma.$transaction(async (tx) => {
      const res = await tx.delivery.updateMany({
        where: {
          id: deliveryId,
          restaurantId: businessId,
          driverId: { not: null },
          status: { in: ['assigned', 'picked_up', 'in_transit'] },
        },
        data: {
          riderToken: hashRiderToken(token),
          riderTokenExpiresAt: expiresAt,
        },
      });
      if (res.count !== 1) return false;
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: actorId,
          action: 'delivery.rider_link_issued',
          resource: 'delivery',
          resourceId: deliveryId,
          details: { orderId: row.orderId } as object,
        },
      });
      return true;
    });
    if (!issued) {
      throw new ConflictException({
        code: 'RIDER_LINK_UNAVAILABLE',
        message:
          'A rider link needs a delivery with a driver that hasn’t finished.',
      });
    }
    this.emit(businessId, deliveryId, row.orderId, null, 'rider_link');
    const url = riderLinkUrl(token);
    // CX10: texted to the driver only with RIDER_SMS_ENABLE + a DLT template
    // + the business's rider SMS setting (all off by default). The token is
    // handed over in memory, never awaited, never on an event; the SMS job
    // keeps it sealed, never the URL.
    this.guestChannels?.riderLinkIssued(businessId, deliveryId, token);
    return {
      url,
      expiresAt: expiresAt.toISOString(),
    };
  }

  // ==================== Rider page (plan §4.9, CX7) ====================

  /**
   * The delivery behind a rider link, by the SHA-256 of the token (the only
   * thing stored). Unknown, rotated or malformed → 404
   * `RIDER_LINK_NOT_FOUND`; a business that switched delivery off answers
   * the same; suspended/deleted → the blocked code; past
   * `riderTokenExpiresAt` → 410 `RIDER_LINK_EXPIRED`. Everything after this
   * is keyed by the row's own id + restaurantId.
   */
  private async riderDelivery(token: string, now: Date) {
    const notFound = () =>
      new NotFoundException({
        code: 'RIDER_LINK_NOT_FOUND',
        message:
          'This rider link isn’t valid any more. Ask the restaurant for a new one.',
      });
    if (!RIDER_TOKEN_RE.test(token)) throw notFound();
    const tokenHash = hashRiderToken(token);
    const row = await this.prisma.delivery.findFirst({
      where: { riderToken: tokenHash },
      select: {
        id: true,
        restaurantId: true,
        orderId: true,
        driverId: true,
        status: true,
        customerName: true,
        customerPhone: true,
        customerAddress: true,
        latitude: true,
        longitude: true,
        notes: true,
        etaFrom: true,
        etaTo: true,
        riderTokenExpiresAt: true,
        riderLocatedAt: true,
      },
    });
    if (!row || !row.driverId) throw notFound();
    const business = await this.prisma.restaurant.findUnique({
      where: { id: row.restaurantId },
      select: {
        name: true,
        logo: true,
        status: true,
        enabledFeatures: true,
        timezone: true,
        address: true,
        contact: true,
        settings: true,
        currency: true,
      },
    });
    if (!business || !business.enabledFeatures?.includes('delivery')) {
      throw notFound();
    }
    assertBusinessPubliclyUsable(business.status);
    if (!row.riderTokenExpiresAt || row.riderTokenExpiresAt <= now) {
      throw new GoneException({
        code: 'RIDER_LINK_EXPIRED',
        message: 'This rider link has expired.',
        details: { business: { name: business.name } },
      });
    }
    return { row, business, tokenHash };
  }

  /** Guest text for the rider: the erasure sentinel (`REDACTED`) becomes empty. */
  private static riderText(value: string | null | undefined): string {
    const v = (value ?? '').trim();
    return v === 'REDACTED' ? '' : v;
  }

  /** The business's delivery rules (`settings.ordering.onlineOrdering.delivery`). */
  private static deliveryRules(settings: unknown) {
    const s = (settings ?? {}) as {
      ordering?: { onlineOrdering?: { delivery?: unknown } };
    };
    return deliverySettingsOf(s.ordering?.onlineOrdering?.delivery);
  }

  /**
   * `GET public/rider/:token`: what the rider needs and nothing more. The
   * guest's name, number, address and exact pin only while the delivery is
   * under way (gone once it ends, though the link answers 2 h more); the
   * cash to collect from the server's balance; never the bill, the guest's
   * email or anything about other orders.
   */
  async riderJob(token: string, now: Date = new Date()): Promise<RiderJob> {
    const { row, business } = await this.riderDelivery(token, now);
    const order = await this.prisma.order.findFirst({
      where: { id: row.orderId, restaurantId: row.restaurantId },
      select: {
        orderNumber: true,
        dailyNumber: true,
        paymentStatus: true,
        balanceDue: true,
        currency: true,
        items: true,
        customerInfo: true,
      },
    });
    const ended = isTerminalDeliveryStatus(row.status);
    // QA-5 P1-1: a rider is only ever told to collect an order paid at the
    // door (cash / card on delivery, or one staff switched to COD), never
    // money the guest chose to pay online.
    const payAtDoor = isPayAtDoorMethod(
      orderPaymentMethod(order?.customerInfo),
    );
    const rules = DeliveryService.deliveryRules(business.settings);
    const contact = (business.contact ?? {}) as Record<string, unknown>;
    const due = Number(order?.balanceDue ?? 0);
    const unpaid = ['pending', 'partial'].includes(order?.paymentStatus ?? '');
    const lines = Array.isArray(order?.items)
      ? (order.items as Record<string, unknown>[])
          .filter((l) => !!l && typeof l === 'object')
          .map((l) => ({
            name: typeof l.name === 'string' ? l.name : '',
            quantity:
              Number(l.quantity) > 0 ? Math.floor(Number(l.quantity)) : 1,
          }))
          .filter((l) => l.name)
      : [];
    const fresh =
      !!row.riderLocatedAt &&
      now.getTime() - row.riderLocatedAt.getTime() <= RIDER_LOCATION_FRESH_MS;
    return {
      state: ended ? 'ended' : 'active',
      status: row.status,
      moves: [...riderMovesFrom(row.status)],
      next: riderNextMove(row.status),
      linkExpiresAt: row.riderTokenExpiresAt?.toISOString() ?? null,
      eta:
        !ended && row.etaFrom && row.etaTo
          ? { from: row.etaFrom.toISOString(), to: row.etaTo.toISOString() }
          : null,
      order: {
        callNumber: orderCallNumber(
          order?.orderNumber ?? '',
          order?.dailyNumber,
        ),
        lines,
        collect:
          !ended && unpaid && payAtDoor && due > 0
            ? {
                amount: due.toFixed(2),
                currency: order?.currency || business.currency || 'INR',
              }
            : null,
      },
      pickup: {
        name: business.name,
        address: storefrontAddressLine(business.address),
        location: storefrontMapPoint(business.address),
        phone:
          typeof contact.phone === 'string' && contact.phone.trim()
            ? contact.phone.trim()
            : null,
      },
      dropoff: ended
        ? null
        : {
            name: row.customerName ?? null,
            // A guest erased mid-delivery reads as the erasure sentinel: nothing to show.
            phone:
              DeliveryService.riderText(openText(row.customerPhone)) || null,
            address: DeliveryService.riderText(openText(row.customerAddress)),
            location:
              row.latitude != null && row.longitude != null
                ? { lat: row.latitude, lng: row.longitude }
                : null,
            notes: row.notes ?? null,
          },
      liveLocation: {
        allowed: rules.liveLocation,
        accepting: rules.liveLocation && riderLocationAccepted(row.status),
        sharing: !ended && fresh,
      },
      business: {
        name: business.name,
        logo: business.logo ?? null,
        timezone: business.timezone || 'Asia/Kolkata',
      },
    };
  }

  /**
   * `POST public/rider/:token/status`: Picked up → On the way → Delivered,
   * or Couldn't deliver with a reason. A move that is already done (the
   * rider page's offline queue sending it again) answers the job as it is;
   * any other move outside {@link canRiderMove} is a 409. The write is the
   * staff path's (race-safe, driver freed at the end, location cleared,
   * audit row) and also conditional on this link's hash.
   */
  async riderMove(
    token: string,
    status: string,
    reason?: { code?: RiderFailReason; text?: string },
    now: Date = new Date(),
    /** QA-5: "Collected ₹X — Cash / UPI", with `delivered` only. */
    collected?: RiderCollection,
    /** Where the request came from (the payment's audit row). */
    origin?: { ipAddress?: string; userAgent?: string },
  ): Promise<RiderJob> {
    const { row, tokenHash } = await this.riderDelivery(token, now);
    if (collected && status !== 'delivered') {
      throw new BadRequestException(
        'A collection is recorded only with Delivered.',
      );
    }
    if (status === 'delivered') {
      // Before the move: no payment for a delivery that can't be delivered
      // (moved meanwhile), and a resend after a lost answer replays.
      if (row.status !== 'delivered' && !canRiderMove(row.status, status)) {
        throw new ConflictException({
          code: 'DELIVERY_INVALID_TRANSITION',
          message: `This delivery can’t move from ${row.status.replace('_', ' ')} to delivered.`,
          details: { from: row.status, to: status },
        });
      }
      await this.collectAtDoor(row, collected, origin);
    }
    if (riderMoveSettled(row.status, status)) {
      // A resend of Delivered (lost answer): the order close is idempotent.
      if (status === 'delivered' && row.status === 'delivered') {
        await this.moveOrderWithDelivery(
          row.restaurantId,
          row.orderId,
          'delivered',
          null,
        );
      }
      return this.riderJob(token, now);
    }
    if (!canRiderMove(row.status, status)) {
      throw new ConflictException({
        code: 'DELIVERY_INVALID_TRANSITION',
        message: `This delivery can’t move from ${row.status.replace('_', ' ')} to ${status.replace('_', ' ')}.`,
        details: { from: row.status, to: status },
      });
    }
    const why =
      status === 'failed'
        ? [
            reason?.code ? RIDER_FAIL_REASON_TEXT[reason.code] : null,
            reason?.text?.trim() || null,
          ]
            .filter(Boolean)
            .join(': ') || RIDER_FAIL_REASON_TEXT.other
        : undefined;
    await this.updateDeliveryStatus(
      row.restaurantId,
      row.id,
      status,
      why,
      null,
      {
        tokenHash,
        now,
      },
    );
    return this.riderJob(token, now);
  }

  /**
   * QA-5 P0-1: the money a rider took at the door, as a real payment
   * (`PaymentService.recordDeliveryCollection`: re-validated under the
   * order lock, invoiced when it settles the bill, cash into the drawer or
   * late cash, UPI to verify). The rules, all on the server's figures:
   * - a resend of a collection already recorded replays it (idempotent per
   *   collection key, never a second payment);
   * - a cash-on-delivery order with money due can't be marked delivered
   *   without one (`DELIVERY_COLLECTION_REQUIRED`, the amount in details);
   * - the amount must be the balance due exactly: no partial or extra
   *   collection on the link (`DELIVERY_COLLECTION_MISMATCH`), the till
   *   settles any difference;
   * - nothing to collect any more (paid meanwhile) is `DELIVERY_ALREADY_PAID`;
   * - an online-pay order is never collected by a rider.
   * A delivery already delivered (by staff, within the link's grace) may
   * still record what the rider collected.
   */
  private async collectAtDoor(
    row: {
      id: string;
      restaurantId: string;
      orderId: string;
      driverId: string | null;
      status: string;
    },
    collected: RiderCollection | undefined,
    origin?: { ipAddress?: string; userAgent?: string },
  ): Promise<void> {
    const order = await this.prisma.order.findFirst({
      where: { id: row.orderId, restaurantId: row.restaurantId },
      select: {
        status: true,
        balanceDue: true,
        paymentStatus: true,
        currency: true,
        customerInfo: true,
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const currency = order.currency || 'INR';
    if (collected) {
      if (!this.payments) {
        throw new Error('Payments are not wired into DeliveryService');
      }
      const recorded = await this.payments.findDeliveryCollection(
        row.restaurantId,
        row.id,
        collected.idempotencyKey,
      );
      if (recorded) {
        // The same request again replays; another body with this key 409s.
        await this.payments.recordDeliveryCollection(
          row.restaurantId,
          {
            orderId: row.orderId,
            deliveryId: row.id,
            driverId: row.driverId,
            method: collected.method,
            amount: Number(collected.amount),
            idempotencyKey: collected.idempotencyKey,
          },
          origin,
        );
        return;
      }
    }
    const due = Number(order.balanceDue ?? 0);
    const unpaid = ['pending', 'partial'].includes(order.paymentStatus);
    const owed = unpaid && due > 0.004 && order.status !== 'cancelled';
    const method = orderPaymentMethod(order.customerInfo);
    const payAtDoor = isPayAtDoorMethod(method);
    if (!collected) {
      // A card on delivery is settled at the till (the rider records cash
      // or UPI only); everything else paid at the door needs a collection.
      if (
        owed &&
        payAtDoor &&
        method !== 'card' &&
        row.status !== 'delivered'
      ) {
        throw new ConflictException({
          code: 'DELIVERY_COLLECTION_REQUIRED',
          message: `Record the ${currency} ${due.toFixed(2)} you collected before marking it delivered.`,
          details: { amount: due.toFixed(2), currency },
        });
      }
      return;
    }
    if (!payAtDoor) {
      throw dispatchBlockError('awaiting_online_payment', due);
    }
    if (!owed) {
      throw new ConflictException({
        code: 'DELIVERY_ALREADY_PAID',
        message:
          'This order is already paid. There is nothing to collect: mark it delivered.',
      });
    }
    const amount = Number(collected.amount);
    if (!collectionMatches(amount, due)) {
      throw new ConflictException({
        code: 'DELIVERY_COLLECTION_MISMATCH',
        message: `The bill is ${currency} ${due.toFixed(2)}. Record exactly that, or ask the restaurant to settle the difference.`,
        details: { expected: due.toFixed(2), currency },
      });
    }
    try {
      await this.payments!.recordDeliveryCollection(
        row.restaurantId,
        {
          orderId: row.orderId,
          deliveryId: row.id,
          driverId: row.driverId,
          method: collected.method,
          amount: due,
          idempotencyKey: collected.idempotencyKey,
        },
        origin,
      );
    } catch (err) {
      await this.collectionLost(row, collected, due, currency, err);
    }
  }

  /**
   * The rider's collection was refused under the order lock (money review):
   * a resend of the same key that just committed replays; a payment that
   * landed meanwhile (the till, a gateway) is the coded
   * `DELIVERY_ALREADY_PAID` with an audit row of what the rider says they
   * took, so a manager can hand it back. Anything else is rethrown.
   */
  private async collectionLost(
    row: {
      id: string;
      restaurantId: string;
      orderId: string;
      driverId: string | null;
    },
    collected: RiderCollection,
    claimed: number,
    currency: string,
    err: unknown,
  ): Promise<void> {
    if (
      await this.payments!.findDeliveryCollection(
        row.restaurantId,
        row.id,
        collected.idempotencyKey,
      )
    ) {
      return;
    }
    const now = await this.prisma.order.findFirst({
      where: { id: row.orderId, restaurantId: row.restaurantId },
      select: { paymentStatus: true, balanceDue: true },
    });
    const settledMeanwhile =
      !!now &&
      (!['pending', 'partial'].includes(now.paymentStatus) ||
        Number(now.balanceDue ?? 0) < claimed - 0.004);
    const code = (
      err as { getResponse?: () => { code?: string } }
    ).getResponse?.()?.code;
    if (!settledMeanwhile && code !== 'GATEWAY_ATTEMPT_PENDING') throw err;
    await this.prisma.auditLog.create({
      data: {
        restaurantId: row.restaurantId,
        userId: null,
        action: 'delivery.collection_refused',
        resource: 'delivery',
        resourceId: row.id,
        details: {
          orderId: row.orderId,
          driverId: row.driverId,
          method: collected.method,
          claimedAmount: claimed,
          via: 'rider_link',
          reason:
            code === 'GATEWAY_ATTEMPT_PENDING'
              ? 'gateway_attempt'
              : 'paid_meanwhile',
        } as object,
      },
    });
    throw new ConflictException({
      code: 'DELIVERY_ALREADY_PAID',
      message: `This order was paid meanwhile, so the ${currency} ${claimed.toFixed(2)} wasn\u2019t recorded. Tell the restaurant; then mark it delivered.`,
    });
  }

  /**
   * `POST public/rider/:token/location`: the rider's latest point (no
   * trail), kept only while the food is with them, the business allows it
   * and the fix is good enough. Anything else is `{ accepted: false }`
   * (never an error the page has to handle). Coordinates rounded to 5 dp
   * (~1 m).
   */
  async riderLocation(
    token: string,
    at: { lat: number; lng: number; accuracy?: number },
    now: Date = new Date(),
  ): Promise<{ accepted: boolean; reason: string | null }> {
    const { row, business, tokenHash } = await this.riderDelivery(token, now);
    if (!DeliveryService.deliveryRules(business.settings).liveLocation) {
      return { accepted: false, reason: 'not_allowed' };
    }
    if (!riderLocationAccepted(row.status)) {
      return { accepted: false, reason: 'not_on_the_way' };
    }
    // A fix without its accuracy can't be trusted near a guest's door.
    if (at.accuracy == null || at.accuracy > RIDER_LOCATION_MAX_ACCURACY_M) {
      return { accepted: false, reason: 'imprecise' };
    }
    const r5 = (n: number) => Math.round(n * 1e5) / 1e5;
    const res = await this.prisma.delivery.updateMany({
      where: {
        id: row.id,
        restaurantId: row.restaurantId,
        riderToken: tokenHash,
        riderTokenExpiresAt: { gt: now },
        status: { in: ['picked_up', 'in_transit'] },
      },
      data: {
        riderLat: r5(at.lat),
        riderLng: r5(at.lng),
        riderLocatedAt: now,
      },
    });
    if (res.count !== 1) return { accepted: false, reason: 'not_on_the_way' };
    const last = row.riderLocatedAt?.getTime() ?? 0;
    if (now.getTime() - last >= RIDER_LOCATION_EMIT_MS) {
      this.emit(row.restaurantId, row.id, row.orderId, null, 'location');
    }
    return { accepted: true, reason: null };
  }

  /** `DELETE public/rider/:token/location`: the rider stopped sharing; the point goes now. */
  async riderStopSharing(token: string, now: Date = new Date()) {
    const { row, tokenHash } = await this.riderDelivery(token, now);
    await this.prisma.delivery.updateMany({
      where: {
        id: row.id,
        restaurantId: row.restaurantId,
        riderToken: tokenHash,
      },
      data: { riderLat: null, riderLng: null, riderLocatedAt: null },
    });
    if (row.riderLocatedAt) {
      this.emit(row.restaurantId, row.id, row.orderId, null, 'location');
    }
    return { accepted: true, reason: null };
  }

  // ==================== Board (BE-DLV-12) ====================

  private async boardRows(
    businessId: string,
    where: Record<string, unknown>,
    take?: number,
  ) {
    const rows = await this.boardQuery(businessId, where, take);
    const methods = await this.orderPaymentMethods(
      businessId,
      rows.map((r) => r.orderId),
    );
    return rows.map((r) => ({
      ...r,
      paymentMethod: methods.get(r.orderId) ?? null,
    }));
  }

  /**
   * QA-5: the guest's checkout method of each order, read as the one plain
   * JSON key (`customer_info->>'paymentMethod'`) so the board never loads the
   * guest's contact JSON. Tenant-scoped.
   */
  private async orderPaymentMethods(
    businessId: string,
    orderIds: string[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(orderIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<
      Array<{ id: string; paymentMethod: string | null }>
    >(
      Prisma.sql`SELECT id, customer_info->>'paymentMethod' AS "paymentMethod" FROM orders WHERE restaurant_id = ${businessId} AND id IN (${Prisma.join(ids)})`,
    );
    return new Map(
      rows
        .filter((r) => typeof r.paymentMethod === 'string' && r.paymentMethod)
        .map((r) => [r.id, r.paymentMethod as string]),
    );
  }

  private boardQuery(
    businessId: string,
    where: Record<string, unknown>,
    take?: number,
  ) {
    return this.prisma.delivery.findMany({
      where: { restaurantId: businessId, ...where },
      select: {
        id: true,
        orderId: true,
        status: true,
        customerName: true,
        customerPhone: true,
        customerAddress: true,
        latitude: true,
        longitude: true,
        deliveryFee: true,
        feeTax: true,
        estimatedMinutes: true,
        etaFrom: true,
        etaTo: true,
        notes: true,
        trackingToken: true,
        assignedAt: true,
        pickedUpAt: true,
        deliveredAt: true,
        endedAt: true,
        failedReason: true,
        createdAt: true,
        updatedAt: true,
        riderTokenExpiresAt: true,
        riderLat: true,
        riderLng: true,
        riderLocatedAt: true,
        resolution: true,
        order: {
          select: {
            id: true,
            orderNumber: true,
            dailyNumber: true,
            status: true,
            orderType: true,
            paymentStatus: true,
            balanceDue: true,
            createdAt: true,
          },
        },
        driver: {
          select: { id: true, name: true, phone: true, vehicleType: true },
        },
        zone: { select: { id: true, name: true } },
        band: { select: { id: true, maxKm: true } },
      },
      orderBy: { createdAt: 'desc' },
      ...(take && { take }),
    });
  }

  /**
   * One board row as the typed DTO: guest contact opened, unshaped. Every
   * staff exit passes it through `presentDeliveryBoardItem` for the caller's
   * role (QA-6 P1-2).
   */
  static toBoardItem(
    row: Omit<BoardRow, 'paymentMethod'> & { paymentMethod?: string | null },
    now: Date,
  ): DeliveryBoardItemDto {
    const trackingExpiry = trackingExpiresAt(row);
    const linkExpiry = row.riderTokenExpiresAt;
    const paymentMethod = row.paymentMethod ?? null;
    const balanceDue = Number(row.order.balanceDue ?? 0);
    return {
      id: row.id,
      orderId: row.orderId,
      status: row.status,
      order: {
        id: row.order.id,
        orderNumber: row.order.orderNumber,
        dailyNumber: row.order.dailyNumber ?? null,
        status: row.order.status,
        orderType: row.order.orderType,
        paymentStatus: row.order.paymentStatus,
        // Cash to collect on delivery (the rider's "Collect ₹540").
        balanceDue: balanceDue.toFixed(2),
        paymentMethod,
        createdAt: row.order.createdAt.toISOString(),
      },
      customerName: row.customerName ?? null,
      customerPhone: openText(row.customerPhone) || null,
      // Filled per role at the response boundary (presentDeliveryBoardItem).
      customerPhoneMasked: '',
      customerAddress: openText(row.customerAddress) || '',
      location:
        row.latitude != null && row.longitude != null
          ? { lat: row.latitude, lng: row.longitude }
          : null,
      pinHidden: false,
      notes: row.notes ?? null,
      deliveryFee: Number(row.deliveryFee).toFixed(2),
      feeTax: Number(row.feeTax ?? 0).toFixed(2),
      zone: row.zone ? { id: row.zone.id, name: row.zone.name } : null,
      band: row.band
        ? { id: row.band.id, maxKm: Number(row.band.maxKm) }
        : null,
      estimatedMinutes: row.estimatedMinutes ?? null,
      etaFrom: row.etaFrom?.toISOString() ?? null,
      etaTo: row.etaTo?.toISOString() ?? null,
      driver: row.driver
        ? {
            id: row.driver.id,
            name: row.driver.name,
            phone: row.driver.phone,
            vehicleType: row.driver.vehicleType ?? null,
          }
        : null,
      assignedAt: row.assignedAt?.toISOString() ?? null,
      pickedUpAt: row.pickedUpAt?.toISOString() ?? null,
      deliveredAt: row.deliveredAt?.toISOString() ?? null,
      endedAt: row.endedAt?.toISOString() ?? null,
      failedReason: row.failedReason ?? null,
      createdAt: row.createdAt.toISOString(),
      trackingToken:
        trackingExpiry && trackingExpiry <= now ? null : row.trackingToken,
      trackingExpiresAt: trackingExpiry?.toISOString() ?? null,
      riderLinkActive: !!linkExpiry && linkExpiry > now,
      riderLinkExpiresAt:
        linkExpiry && linkExpiry > now ? linkExpiry.toISOString() : null,
      riderLocation:
        row.riderLat != null && row.riderLng != null && row.riderLocatedAt
          ? {
              lat: row.riderLat,
              lng: row.riderLng,
              at: row.riderLocatedAt.toISOString(),
            }
          : null,
      resolution: row.resolution ?? null,
      needsAction: deliveryNeedsAction({
        status: row.status,
        resolution: row.resolution,
        orderStatus: row.order.status,
      }),
      // Only while it hasn't left: a delivery on its way may still finish.
      dispatchBlock: ['pending', 'assigned', 'failed'].includes(row.status)
        ? deliveryDispatchBlock({
            status: row.order.status,
            paymentMethod,
            balanceDue,
          })
        : null,
    };
  }

  /** One delivery as the board shows it (the response of every write). */
  async boardItem(businessId: string, deliveryId: string) {
    const [row] = await this.boardRows(businessId, { id: deliveryId }, 1);
    if (!row) throw new NotFoundException('Delivery not found');
    return DeliveryService.toBoardItem(row, new Date());
  }

  /**
   * `GET …/delivery/active` (BE-DLV-12): the open deliveries and the "Done"
   * column (delivered, failed or cancelled in the last
   * {@link DELIVERY_RECENT_HOURS} h, newest first, at most 30). The order is
   * a summary, never its lines or the guest's order JSON.
   */
  async getBoard(
    businessId: string,
    now: Date = new Date(),
  ): Promise<DeliveryBoardResponseDto> {
    const since = new Date(now.getTime() - DELIVERY_RECENT_HOURS * 3_600_000);
    // QA-5 P1-6: a failed delivery waiting for staff stays with the open
    // ones (whatever its age) until someone decides; never in "Done".
    const undecided = {
      status: 'failed',
      resolution: null,
      order: { status: { not: 'cancelled' } },
    };
    const [active, recent] = await Promise.all([
      this.boardRows(businessId, {
        OR: [{ status: { in: [...ACTIVE_DELIVERY_STATUSES] } }, undecided],
      }),
      this.boardRows(
        businessId,
        {
          status: { in: TERMINAL_STATUSES },
          OR: [
            { endedAt: { gte: since } },
            { endedAt: null, updatedAt: { gte: since } },
          ],
          NOT: undecided,
        },
        RECENT_LIMIT,
      ),
    ]);
    return {
      deliveries: active.map((r) => DeliveryService.toBoardItem(r, now)),
      recent: recent.map((r) => DeliveryService.toBoardItem(r, now)),
    };
  }

  // ==================== Public tracker (BE-DLV-08/09) ====================

  /**
   * `GET public/delivery/track/:token` (consumer-pages-plan v2 §12.2, CX1):
   * the delivery tracker for guests, under `public/` so the guest host's API
   * proxy forwards it (the legacy `delivery/track/:token` answers the same).
   * It carries nothing about the guest (no name, address, phone or pin) and
   * nothing internal (no driver id or availability): status, times, the fee,
   * the arrival window, the rider's name and vehicle, their number only while
   * the delivery is under way, and their shared point only while on the way
   * and fresh. Answers like an unknown link when the business turned
   * delivery off, 403/404 for a suspended or deleted business, and 410
   * `TRACKING_EXPIRED` {@link DELIVERY_TRACKING_TTL_DAYS} days after the end.
   */
  async trackDeliveryPublic(trackingToken: string, now: Date = new Date()) {
    const delivery = await this.prisma.delivery.findUnique({
      where: { trackingToken },
      select: {
        status: true,
        deliveryFee: true,
        feeTax: true,
        estimatedMinutes: true,
        etaFrom: true,
        etaTo: true,
        assignedAt: true,
        pickedUpAt: true,
        deliveredAt: true,
        endedAt: true,
        createdAt: true,
        updatedAt: true,
        riderLat: true,
        riderLng: true,
        riderLocatedAt: true,
        // CX8: the exact drop pin, only to measure "arriving" (never sent).
        latitude: true,
        longitude: true,
        order: { select: { orderNumber: true, dailyNumber: true } },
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

    const expiresAt = trackingExpiresAt(delivery);
    if (expiresAt && now.getTime() >= expiresAt.getTime()) {
      throw new GoneException({
        code: 'TRACKING_EXPIRED',
        message: 'This delivery link has expired.',
        details: { business: { name: business.name, slug: business.slug } },
      });
    }

    const ended = isTerminalDeliveryStatus(delivery.status);
    const driver = delivery.driver;
    const rider = guestRiderPosition(delivery, now);
    return {
      delivery: {
        state: ended ? ('ended' as const) : ('active' as const),
        status: delivery.status,
        orderNumber: delivery.order?.orderNumber ?? null,
        deliveryFee: Number(delivery.deliveryFee),
        feeTax: Number(delivery.feeTax ?? 0),
        estimatedMinutes: delivery.estimatedMinutes,
        etaFrom: ended ? null : (delivery.etaFrom?.toISOString() ?? null),
        etaTo: ended ? null : (delivery.etaTo?.toISOString() ?? null),
        assignedAt: delivery.assignedAt,
        pickedUpAt: delivery.pickedUpAt,
        deliveredAt: delivery.deliveredAt,
        endedAt: ended
          ? (delivery.endedAt ?? delivery.deliveredAt ?? delivery.updatedAt)
          : null,
        createdAt: delivery.createdAt,
        driver: driver
          ? {
              name: driver.name,
              vehicleType: driver.vehicleType ?? null,
              phone: RIDER_CONTACT_STATUSES.includes(delivery.status)
                ? driver.phone
                : null,
              location: rider.location,
              // CX8: near the drop pin the tracker says "Arriving" instead of a dot.
              arriving: rider.arriving,
            }
          : null,
      },
      business: { name: business.name, slug: business.slug },
    };
  }
}

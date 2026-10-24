import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import { PrismaService } from 'src/modules/prisma';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import { scrubContactDetails } from 'src/lib/common/utils/audit-redaction.util';
import { emitDeliveryUpdated } from 'src/lib/events/delivery.events';
import type {
  OrderCreatedInTxContext,
  OrderDeliveryCharge,
  OrderDeliveryChargeInput,
  OrderLifecycleHook,
} from 'src/lib/orders/order-lifecycle';
import { roundMoney } from 'src/lib/payments';
import {
  createPendingDelivery,
  formatDeliveryAddress,
} from './delivery-record';
import {
  resolveDeliveryCharge,
  type DeliveryCharge,
} from './delivery-zone-charge';

/**
 * ORD-2: the delivery pack's part of a till order, moved out of
 * `OrderService` behind the order lifecycle hooks: the zone/band fee
 * (BE-24, CX5) with a manager's override (BE-DLV-07), and the order's one
 * pending delivery row, written in the order transaction (BE-DLV-01, BE-14).
 */
@Injectable()
export class DeliveryOrderLifecycle implements OrderLifecycleHook {
  readonly name = 'delivery';
  readonly order = 200;

  constructor(
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /**
   * The delivery fee for a till order's pin: the matched zone's or distance
   * band's, see resolveDeliveryCharge.
   *
   * BE-DLV-07: a manager's `deliveryFeeOverride` replaces that fee and lets
   * an out-of-area, unpinned or below-minimum delivery through; STAFF get 403
   * `DELIVERY_FEE_OVERRIDE_FORBIDDEN`. The matched fee (null when nothing
   * matched) rides along for the audit row.
   */
  async deliveryCharge(
    input: OrderDeliveryChargeInput,
  ): Promise<OrderDeliveryCharge> {
    const override = input.deliveryFeeOverride;
    if (!override) {
      return resolveDeliveryCharge(
        this.prisma,
        input.businessId,
        input.deliveryLocation,
        roundMoney(input.subtotal),
        input.outletAddress,
      );
    }
    if (getRoleRank(input.actorRole ?? '') < getRoleRank(USER_ROLES.MANAGER)) {
      throw new ForbiddenException({
        code: 'DELIVERY_FEE_OVERRIDE_FORBIDDEN',
        message: 'Only a manager or owner can change the delivery fee.',
      });
    }
    let matched: DeliveryCharge | null = null;
    try {
      matched = await resolveDeliveryCharge(
        this.prisma,
        input.businessId,
        input.deliveryLocation,
        null,
        input.outletAddress,
      );
    } catch (error) {
      if (!(error instanceof BadRequestException)) throw error;
    }
    const amount = roundMoney(Math.max(0, Number(override.amount) || 0));
    return {
      ...(matched ?? {
        source: 'none' as const,
        zoneId: null,
        zoneName: null,
        bandId: null,
        bandMaxKm: null,
        distanceKm: null,
        estimatedMinutes: null,
        minOrderAmount: null,
      }),
      fee: amount,
      override: {
        amount,
        reason: scrubContactDetails(override.reason.trim(), 200),
        matchedFee: matched ? matched.fee : null,
      },
    };
  }

  async afterCreateInTx(
    tx: Prisma.TransactionClient,
    ctx: OrderCreatedInTxContext,
  ): Promise<void> {
    // A delivery order gets its one delivery row now, in the order
    // transaction (BE-DLV-01, BE-14): pending, with the customer and the fee
    // charged. An app order is delivered by the app's rider: never on our
    // board.
    if (ctx.order.orderType !== 'delivery' || ctx.app) return;
    const { businessId } = ctx;
    const info = ctx.customerInfo as {
      name?: string;
      phone?: string;
      address?: Parameters<typeof formatDeliveryAddress>[0];
    } | null;
    await createPendingDelivery(tx, {
      businessId,
      orderId: ctx.order.id,
      customerName: info?.name,
      customerPhone: info?.phone,
      customerAddress: formatDeliveryAddress(info?.address),
      deliveryFee: ctx.pricing.deliveryFee ?? 0,
      feeTax: ctx.pricing.deliveryFeeTax ?? 0,
      zoneId: ctx.delivery?.zoneId,
      bandId: ctx.delivery?.bandId,
      estimatedMinutes: ctx.delivery?.estimatedMinutes,
      location: ctx.deliveryLocation,
      prepMinutes: ctx.estimatedCompletionTime
        ? Math.max(
            0,
            Math.round(
              (ctx.estimatedCompletionTime.getTime() - Date.now()) / 60_000,
            ),
          )
        : null,
    });
    // BE-DLV-07: who overrode the fee, by how much and why (no PII).
    const override = ctx.delivery?.override;
    if (override) {
      await tx.auditLog.create({
        data: {
          businessId,
          userId: ctx.staffId || null,
          action: 'delivery.fee_override',
          resource: 'order',
          resourceId: ctx.order.id,
          details: {
            orderNumber: ctx.order.orderNumber,
            amount: override.amount,
            matchedFee: override.matchedFee,
            reason: override.reason,
          },
        },
      });
    }
    // BE-DLV-02: a till delivery order put a pending ticket on the board.
    const orderId = ctx.order.id;
    ctx.afterCommit(() =>
      emitDeliveryUpdated(this.eventEmitter, businessId, {
        deliveryId: null,
        orderId,
        status: 'pending',
        reason: 'created',
      }),
    );
  }
}

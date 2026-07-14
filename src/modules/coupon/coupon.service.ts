import {
  Injectable,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Coupon } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';

export interface CouponContext {
  subtotal: number;
  orderType: string; // 'takeaway' | 'delivery'
  endCustomerId?: string | null;
  /** Whether this is the customer's first order (for firstOrderOnly coupons). */
  isFirstOrder?: boolean;
}

export interface CouponResult {
  coupon: Coupon;
  discountAmount: number;
  freeDelivery: boolean;
}

@Injectable()
export class CouponService {
  constructor(private readonly prisma: PrismaService) {}

  // ==================== Admin CRUD ====================

  list(restaurantId: string) {
    return this.prisma.coupon.findMany({
      where: { restaurantId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async create(restaurantId: string, dto: CreateCouponDto) {
    this.assertValidDefinition(dto);
    try {
      return await this.prisma.coupon.create({
        data: {
          restaurantId,
          code: normalizeCode(dto.code),
          description: dto.description,
          discountType: dto.discountType,
          discountValue: dto.discountValue ?? 0,
          maxDiscount: dto.maxDiscount,
          minOrderValue: dto.minOrderValue ?? 0,
          firstOrderOnly: dto.firstOrderOnly ?? false,
          totalRedemptionLimit: dto.totalRedemptionLimit,
          perCustomerLimit: dto.perCustomerLimit,
          validFrom: dto.validFrom ? new Date(dto.validFrom) : null,
          validUntil: dto.validUntil ? new Date(dto.validUntil) : null,
          active: dto.active ?? true,
        },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new BadRequestException('A coupon with this code already exists');
      }
      throw e;
    }
  }

  async update(restaurantId: string, id: string, dto: UpdateCouponDto) {
    await this.getOwned(restaurantId, id);
    this.assertValidDefinition(dto);
    try {
      return await this.prisma.coupon.update({
        where: { id },
        data: {
          ...(dto.code !== undefined ? { code: normalizeCode(dto.code) } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description }
            : {}),
          ...(dto.discountType !== undefined
            ? { discountType: dto.discountType }
            : {}),
          ...(dto.discountValue !== undefined
            ? { discountValue: dto.discountValue }
            : {}),
          ...(dto.maxDiscount !== undefined
            ? { maxDiscount: dto.maxDiscount }
            : {}),
          ...(dto.minOrderValue !== undefined
            ? { minOrderValue: dto.minOrderValue }
            : {}),
          ...(dto.firstOrderOnly !== undefined
            ? { firstOrderOnly: dto.firstOrderOnly }
            : {}),
          ...(dto.totalRedemptionLimit !== undefined
            ? { totalRedemptionLimit: dto.totalRedemptionLimit }
            : {}),
          ...(dto.perCustomerLimit !== undefined
            ? { perCustomerLimit: dto.perCustomerLimit }
            : {}),
          ...(dto.validFrom !== undefined
            ? { validFrom: dto.validFrom ? new Date(dto.validFrom) : null }
            : {}),
          ...(dto.validUntil !== undefined
            ? { validUntil: dto.validUntil ? new Date(dto.validUntil) : null }
            : {}),
          ...(dto.active !== undefined ? { active: dto.active } : {}),
        },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new BadRequestException('A coupon with this code already exists');
      }
      throw e;
    }
  }

  async remove(restaurantId: string, id: string) {
    await this.getOwned(restaurantId, id);
    await this.prisma.coupon.delete({ where: { id } });
    return { deleted: true };
  }

  private async getOwned(restaurantId: string, id: string) {
    const coupon = await this.prisma.coupon.findFirst({
      where: { id, restaurantId },
    });
    if (!coupon) throw new NotFoundException('Coupon not found');
    return coupon;
  }

  private assertValidDefinition(dto: CreateCouponDto | UpdateCouponDto) {
    if (dto.discountType === 'percent' && (dto.discountValue ?? 0) > 100) {
      throw new BadRequestException('Percentage discount cannot exceed 100%');
    }
    if (
      (dto.discountType === 'flat' || dto.discountType === 'percent') &&
      dto.discountValue !== undefined &&
      dto.discountValue <= 0
    ) {
      throw new BadRequestException('Discount value must be greater than 0');
    }
    if (
      dto.validFrom &&
      dto.validUntil &&
      new Date(dto.validFrom) > new Date(dto.validUntil)
    ) {
      throw new BadRequestException('validFrom must be before validUntil');
    }
  }

  // ==================== Validation / apply ====================

  /**
   * Validates a code against an order context and returns the computed
   * discount. Throws BadRequestException with a customer-friendly message when
   * the coupon is invalid/ineligible. This is the single source of truth used
   * by both the checkout preview and the authoritative apply-at-order-time.
   */
  async validateAndCompute(
    restaurantId: string,
    code: string,
    ctx: CouponContext,
  ): Promise<CouponResult> {
    const coupon = await this.prisma.coupon.findFirst({
      where: { restaurantId, code: normalizeCode(code) },
    });
    if (!coupon || !coupon.active) {
      throw new BadRequestException('Invalid coupon code');
    }

    const now = new Date();
    if (coupon.validFrom && coupon.validFrom > now) {
      throw new BadRequestException('This coupon is not active yet');
    }
    if (coupon.validUntil && coupon.validUntil < now) {
      throw new BadRequestException('This coupon has expired');
    }

    if (ctx.subtotal < coupon.minOrderValue) {
      const gap = Math.ceil(coupon.minOrderValue - ctx.subtotal);
      throw new BadRequestException(
        `Add ${gap} more to your order to use this coupon`,
      );
    }

    if (
      coupon.discountType === 'free_delivery' &&
      ctx.orderType !== 'delivery'
    ) {
      throw new BadRequestException(
        'This coupon applies to delivery orders only',
      );
    }

    if (coupon.firstOrderOnly && ctx.isFirstOrder === false) {
      throw new BadRequestException(
        'This coupon is only valid on your first order',
      );
    }

    if (
      coupon.totalRedemptionLimit != null &&
      coupon.redemptionCount >= coupon.totalRedemptionLimit
    ) {
      throw new BadRequestException('This coupon has reached its usage limit');
    }

    if (coupon.perCustomerLimit != null && ctx.endCustomerId) {
      const used = await this.prisma.couponRedemption.count({
        where: { couponId: coupon.id, endCustomerId: ctx.endCustomerId },
      });
      if (used >= coupon.perCustomerLimit) {
        throw new BadRequestException('You have already used this coupon');
      }
    }

    return { coupon, ...computeDiscount(coupon, ctx.subtotal) };
  }

  /**
   * Records a redemption and bumps the coupon's usage counter. Must run inside
   * the order-creation transaction so the counter and the order commit together.
   */
  async recordRedemption(
    tx: Prisma.TransactionClient,
    input: {
      couponId: string;
      restaurantId: string;
      endCustomerId?: string | null;
      orderId?: string | null;
      discountAmount: number;
    },
  ) {
    await tx.couponRedemption.create({
      data: {
        couponId: input.couponId,
        restaurantId: input.restaurantId,
        endCustomerId: input.endCustomerId ?? null,
        orderId: input.orderId ?? null,
        discountAmount: input.discountAmount,
      },
    });
    await tx.coupon.update({
      where: { id: input.couponId },
      data: { redemptionCount: { increment: 1 } },
    });
  }
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function computeDiscount(
  coupon: Coupon,
  subtotal: number,
): { discountAmount: number; freeDelivery: boolean } {
  if (coupon.discountType === 'free_delivery') {
    // Discount is applied to the delivery fee by the caller, not the subtotal.
    return { discountAmount: 0, freeDelivery: true };
  }

  let d = 0;
  if (coupon.discountType === 'flat') {
    d = coupon.discountValue;
  } else if (coupon.discountType === 'percent') {
    d = (subtotal * coupon.discountValue) / 100;
    if (coupon.maxDiscount != null) d = Math.min(d, coupon.maxDiscount);
  }
  d = Math.min(d, subtotal); // never discount below zero
  return { discountAmount: Math.round(d * 100) / 100, freeDelivery: false };
}

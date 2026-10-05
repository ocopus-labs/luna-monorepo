import {
  Injectable,
  BadRequestException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, createHmac } from 'crypto';
import { Prisma, Coupon } from '@prisma/client';
import { phoneKey, zonedWallClockToUtc } from 'src/lib/common';
import { deriveSubkey, isEncryptionEnabled } from 'src/lib/crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';

export interface CouponContext {
  subtotal: number;
  orderType: string; // 'takeaway' | 'delivery'
  endCustomerId?: string | null;
  /** Whether this is the customer's first order (for firstOrderOnly coupons). */
  isFirstOrder?: boolean;
  /**
   * Phone typed at checkout. Lets a guest (no `endCustomerId`) be held to the
   * per-customer limit; keyed by the normalized `phoneKey`, never stored raw.
   */
  customerPhone?: string | null;
}

export interface CouponResult {
  coupon: Coupon;
  discountAmount: number;
  freeDelivery: boolean;
}

@Injectable()
export class CouponService {
  private readonly logger = new Logger(CouponService.name);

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
    const window = await this.resolveWindow(restaurantId, dto);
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
          validFrom: window.validFrom ?? null,
          validUntil: window.validUntil ?? null,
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
    const existing = await this.getOwned(restaurantId, id);
    const window = await this.resolveWindow(restaurantId, dto);
    // Validate the coupon as it will be after the patch, not the patch alone:
    // `{discountValue: 150}` on an existing percent coupon is still >100%.
    this.assertValidDefinition({
      discountType: (dto.discountType ??
        existing.discountType) as CreateCouponDto['discountType'],
      discountValue: dto.discountValue ?? existing.discountValue,
      validFrom:
        dto.validFrom !== undefined
          ? window.validFrom?.toISOString()
          : existing.validFrom?.toISOString(),
      validUntil:
        dto.validUntil !== undefined
          ? window.validUntil?.toISOString()
          : existing.validUntil?.toISOString(),
    });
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
            ? { validFrom: window.validFrom ?? null }
            : {}),
          ...(dto.validUntil !== undefined
            ? { validUntil: window.validUntil ?? null }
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

  /**
   * Turn the validity strings into instants. A date-only value (`2026-10-31`)
   * means that calendar day *in the business timezone*: `validFrom` is its
   * first instant and `validUntil` its last, so a coupon "valid until the
   * 31st" works all day on the 31st locally instead of dying at 00:00 UTC.
   * Full ISO timestamps are taken as given.
   */
  private async resolveWindow(
    restaurantId: string,
    dto: Pick<CreateCouponDto, 'validFrom' | 'validUntil'>,
  ): Promise<{ validFrom?: Date | null; validUntil?: Date | null }> {
    const needsZone = [dto.validFrom, dto.validUntil].some(
      (v) => typeof v === 'string' && DATE_ONLY.test(v),
    );
    let timezone = 'UTC';
    if (needsZone) {
      const r = await this.prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { timezone: true },
      });
      timezone = r?.timezone || 'UTC';
    }
    return {
      validFrom:
        dto.validFrom === undefined
          ? undefined
          : toInstant(dto.validFrom, 'start', timezone),
      validUntil:
        dto.validUntil === undefined
          ? undefined
          : toInstant(dto.validUntil, 'end', timezone),
    };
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

    assertWithinWindow(coupon, new Date());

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

    const limit = perCustomerCap(coupon);
    const who = identityFilter(
      ctx.endCustomerId,
      ctx.customerPhone ? couponCustomerKey(ctx.customerPhone) : null,
    );
    if (limit != null && who.length > 0) {
      const used = await this.prisma.couponRedemption.count({
        where: { couponId: coupon.id, OR: who },
      });
      if (used >= limit) {
        throw new BadRequestException('You have already used this coupon');
      }
    }

    return { coupon, ...computeDiscount(coupon, ctx.subtotal) };
  }

  /**
   * Records a redemption and bumps the coupon's usage counter. Must run inside
   * the order-creation transaction so the counter and the order commit
   * together; throwing here rolls the order back.
   *
   * This is the authoritative check (`validateAndCompute` is a preview that a
   * concurrent checkout can overtake):
   *  - the coupon row is locked `FOR UPDATE`, serializing every redemption of
   *    this coupon, so the per-customer count below can't be raced;
   *  - the total cap is a conditional increment (`redemptionCount < limit`),
   *    so N concurrent checkouts never exceed it;
   *  - one coupon per order (the unique `order_id` is the backstop);
   *  - active / window / minimum value / order type and the discount amount
   *    are re-checked against the locked coupon and the persisted order's
   *    server-side subtotal, and first-order-only counts the customer's other
   *    non-cancelled orders under a customer row lock;
   *  - per-customer limits count by `endCustomerId` for logged-in customers
   *    and by the keyed `phoneKey` hash for guests (phone read from the order
   *    when the caller doesn't pass it), so guest checkout can't reuse a
   *    one-per-customer coupon. A first-order-only coupon is one per customer.
   */
  async recordRedemption(
    tx: Prisma.TransactionClient,
    input: {
      couponId: string;
      restaurantId: string;
      endCustomerId?: string | null;
      /** The order being placed, already inserted in this transaction. */
      orderId: string;
      discountAmount: number;
      customerPhone?: string | null;
    },
  ) {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "coupons"
      WHERE "id" = ${input.couponId} AND "restaurant_id" = ${input.restaurantId}
      FOR UPDATE`;
    const coupon = locked.length
      ? await tx.coupon.findFirst({
          where: { id: input.couponId, restaurantId: input.restaurantId },
        })
      : null;
    if (!coupon || !coupon.active) {
      throw new BadRequestException('Invalid coupon code');
    }
    assertWithinWindow(coupon, new Date());

    if (!input.orderId) {
      // Unreachable for typed callers; kept for untyped (MCP / JS) ones.
      throw new BadRequestException(
        'A coupon must be redeemed against an order',
      );
    }

    const stacked = await tx.couponRedemption.findFirst({
      where: { orderId: input.orderId },
      select: { id: true },
    });
    if (stacked) {
      throw new BadRequestException('Only one coupon can be applied per order');
    }

    // Re-validate against the LOCKED coupon and the order as persisted in
    // this transaction, never the preview: the coupon may have been edited,
    // and the discount the order was priced with must be what the coupon
    // gives on the server-side subtotal.
    const order = await tx.order.findFirst({
      where: { id: input.orderId, restaurantId: input.restaurantId },
      select: {
        pricing: true,
        orderType: true,
        customerId: true,
        customerInfo: true,
      },
    });
    if (!order) {
      throw new BadRequestException('Order not found for coupon redemption');
    }
    const subtotal = Number(
      (order.pricing as { subtotal?: number } | null)?.subtotal ?? NaN,
    );
    if (!Number.isFinite(subtotal)) {
      throw new BadRequestException('Order has no subtotal to apply a coupon');
    }
    if (subtotal < coupon.minOrderValue) {
      throw new BadRequestException(
        'Order does not meet the minimum value for this coupon',
      );
    }
    if (
      coupon.discountType === 'free_delivery' &&
      order.orderType !== 'delivery'
    ) {
      throw new BadRequestException(
        'This coupon applies to delivery orders only',
      );
    }
    const expected = computeDiscount(coupon, subtotal).discountAmount;
    if (Math.abs(expected - input.discountAmount) > 0.005) {
      throw new BadRequestException(
        'This coupon has changed. Please re-apply it and try again',
      );
    }

    if (coupon.firstOrderOnly) {
      if (!order.customerId) {
        throw new BadRequestException(
          'This coupon is only valid on your first order',
        );
      }
      // Lock the customer so two concurrent "first" orders (even with two
      // different first-order coupons) serialize here; the second then sees
      // the first's committed order and is refused.
      //
      // FOR NO KEY UPDATE, not FOR UPDATE: each transaction has already
      // inserted its order row, whose customer_id FK took FOR KEY SHARE on
      // this customer. FOR UPDATE conflicts with KEY SHARE, so two concurrent
      // checkouts would each wait on the other's FK lock -> deadlock (40P01).
      // NO KEY UPDATE is compatible with KEY SHARE but still conflicts with
      // itself, so it serializes the two checkouts without deadlocking.
      await tx.$queryRaw`
        SELECT "id" FROM "customers"
        WHERE "id" = ${order.customerId} AND "restaurant_id" = ${input.restaurantId}
        FOR NO KEY UPDATE`;
      const prior = await tx.order.count({
        where: {
          restaurantId: input.restaurantId,
          customerId: order.customerId,
          id: { not: input.orderId },
          deletedAt: null,
          status: { notIn: ['cancelled'] },
        },
      });
      if (prior > 0) {
        throw new BadRequestException(
          'This coupon is only valid on your first order',
        );
      }
    }

    let phone = input.customerPhone ?? null;
    if (!phone) {
      const info = order.customerInfo as { phone?: unknown } | null;
      phone = typeof info?.phone === 'string' ? info.phone : null;
    }
    const customerKey = phone ? couponCustomerKey(phone) : null;

    const limit = perCustomerCap(coupon);
    const who = identityFilter(input.endCustomerId, customerKey);
    if (limit != null && who.length > 0) {
      const used = await tx.couponRedemption.count({
        where: { couponId: coupon.id, OR: who },
      });
      if (used >= limit) {
        throw new BadRequestException('You have already used this coupon');
      }
    }

    const bumped = await tx.coupon.updateMany({
      where: {
        id: coupon.id,
        restaurantId: input.restaurantId,
        ...(coupon.totalRedemptionLimit != null && {
          redemptionCount: { lt: coupon.totalRedemptionLimit },
        }),
      },
      data: { redemptionCount: { increment: 1 } },
    });
    if (bumped.count === 0) {
      throw new BadRequestException('This coupon has reached its usage limit');
    }

    try {
      await tx.couponRedemption.create({
        data: {
          couponId: input.couponId,
          restaurantId: input.restaurantId,
          endCustomerId: input.endCustomerId ?? null,
          orderId: input.orderId,
          customerKey,
          discountAmount: expected,
        },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new BadRequestException(
          'Only one coupon can be applied per order',
        );
      }
      throw e;
    }
  }

  /**
   * Give a cancelled order's coupon back: delete its redemption and decrement
   * the usage counter, so it stops counting against the total and
   * per-customer limits. Idempotent: the counter moves only for a row this
   * call actually deleted, so a duplicated cancel event releases once.
   */
  async releaseRedemptionForOrder(restaurantId: string, orderId: string) {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.couponRedemption.findMany({
        where: { restaurantId, orderId },
        select: { id: true, couponId: true },
      });
      let released = 0;
      for (const row of rows) {
        const deleted = await tx.couponRedemption.deleteMany({
          where: { id: row.id, restaurantId },
        });
        if (deleted.count === 0) continue;
        await tx.coupon.updateMany({
          where: { id: row.couponId, restaurantId, redemptionCount: { gt: 0 } },
          data: { redemptionCount: { decrement: 1 } },
        });
        released++;
      }
      if (released > 0) {
        this.logger.log(
          `Released ${released} coupon redemption(s) for cancelled order ${orderId}`,
        );
      }
      return released;
    });
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function toInstant(
  value: string | null,
  edge: 'start' | 'end',
  timezone: string,
): Date | null {
  if (!value) return null;
  if (!DATE_ONLY.test(value)) return new Date(value);
  const [y, m, d] = value.split('-').map(Number);
  if (edge === 'start') return zonedWallClockToUtc(y, m, d, timezone);
  // Last millisecond of the local day: the next local midnight, minus 1ms.
  return new Date(zonedWallClockToUtc(y, m, d + 1, timezone).getTime() - 1);
}

/** Validity window, both ends inclusive. */
function assertWithinWindow(coupon: Coupon, now: Date) {
  if (coupon.validFrom && now < coupon.validFrom) {
    throw new BadRequestException('This coupon is not active yet');
  }
  if (coupon.validUntil && now > coupon.validUntil) {
    throw new BadRequestException('This coupon has expired');
  }
}

/** Per-customer cap; a first-order-only coupon is at most once per customer. */
function perCustomerCap(coupon: Coupon): number | null {
  if (coupon.firstOrderOnly) {
    return Math.min(coupon.perCustomerLimit ?? 1, 1);
  }
  return coupon.perCustomerLimit;
}

function identityFilter(
  endCustomerId: string | null | undefined,
  customerKey: string | null,
): Prisma.CouponRedemptionWhereInput[] {
  const who: Prisma.CouponRedemptionWhereInput[] = [];
  if (endCustomerId) who.push({ endCustomerId });
  if (customerKey) who.push({ customerKey });
  return who;
}

const COUPON_CUSTOMER_KEY_INFO = 'coupon-customer-key-v1';
let unkeyedWarned = false;

/**
 * HMAC-SHA256 of the normalized phone (`phoneKey`), used to count a guest's
 * redemptions without storing the phone.
 *
 * ROTATION NOTE: the key derives from FIELD_ENCRYPTION_KEY, so rotating that
 * key changes every guest's customer key. Existing `coupon_redemptions` rows
 * then no longer match, i.e. guest per-customer and first-order coupon limits
 * effectively reset (logged-in customers, counted by endCustomerId, are
 * unaffected). Re-key `customer_key` as part of any key rotation if that
 * matters.
 *
 * The HMAC key is a dedicated HKDF subkey of FIELD_ENCRYPTION_KEY
 * (`coupon-customer-key-v1`). It deliberately does NOT use BLIND_INDEX_KEY, so
 * stored keys stay comparable if BLIND_INDEX_KEY is added or rotated later.
 * Without FIELD_ENCRYPTION_KEY it refuses (an unkeyed hash of a ~10-digit
 * phone is trivially brute-forced): only when NODE_ENV is
 * `development` or `test` does it fall back to an unkeyed SHA-256, with a
 * warning; any other NODE_ENV (staging included) throws.
 */
export function couponCustomerKey(phone: string): string {
  const key = phoneKey(phone);
  if (isEncryptionEnabled()) {
    return createHmac('sha256', deriveSubkey(COUPON_CUSTOMER_KEY_INFO))
      .update(key)
      .digest('hex');
  }
  const env = process.env.NODE_ENV;
  // Production, staging, unset, anything else: refuse rather than persist a
  // brute-forceable hash of the phone.
  if (env !== 'development' && env !== 'test') {
    throw new Error(
      'FIELD_ENCRYPTION_KEY is required to key coupon customer limits',
    );
  }
  if (!unkeyedWarned) {
    unkeyedWarned = true;
    new Logger(CouponService.name).warn(
      'FIELD_ENCRYPTION_KEY not set: coupon customer keys are UNKEYED hashes (dev only)',
    );
  }
  return createHash('sha256').update(`coupon-phone:${key}`).digest('hex');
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

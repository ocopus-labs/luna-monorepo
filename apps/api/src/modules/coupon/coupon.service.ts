import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { createHash, createHmac } from 'crypto';
import { Prisma, Coupon } from '@prisma/client';
import type {
  CouponChannel,
  CouponReleaseReason,
  CouponStatus,
} from '@ocopus/domain';
import { phoneKey, zonedWallClockToUtc } from 'src/lib/common';
import {
  deriveSubkey,
  isCiphertextEnvelope,
  isEncryptionEnabled,
  openContact,
} from 'src/lib/crypto';
import {
  couponDiscount,
  couponTermsOf,
  meetsCouponMinimum,
  money2,
  type OrderCouponTerms,
} from 'src/lib/loyalty';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCouponDto, UpdateCouponDto } from './dto/coupon.dto';
import { couponUsage } from './coupon-usage';
import {
  releaseCouponsForOrderTx,
  syncCouponRedemptionAmountTx,
} from './coupon-release';

type Db = Prisma.TransactionClient | PrismaService;

export interface CouponContext {
  subtotal: number;
  orderType: string;
  /** Where the code is being used. Defaults to `online`. */
  channel?: CouponChannel;
  /**
   * `public` (online / QR checkout) gets one `COUPON_INVALID` for every
   * refusal, so codes can't be probed (BE-CUS-46); `staff` (POS) gets the
   * specific reason.
   */
  audience?: 'public' | 'staff';
  endCustomerId?: string | null;
  /** The per-business customer attached to the order (POS). */
  customerId?: string | null;
  /** Whether this is the customer's first order (for firstOrderOnly coupons). */
  isFirstOrder?: boolean;
  /**
   * QA-6: signed in, but not as an identity a customer-limited coupon can be
   * keyed on (sign-in at checkout off, phone not verified). Such a code is
   * refused with `COUPON_PHONE_VERIFICATION_REQUIRED` instead of "sign in".
   */
  accountUnverified?: boolean;
  /**
   * Phone typed at checkout. Lets a guest (no `endCustomerId`) be held to the
   * per-customer limit; keyed by the normalized `phoneKey`, never stored raw.
   */
  customerPhone?: string | null;
}

export interface CouponResult {
  coupon: Coupon;
  terms: OrderCouponTerms;
  discountAmount: number;
  freeDelivery: boolean;
}

/** A coupon refusal, before it is shaped for the audience. */
type Refusal = {
  code:
    | 'COUPON_INVALID'
    | 'COUPON_EXPIRED'
    | 'COUPON_NOT_STARTED'
    | 'COUPON_LIMIT_REACHED'
    | 'COUPON_ALREADY_USED'
    | 'COUPON_FIRST_ORDER_ONLY'
    | 'COUPON_DELIVERY_ONLY'
    | 'COUPON_MIN_ORDER_NOT_MET'
    | 'COUPON_CHANNEL_UNAVAILABLE'
    | 'COUPON_CUSTOMER_REQUIRED'
    | 'COUPON_SIGN_IN_REQUIRED'
    | 'COUPON_PHONE_VERIFICATION_REQUIRED';
  message: string;
  extra?: Record<string, unknown>;
};

/** Refusals a customer may see as-is: they need the customer to act. */
const PUBLIC_REFUSALS = new Set<Refusal['code']>([
  'COUPON_INVALID',
  'COUPON_SIGN_IN_REQUIRED',
  'COUPON_PHONE_VERIFICATION_REQUIRED',
]);

function refuse(r: Refusal, audience: 'public' | 'staff' = 'staff'): never {
  if (audience === 'public' && !PUBLIC_REFUSALS.has(r.code)) {
    throw new UnprocessableEntityException({
      code: 'COUPON_INVALID',
      message: "This code can't be used on this order.",
    });
  }
  throw new UnprocessableEntityException({
    code: r.code,
    message: r.message,
    ...r.extra,
    ...(r.extra && { details: r.extra }),
  });
}

@Injectable()
export class CouponService {
  private readonly logger = new Logger(CouponService.name);

  constructor(private readonly prisma: PrismaService) {}

  // ==================== Admin ====================

  private async timezoneOf(businessId: string): Promise<string> {
    const r = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { timezone: true },
    });
    return r?.timezone || 'UTC';
  }

  /** The list with server-computed status and use counts (BE-CUS-31). */
  async list(businessId: string, opts: { status?: CouponStatus } = {}) {
    const rows = await this.prisma.coupon.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
    });
    const now = new Date();
    const coupons = rows.map((c) => CouponService.view(c, now));
    const counts: Record<CouponStatus | 'all', number> = {
      all: coupons.length,
      active: 0,
      scheduled: 0,
      expired: 0,
      inactive: 0,
      archived: 0,
    };
    for (const c of coupons) counts[c.status]++;
    return {
      coupons: opts.status
        ? coupons.filter((c) => c.status === opts.status)
        : coupons,
      counts,
    };
  }

  /** Codes the till may suggest: live and accepted at the POS. */
  async listApplicable(businessId: string) {
    const { coupons } = await this.list(businessId, { status: 'active' });
    return coupons
      .filter((c) => c.channels.includes('pos'))
      .map((c) => ({
        id: c.id,
        code: c.code,
        description: c.description,
        discountType: c.discountType,
        discountValue: c.discountValue,
        maxDiscount: c.maxDiscount,
        minOrderValue: c.minOrderValue,
        requiresCustomer: c.requiresCustomer,
      }));
  }

  /**
   * One coupon with its redemptions (customer name or "Guest", no PII) and
   * its use per week (counts and discount only, UI-4e).
   */
  async get(businessId: string, id: string) {
    const coupon = await this.getOwned(businessId, id);
    const [redemptions, usage] = await Promise.all([
      this.prisma.couponRedemption.findMany({
        where: { businessId, couponId: id },
        orderBy: { createdAt: 'desc' },
        take: 200,
        include: {
          customer: { select: { id: true, name: true, status: true } },
        },
      }),
      couponUsage(this.prisma, businessId, id),
    ]);
    const orderIds = redemptions
      .map((r) => r.orderId)
      .filter((v): v is string => Boolean(v));
    const orders = orderIds.length
      ? await this.prisma.order.findMany({
          where: { businessId, id: { in: orderIds } },
          select: { id: true, orderNumber: true },
        })
      : [];
    const numberOf = new Map(orders.map((o) => [o.id, o.orderNumber]));
    return {
      coupon: CouponService.view(coupon, new Date()),
      usage,
      redemptions: redemptions.map((r) => ({
        id: r.id,
        createdAt: r.createdAt,
        orderId: r.orderId,
        orderNumber: r.orderId ? (numberOf.get(r.orderId) ?? null) : null,
        customerId: r.customer?.id ?? null,
        // A name only: never a phone, never ciphertext. Erased → a label.
        customerName:
          r.customer?.status === 'erased' ? null : (r.customer?.name ?? null),
        discountAmount: money2(r.discountAmount),
        releasedAt: r.releasedAt,
        releaseReason: r.releaseReason as CouponReleaseReason | null,
      })),
    };
  }

  static statusOf(c: Coupon, now: Date): CouponStatus {
    if (c.archivedAt) return 'archived';
    if (!c.active) return 'inactive';
    if (c.validUntil && now > c.validUntil) return 'expired';
    if (
      c.totalRedemptionLimit != null &&
      c.redemptionCount >= c.totalRedemptionLimit
    ) {
      return 'expired';
    }
    if (c.validFrom && now < c.validFrom) return 'scheduled';
    return 'active';
  }

  static view(c: Coupon, now: Date) {
    return {
      id: c.id,
      code: c.code,
      description: c.description,
      discountType: c.discountType,
      discountValue: money2(c.discountValue),
      maxDiscount: c.maxDiscount == null ? null : money2(c.maxDiscount),
      minOrderValue: money2(c.minOrderValue),
      firstOrderOnly: c.firstOrderOnly,
      totalRedemptionLimit: c.totalRedemptionLimit,
      perCustomerLimit: c.perCustomerLimit,
      redemptionCount: c.redemptionCount,
      validFrom: c.validFrom,
      validUntil: c.validUntil,
      active: c.active,
      archivedAt: c.archivedAt,
      channels: c.channels as CouponChannel[],
      requiresCustomer: c.requiresCustomer,
      status: CouponService.statusOf(c, now),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }

  async create(businessId: string, dto: CreateCouponDto) {
    this.assertValidDefinition(dto);
    const window = await this.resolveWindow(businessId, dto);
    try {
      const created = await this.prisma.coupon.create({
        data: {
          businessId,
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
          channels: dto.channels?.length
            ? [...new Set(dto.channels)]
            : undefined,
          // D10: a per-customer or first-order rule needs a known customer.
          requiresCustomer:
            dto.perCustomerLimit != null || dto.firstOrderOnly === true,
        },
      });
      return CouponService.view(created, new Date());
    } catch (e) {
      throw CouponService.codeExists(e);
    }
  }

  async update(businessId: string, id: string, dto: UpdateCouponDto) {
    const existing = await this.getOwned(businessId, id);
    const window = await this.resolveWindow(businessId, dto);
    // Validate the coupon as it will be after the patch, not the patch alone:
    // `{discountValue: 150}` on an existing percent coupon is still >100%.
    this.assertValidDefinition({
      discountType: (dto.discountType ??
        existing.discountType) as CreateCouponDto['discountType'],
      discountValue: dto.discountValue ?? Number(existing.discountValue),
      validFrom:
        dto.validFrom !== undefined
          ? window.validFrom?.toISOString()
          : existing.validFrom?.toISOString(),
      validUntil:
        dto.validUntil !== undefined
          ? window.validUntil?.toISOString()
          : existing.validUntil?.toISOString(),
    });
    const perCustomerLimit =
      dto.perCustomerLimit !== undefined
        ? dto.perCustomerLimit
        : existing.perCustomerLimit;
    const firstOrderOnly = dto.firstOrderOnly ?? existing.firstOrderOnly;
    try {
      // Edits apply to new redemptions only; orders already priced keep
      // their discount (customers-brief §9).
      const written = await this.prisma.coupon.updateMany({
        where: { id, businessId },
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
          ...(dto.channels !== undefined
            ? { channels: [...new Set(dto.channels)] }
            : {}),
          requiresCustomer: perCustomerLimit != null || firstOrderOnly,
        },
      });
      if (written.count === 0) throw new NotFoundException('Coupon not found');
    } catch (e) {
      throw CouponService.codeExists(e);
    }
    return CouponService.view(
      await this.getOwned(businessId, id),
      new Date(),
    );
  }

  /**
   * Delete a coupon that was never used. One with uses is refused (409
   * `COUPON_IN_USE`): archive it instead, so its history and limits survive.
   */
  async remove(businessId: string, id: string) {
    const coupon = await this.getOwned(businessId, id);
    const uses = await this.prisma.couponRedemption.count({
      where: { businessId, couponId: id },
    });
    if (coupon.redemptionCount > 0 || uses > 0) {
      throw new ConflictException({
        code: 'COUPON_IN_USE',
        message: 'This coupon has been used. Archive it instead.',
        uses: Math.max(uses, coupon.redemptionCount),
        details: { uses: Math.max(uses, coupon.redemptionCount) },
      });
    }
    try {
      await this.prisma.coupon.deleteMany({ where: { id, businessId } });
    } catch (e) {
      // A redemption landed in between: the RESTRICT FK refuses the delete.
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2003'
      ) {
        throw new ConflictException({
          code: 'COUPON_IN_USE',
          message: 'This coupon has been used. Archive it instead.',
        });
      }
      throw e;
    }
    return { deleted: true };
  }

  async setArchived(businessId: string, id: string, archived: boolean) {
    await this.getOwned(businessId, id);
    await this.prisma.coupon.updateMany({
      where: { id, businessId },
      data: { archivedAt: archived ? new Date() : null },
    });
    return CouponService.view(
      await this.getOwned(businessId, id),
      new Date(),
    );
  }

  private static codeExists(e: unknown): unknown {
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === 'P2002'
    ) {
      return new ConflictException({
        code: 'COUPON_CODE_EXISTS',
        message: 'Another coupon already uses this code.',
      });
    }
    return e;
  }

  private async getOwned(businessId: string, id: string) {
    const coupon = await this.prisma.coupon.findFirst({
      where: { id, businessId },
    });
    if (!coupon) throw new NotFoundException('Coupon not found');
    return coupon;
  }

  /**
   * Turn the validity strings into instants. A date-only value (`2026-10-31`)
   * means that calendar day *in the business timezone*: `validFrom` is its
   * first instant and `validUntil` its last.
   */
  private async resolveWindow(
    businessId: string,
    dto: Pick<CreateCouponDto, 'validFrom' | 'validUntil'>,
  ): Promise<{ validFrom?: Date | null; validUntil?: Date | null }> {
    const needsZone = [dto.validFrom, dto.validUntil].some(
      (v) => typeof v === 'string' && DATE_ONLY.test(v),
    );
    const timezone = needsZone ? await this.timezoneOf(businessId) : 'UTC';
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
      throw new UnprocessableEntityException(
        'Percentage discount cannot exceed 100%',
      );
    }
    if (
      (dto.discountType === 'flat' || dto.discountType === 'percent') &&
      dto.discountValue !== undefined &&
      dto.discountValue <= 0
    ) {
      throw new UnprocessableEntityException(
        'Discount value must be greater than 0',
      );
    }
    if (
      dto.validFrom &&
      dto.validUntil &&
      new Date(dto.validFrom) > new Date(dto.validUntil)
    ) {
      throw new UnprocessableEntityException(
        'validFrom must be before validUntil',
      );
    }
  }

  // ==================== Validation / apply ====================

  /** The `coupons` feature is on for this business (BE-CUS-25). */
  async assertFeatureOn(db: Db, businessId: string) {
    const r = await db.business.findUnique({
      where: { id: businessId },
      select: { enabledFeatures: true },
    });
    if (!(r?.enabledFeatures ?? []).includes('coupons')) {
      throw new ForbiddenException({
        code: 'FEATURE_DISABLED',
        feature: 'coupons',
        details: { feature: 'coupons' },
        message: 'Coupons are switched off for this business.',
      });
    }
  }

  /**
   * Validate a code against an order context and compute the discount. The
   * checkout preview and the POS quote/apply use this; the authoritative
   * check is `recordRedemption` under the coupon lock.
   */
  async validateAndCompute(
    businessId: string,
    code: string,
    ctx: CouponContext,
  ): Promise<CouponResult> {
    const audience = ctx.audience ?? 'public';
    await this.assertFeatureOn(this.prisma, businessId);
    const coupon = await this.prisma.coupon.findFirst({
      where: { businessId, code: normalizeCode(code) },
    });
    if (!coupon || !coupon.active || coupon.archivedAt) {
      refuse(
        {
          code: 'COUPON_INVALID',
          message: "This code doesn't exist or isn't active.",
        },
        audience,
      );
    }
    this.checkRules(coupon, ctx, audience);

    const limit = perCustomerCap(coupon);
    const who = identityFilter(
      ctx.endCustomerId,
      ctx.customerId,
      ctx.customerPhone ? couponCustomerKey(ctx.customerPhone) : null,
    );
    if (limit != null && who.length > 0) {
      const used = await this.prisma.couponRedemption.count({
        where: { couponId: coupon.id, releasedAt: null, OR: who },
      });
      if (used >= limit) {
        refuse(
          {
            code: 'COUPON_ALREADY_USED',
            message: 'This customer has already used this coupon.',
          },
          audience,
        );
      }
    }
    const terms = couponTermsOf(coupon);
    return { coupon, terms, ...couponDiscount(terms, ctx.subtotal) };
  }

  /** Window, channel, order type, minimum, first order, cap, known customer. */
  private checkRules(
    coupon: Coupon,
    ctx: CouponContext,
    audience: 'public' | 'staff',
  ) {
    const now = new Date();
    if (coupon.validFrom && now < coupon.validFrom) {
      refuse(
        {
          code: 'COUPON_NOT_STARTED',
          message: 'This coupon is not active yet.',
        },
        audience,
      );
    }
    if (coupon.validUntil && now > coupon.validUntil) {
      refuse(
        { code: 'COUPON_EXPIRED', message: 'This coupon has expired.' },
        audience,
      );
    }
    const channel = ctx.channel ?? 'online';
    if (!(coupon.channels ?? []).includes(channel)) {
      refuse(
        {
          code: 'COUPON_CHANNEL_UNAVAILABLE',
          message: `This coupon isn't accepted here (${channel}).`,
        },
        audience,
      );
    }
    // The till doesn't waive a zone fee: free delivery is an online code.
    if (coupon.discountType === 'free_delivery' && channel === 'pos') {
      refuse(
        {
          code: 'COUPON_CHANNEL_UNAVAILABLE',
          message: "Free-delivery codes can't be used at the till.",
        },
        audience,
      );
    }
    if (
      coupon.discountType === 'free_delivery' &&
      ctx.orderType !== 'delivery'
    ) {
      refuse(
        {
          code: 'COUPON_DELIVERY_ONLY',
          message: 'This coupon applies to delivery orders only.',
        },
        audience,
      );
    }
    const terms = couponTermsOf(coupon);
    if (!meetsCouponMinimum(terms, ctx.subtotal)) {
      refuse(
        {
          code: 'COUPON_MIN_ORDER_NOT_MET',
          message: `The order needs to be at least ${terms.minOrderValue.toFixed(2)} for this coupon.`,
          extra: { minOrderValue: terms.minOrderValue },
        },
        audience,
      );
    }
    if (
      coupon.requiresCustomer ||
      coupon.firstOrderOnly ||
      coupon.perCustomerLimit != null
    ) {
      if (channel === 'pos' && !ctx.customerId) {
        refuse(
          {
            code: 'COUPON_CUSTOMER_REQUIRED',
            message: 'Attach the customer to the order to use this coupon.',
          },
          audience,
        );
      }
      if (channel !== 'pos' && !ctx.endCustomerId && ctx.accountUnverified) {
        refuse(
          {
            code: 'COUPON_PHONE_VERIFICATION_REQUIRED',
            message: 'Verify your phone number to use this coupon.',
          },
          audience,
        );
      }
      if (channel !== 'pos' && !ctx.endCustomerId) {
        refuse(
          {
            code: 'COUPON_SIGN_IN_REQUIRED',
            message: 'Sign in to use this coupon.',
          },
          audience,
        );
      }
    }
    if (coupon.firstOrderOnly && ctx.isFirstOrder === false) {
      refuse(
        {
          code: 'COUPON_FIRST_ORDER_ONLY',
          message: 'This coupon is only valid on a first order.',
        },
        audience,
      );
    }
    if (
      coupon.totalRedemptionLimit != null &&
      coupon.redemptionCount >= coupon.totalRedemptionLimit
    ) {
      refuse(
        {
          code: 'COUPON_LIMIT_REACHED',
          message: 'This coupon has reached its usage limit.',
        },
        audience,
      );
    }
  }

  /**
   * Record a redemption and bump the coupon's usage counter, inside the
   * order's transaction, so the counter and the order commit together.
   *
   * The authoritative check (the preview can be overtaken):
   *  - the coupon row is locked `FOR UPDATE`, serializing every redemption of
   *    this coupon, so the per-customer count below can't be raced;
   *  - the total cap is a conditional increment (`redemptionCount < limit`);
   *  - one live coupon per order (the partial unique `order_id WHERE
   *    released_at IS NULL` is the backstop);
   *  - window / channel / order type / minimum and the discount amount are
   *    re-checked against the locked coupon and the persisted order's
   *    subtotal; first-order-only counts the customer's other live orders
   *    under a customer row lock;
   *  - per-customer limits count live redemptions by end customer, by the
   *    attached customer, or by the keyed phone hash for guests.
   */
  async recordRedemption(
    tx: Prisma.TransactionClient,
    input: {
      couponId: string;
      businessId: string;
      endCustomerId?: string | null;
      customerId?: string | null;
      orderId: string;
      discountAmount: number;
      customerPhone?: string | null;
      channel?: CouponChannel;
      audience?: 'public' | 'staff';
    },
  ) {
    const audience = input.audience ?? 'public';
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "coupons"
      WHERE "id" = ${input.couponId} AND "business_id" = ${input.businessId}
      FOR UPDATE`;
    const coupon = locked.length
      ? await tx.coupon.findFirst({
          where: { id: input.couponId, businessId: input.businessId },
        })
      : null;
    if (!coupon || !coupon.active || coupon.archivedAt) {
      refuse(
        {
          code: 'COUPON_INVALID',
          message: "This code doesn't exist or isn't active.",
        },
        audience,
      );
    }
    if (!input.orderId) {
      throw new UnprocessableEntityException(
        'A coupon must be redeemed against an order',
      );
    }

    const stacked = await tx.couponRedemption.findFirst({
      where: {
        businessId: input.businessId,
        orderId: input.orderId,
        releasedAt: null,
      },
      select: { id: true },
    });
    if (stacked) {
      throw new ConflictException({
        code: 'COUPON_ONE_PER_ORDER',
        message: 'Only one coupon can be applied per order.',
      });
    }

    const order = await tx.order.findFirst({
      where: { id: input.orderId, businessId: input.businessId },
      select: {
        pricing: true,
        orderType: true,
        customerId: true,
        customerInfo: true,
      },
    });
    if (!order)
      throw new NotFoundException('Order not found for coupon redemption');
    const subtotal = Number(
      (order.pricing as { subtotal?: number } | null)?.subtotal ?? NaN,
    );
    if (!Number.isFinite(subtotal)) {
      throw new UnprocessableEntityException(
        'Order has no subtotal to apply a coupon',
      );
    }
    const customerId = input.customerId ?? order.customerId ?? null;
    this.checkRules(
      coupon,
      {
        subtotal,
        orderType: order.orderType,
        channel: input.channel ?? 'online',
        endCustomerId: input.endCustomerId,
        customerId,
      },
      audience,
    );
    const terms = couponTermsOf(coupon);
    const expected = couponDiscount(terms, subtotal).discountAmount;
    if (Math.abs(expected - input.discountAmount) > 0.005) {
      throw new ConflictException({
        code: 'COUPON_CHANGED',
        message: 'This coupon has changed. Re-apply it and try again.',
      });
    }

    if (coupon.firstOrderOnly) {
      if (!order.customerId) {
        refuse(
          {
            code: 'COUPON_FIRST_ORDER_ONLY',
            message: 'This coupon is only valid on a first order.',
          },
          audience,
        );
      }
      // FOR NO KEY UPDATE, not FOR UPDATE: the order row inserted in this
      // transaction holds FOR KEY SHARE on the customer through its FK; NO KEY
      // UPDATE is compatible with that but still serializes two checkouts.
      await tx.$queryRaw`
        SELECT "id" FROM "customers"
        WHERE "id" = ${order.customerId} AND "business_id" = ${input.businessId}
        FOR NO KEY UPDATE`;
      const prior = await tx.order.count({
        where: {
          businessId: input.businessId,
          customerId: order.customerId,
          id: { not: input.orderId },
          deletedAt: null,
          status: { notIn: ['cancelled'] },
        },
      });
      if (prior > 0) {
        refuse(
          {
            code: 'COUPON_FIRST_ORDER_ONLY',
            message: 'This coupon is only valid on a first order.',
          },
          audience,
        );
      }
    }

    const limit = perCustomerCap(coupon);
    let phone = input.customerPhone ?? null;
    if (!phone) {
      // Sealed at rest (compliance PR-2).
      const stored = (order.customerInfo as { phone?: unknown } | null)?.phone;
      const info = openContact(order.customerInfo) as { phone?: unknown };
      phone = typeof info?.phone === 'string' ? info.phone : null;
      // A sealed phone no configured key opens (a dropped key after a
      // rotation) must not lift the per-customer cap: fail closed.
      if (
        limit != null &&
        typeof stored === 'string' &&
        isCiphertextEnvelope(stored) &&
        (!phone || isCiphertextEnvelope(phone))
      ) {
        throw new ServiceUnavailableException(
          'The coupon limit could not be checked right now. Try again.',
        );
      }
    }
    const customerKey = phone ? couponCustomerKey(phone) : null;

    const who = identityFilter(input.endCustomerId, customerId, customerKey);
    if (limit != null && who.length > 0) {
      const used = await tx.couponRedemption.count({
        where: { couponId: coupon.id, releasedAt: null, OR: who },
      });
      if (used >= limit) {
        refuse(
          {
            code: 'COUPON_ALREADY_USED',
            message: 'This customer has already used this coupon.',
          },
          audience,
        );
      }
    }

    const bumped = await tx.coupon.updateMany({
      where: {
        id: coupon.id,
        businessId: input.businessId,
        ...(coupon.totalRedemptionLimit != null && {
          redemptionCount: { lt: coupon.totalRedemptionLimit },
        }),
      },
      data: { redemptionCount: { increment: 1 } },
    });
    if (bumped.count === 0) {
      refuse(
        {
          code: 'COUPON_LIMIT_REACHED',
          message: 'This coupon has reached its usage limit.',
        },
        audience,
      );
    }

    try {
      await tx.couponRedemption.create({
        data: {
          couponId: input.couponId,
          businessId: input.businessId,
          endCustomerId: input.endCustomerId ?? null,
          customerId,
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
        throw new ConflictException({
          code: 'COUPON_ONE_PER_ORDER',
          message: 'Only one coupon can be applied per order.',
        });
      }
      throw e;
    }
    return terms;
  }

  /**
   * Give an order's coupon use back, inside the caller's transaction:
   * cancelled, refunded in full, removed by staff, or dropped because the
   * order fell below the minimum. The row is kept (history) with
   * `released_at` and a reason; the counter moves only for a row this call
   * released, so a replay releases once. Runs whether or not the `coupons`
   * feature is on now (D17).
   */
  releaseForOrderTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    reason: CouponReleaseReason,
  ): Promise<number> {
    return releaseCouponsForOrderTx(tx, businessId, orderId, reason);
  }

  syncRedemptionAmountTx(
    tx: Prisma.TransactionClient,
    businessId: string,
    orderId: string,
    discountAmount: number,
  ) {
    return syncCouponRedemptionAmountTx(
      tx,
      businessId,
      orderId,
      discountAmount,
    );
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

/** Per-customer cap; a first-order-only coupon is at most once per customer. */
function perCustomerCap(coupon: Coupon): number | null {
  if (coupon.firstOrderOnly) {
    return Math.min(coupon.perCustomerLimit ?? 1, 1);
  }
  return coupon.perCustomerLimit;
}

function identityFilter(
  endCustomerId: string | null | undefined,
  customerId: string | null | undefined,
  customerKey: string | null,
): Prisma.CouponRedemptionWhereInput[] {
  const who: Prisma.CouponRedemptionWhereInput[] = [];
  if (endCustomerId) who.push({ endCustomerId });
  if (customerId) who.push({ customerId });
  if (customerKey) who.push({ customerKey });
  return who;
}

const COUPON_CUSTOMER_KEY_INFO = 'coupon-customer-key-v1';
let unkeyedWarned = false;

/**
 * HMAC-SHA256 of the normalized phone (`phoneKey`), used to count a guest's
 * redemptions without storing the phone. The HMAC key is a dedicated HKDF
 * subkey of FIELD_ENCRYPTION_KEY (`coupon-customer-key-v1`); rotating that key
 * resets guest limits (re-key `customer_key` with any rotation). Without the
 * key it refuses outside development/test (an unkeyed hash of a ~10-digit
 * phone is trivially brute-forced).
 */
export function couponCustomerKey(phone: string): string {
  const key = phoneKey(phone);
  if (isEncryptionEnabled()) {
    return createHmac('sha256', deriveSubkey(COUPON_CUSTOMER_KEY_INFO))
      .update(key)
      .digest('hex');
  }
  const env = process.env.NODE_ENV;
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

export function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

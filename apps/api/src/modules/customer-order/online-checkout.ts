import type { BusinessId, OrderId } from '@ocopus/domain';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { isCheckoutMethodAccepted } from '@ocopus/domain';
import { v4 as uuidv4 } from 'uuid';
import { generateOrderNumber, requestFingerprint } from 'src/lib/common';
import type { assignDailyNumber } from 'src/lib/common/utils/daily-number.util';
import { openText, sealContact, sealText } from 'src/lib/crypto';
import {
  orderCurrency,
  PAYABLE_ORDER_PAYMENT_STATUSES,
  roundMoney,
} from 'src/lib/payments';
import type { GuestDeliveryCharge } from 'src/lib/packs/guest-delivery.port';
import type { CouponResult } from 'src/modules/coupon';
import type {
  OrderAuditEntry,
  OrderItem,
  OrderPricing,
  OrderTimestamps,
} from 'src/modules/order';
import {
  publicOrderDiscounts,
  publicOrderItems,
  publicOrderPricing,
} from './customer-cart-pricing';
import type { OnlineOrderCheckoutDto } from './dto';
import type { OnlineCartPrice } from './online-cart-price';
import { assertQrOrderPayable } from './qr-order-guard';

/** CX4 switches a checkout runs under (see `OnlineOrderService.checkout`). */
export interface CheckoutOptions {
  optionalSession?: boolean;
  signInOptional?: boolean;
}

/** One checkout call, as the controller hands it over. */
export interface CheckoutRequest {
  slug: string;
  dto: OnlineOrderCheckoutDto;
  endCustomer: Record<string, unknown> | undefined;
  /** The phone's burst slot; a place that fails gives it back (QA P2-11). */
  phoneHold: { release?: () => void };
  opts: CheckoutOptions;
}

/** The new order's number, time and tracking token, minted together. */
export interface CheckoutStamp {
  orderNumber: string;
  now: string;
  trackingToken: string;
}

/** Who the order is for (see `OnlineOrderService.resolveCheckoutParty`). */
export interface CheckoutParty {
  /** The per-business guest record the order and coupon are keyed on. */
  customer: { id: string };
  /** The account identity after linking (undefined = a guest for coupons). */
  identity: Record<string, unknown> | undefined;
  /** QA-6 P1-3: the account that placed it, whenever a session came along. */
  placedById: string | undefined;
  /** Signed in with sign-in off but not phone-verified (coupon rule). */
  signedInUnverified: boolean;
}

/** A coupon line as `orders.discounts_applied` stores it. */
export interface CheckoutDiscountLine {
  id: string;
  code: string;
  couponId: string;
  type: string;
  amount: number;
  freeDelivery: boolean;
}

/** Everything the order transaction writes, priced and resolved. */
export interface CheckoutWrite {
  businessId: BusinessId;
  currency: string;
  dto: OnlineOrderCheckoutDto;
  stamp: CheckoutStamp;
  idempotencyKey: string | undefined;
  fingerprint: string | null;
  party: CheckoutParty;
  orderItems: OrderItem[];
  pricing: OrderPricing;
  discountsApplied: CheckoutDiscountLine[];
  auditTrail: OrderAuditEntry[];
  delivery: GuestDeliveryCharge | null;
  couponResult: CouponResult | null;
  prepMinutes: number;
}

/** The coupon echo on a checkout answer. */
export interface CheckoutCouponSummary {
  code: string;
  discountAmount: number;
  freeDelivery: boolean;
}

/** A checkout body without its UI language (i18n PR 4), for the fingerprint. */
export function withoutLocale<T extends { locale?: unknown }>(
  dto: T,
): Omit<T, 'locale'> {
  const rest: T = { ...dto };
  delete rest.locale;
  return rest;
}

/**
 * The idempotency fingerprint of a checkout (BE-01), or null without a key.
 * The UI language isn't the order: a retry after a switch replays. With
 * sign-in at checkout off the account is a bonus, not part of the request
 * (CX4): a session that expired or appeared between attempts must not turn a
 * retry into a second order.
 */
export function checkoutFingerprint(req: CheckoutRequest): string | null {
  if (!req.dto.idempotencyKey) return null;
  const accountIsBonus = req.opts.signInOptional || req.opts.optionalSession;
  return requestFingerprint({
    ...withoutLocale(req.dto),
    endCustomerId: accountIsBonus ? null : (req.endCustomer?.id ?? null),
  });
}

/** The new order's number, timestamp and tracking token. */
export function newCheckoutStamp(): CheckoutStamp {
  return {
    orderNumber: generateOrderNumber(),
    now: new Date().toISOString(),
    trackingToken: uuidv4(),
  };
}

/** A delivery order needs an address. */
export function assertDeliveryAddress(dto: OnlineOrderCheckoutDto): void {
  if (dto.orderType === 'delivery' && !dto.deliveryAddress) {
    throw new BadRequestException(
      'Delivery address is required for delivery orders',
    );
  }
}

/**
 * The owner's accepted methods. Their `online` covers the business's own
 * gateway the storefront pays through (`razorpay`).
 */
export function assertCheckoutMethodAccepted(
  accepted: string[],
  paymentMethod: string,
): void {
  if (isCheckoutMethodAccepted(accepted, paymentMethod)) return;
  throw new BadRequestException({
    code: 'PAYMENT_METHOD_NOT_ACCEPTED',
    message: `Payment method "${paymentMethod}" is not accepted. Accepted: ${accepted.join(', ')}`,
    details: { accepted },
  });
}

/** The coupon as the order's one discount line (none without a coupon). */
export function checkoutDiscounts(
  couponResult: CouponResult | null,
): CheckoutDiscountLine[] {
  if (!couponResult) return [];
  return [
    {
      id: uuidv4(),
      code: couponResult.coupon.code,
      couponId: couponResult.coupon.id,
      type: couponResult.freeDelivery
        ? 'free_delivery'
        : couponResult.coupon.discountType,
      amount: couponResult.discountAmount,
      freeDelivery: couponResult.freeDelivery,
    },
  ];
}

/** The order's own audit trail: the create entry, with no guest PII. */
export function checkoutAuditTrail(
  dto: OnlineOrderCheckoutDto,
  itemCount: number,
  now: string,
  priced: { couponResult: CouponResult | null } & Omit<
    OnlineCartPrice,
    'pricing'
  >,
): OrderAuditEntry[] {
  const { couponResult } = priced;
  return [
    {
      action: 'order.create',
      performedBy: 'customer',
      performedAt: now,
      details: {
        orderType: dto.orderType,
        orderSource: 'online',
        orderChannel: 'online',
        itemCount,
        // No guest name or address in the trail (compliance PR-1): the
        // order's customer and delivery address hold them.
        paymentMethod: dto.paymentMethod,
        ...(dto.deliveryAddress && { hasDeliveryAddress: true }),
        ...(couponResult && {
          couponCode: couponResult.coupon.code,
          discountAmount: couponResult.discountAmount,
          deliveryFeeWaived: priced.deliveryFeeWaived,
        }),
        ...(priced.freeDeliveryApplied && { freeDeliveryAbove: true }),
      },
    },
  ];
}

/**
 * Phone and email sealed at rest (compliance PR-2); the JSON-path keys
 * (trackingToken, paymentMethod) stay readable.
 */
function sealedCustomerInfo(w: CheckoutWrite): object {
  const { dto } = w;
  return sealContact(
    {
      name: dto.customerName,
      phone: dto.customerPhone,
      email: dto.customerEmail || null,
      trackingToken: w.stamp.trackingToken,
      paymentMethod: dto.paymentMethod,
      // The account that placed it: only that account sees the tracking
      // token in its history (the per-restaurant Customer may be shared
      // through an unverified phone).
      endCustomerId: w.party.placedById ?? null,
      // i18n PR 4: the checkout language (not PII).
      ...(dto.locale && { locale: dto.locale }),
    },
    { untrusted: true },
  ) as object;
}

/** The `orders` row a checkout creates. */
export function onlineOrderData(
  w: CheckoutWrite,
  daily: Awaited<ReturnType<typeof assignDailyNumber>>,
): Prisma.OrderUncheckedCreateInput {
  const { dto, stamp, pricing } = w;
  const timestamps: OrderTimestamps = { placedAt: stamp.now };
  return {
    orderNumber: stamp.orderNumber,
    dailyNumber: daily.dailyNumber,
    businessDay: daily.businessDay,
    businessId: w.businessId,
    currency: w.currency,
    idempotencyKey: w.idempotencyKey ?? null,
    idempotencyHash: w.fingerprint,
    customerId: w.party.customer.id,
    // QA-6 P1-3: the placing account, never used to link `customer`.
    endCustomerId: w.party.placedById ?? null,
    tableId: null,
    tableNumber: null,
    staffId: null,
    staffName: null,
    orderSource: 'online',
    orderType: dto.orderType,
    orderChannel: 'online',
    deliveryAddress: sealText(dto.deliveryAddress || null, {
      untrusted: true,
    }),
    deliveryNotes: dto.deliveryNotes || null,
    // The indexed column the track routes look up; the JSON copy stays for
    // older readers.
    trackingToken: stamp.trackingToken,
    customerInfo: sealedCustomerInfo(w),
    items: w.orderItems as unknown as object[],
    pricing: pricing as unknown as object,
    discountsApplied: w.discountsApplied as unknown as object[],
    paymentStatus: 'pending',
    balanceDue: pricing.total,
    status: 'pending_approval',
    priority: 'normal',
    timestamps: timestamps as unknown as object,
    auditTrail: w.auditTrail as unknown as object[],
  };
}

/**
 * Everything the order transaction writes, from the checkout's context and
 * its resolved parts. The coupon's discount line (and its id) is minted here,
 * after the tracking token, as before.
 */
export function checkoutWriteOf(
  ctx: {
    restaurant: { id: string; currency: string };
    dto: OnlineOrderCheckoutDto;
    idempotencyKey: string | undefined;
    fingerprint: string | null;
    onlineConfig: { estimatedPrepTime: number };
  },
  parts: {
    stamp: CheckoutStamp;
    party: CheckoutParty;
    orderItems: OrderItem[];
    priced: OnlineCartPrice;
    delivery: GuestDeliveryCharge | null;
    couponResult: CouponResult | null;
  },
): CheckoutWrite {
  const { stamp, priced, couponResult, orderItems } = parts;
  return {
    businessId: ctx.restaurant.id,
    currency: ctx.restaurant.currency,
    dto: ctx.dto,
    stamp,
    idempotencyKey: ctx.idempotencyKey,
    fingerprint: ctx.fingerprint,
    party: parts.party,
    orderItems,
    pricing: priced.pricing,
    discountsApplied: checkoutDiscounts(couponResult),
    auditTrail: checkoutAuditTrail(ctx.dto, orderItems.length, stamp.now, {
      couponResult,
      deliveryFeeWaived: priced.deliveryFeeWaived,
      freeDeliveryApplied: priced.freeDeliveryApplied,
    }),
    delivery: parts.delivery,
    couponResult,
    prepMinutes: ctx.onlineConfig.estimatedPrepTime,
  };
}

/** The order's pending delivery row, with the customer and the fee charged. */
export function pendingDeliveryOf(w: CheckoutWrite, orderId: OrderId) {
  const { dto, pricing, delivery } = w;
  return {
    businessId: w.businessId,
    orderId,
    customerName: dto.customerName,
    customerPhone: dto.customerPhone,
    customerAddress: dto.deliveryAddress ?? '',
    deliveryFee: pricing.deliveryFee ?? 0,
    feeTax: pricing.deliveryFeeTax ?? 0,
    notes: dto.deliveryNotes,
    zoneId: delivery?.zoneId,
    bandId: delivery?.bandId,
    estimatedMinutes: delivery?.estimatedMinutes,
    location: dto.deliveryLocation,
    prepMinutes: w.prepMinutes,
  };
}

/** The coupon redemption the order transaction records. */
export function redemptionOf(w: CheckoutWrite, orderId: OrderId) {
  return {
    couponId: w.couponResult.coupon.id,
    businessId: w.businessId,
    customerId: w.party.customer.id,
    channel: 'online' as const,
    endCustomerId: (w.party.identity?.id as string | undefined) ?? null,
    orderId,
    discountAmount: w.couponResult.discountAmount,
  };
}

/** The tenant audit row for the new order: ids, never the guest's name. */
export function checkoutAuditLog(
  w: CheckoutWrite,
  orderId: OrderId,
): Prisma.AuditLogUncheckedCreateInput {
  return {
    businessId: w.businessId,
    userId: null,
    action: 'order.create',
    resource: 'order',
    resourceId: orderId,
    details: {
      orderNumber: w.stamp.orderNumber,
      orderSource: 'online',
      orderChannel: 'online',
      orderType: w.dto.orderType,
      // An id, never the guest's name (compliance PR-1).
      customerId: w.party.customer.id,
      total: w.pricing.total,
    } as object,
  };
}

/** The coupon echo for a fresh checkout. */
export function couponSummaryOf(
  couponResult: CouponResult | null,
): CheckoutCouponSummary | null {
  if (!couponResult) return null;
  return {
    code: couponResult.coupon.code,
    discountAmount: couponResult.discountAmount,
    freeDelivery: couponResult.freeDelivery,
  };
}

/** The coupon echo for a replay, read back from the stored discount lines. */
export function storedCouponSummary(
  discountsApplied: unknown,
): CheckoutCouponSummary | null {
  const coupon = (
    (discountsApplied ?? []) as Array<{
      code?: string;
      couponId?: string;
      amount?: number;
      freeDelivery?: boolean;
    }>
  ).find((d) => d.couponId);
  if (!coupon) return null;
  return {
    code: coupon.code,
    discountAmount: Number(coupon.amount ?? 0),
    freeDelivery: coupon.freeDelivery === true,
  };
}

/** The checkout answer: the public order, its tracking token and coupon. */
export function checkoutResponse(
  order: Prisma.OrderGetPayload<object>,
  trackingToken: string,
  estimatedPrepTime: number,
  coupon: CheckoutCouponSummary | null,
) {
  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      dailyNumber: order.dailyNumber ?? null,
      status: order.status,
      paymentStatus: order.paymentStatus,
      items: publicOrderItems(order.items),
      pricing: publicOrderPricing(order.pricing),
      discountsApplied: publicOrderDiscounts(order.discountsApplied),
      orderType: order.orderType,
      orderChannel: order.orderChannel,
      deliveryAddress: openText(order.deliveryAddress),
      deliveryNotes: order.deliveryNotes,
      createdAt: order.createdAt,
    },
    trackingToken,
    estimatedPrepTime,
    ...(coupon && { coupon }),
  };
}

// ── Gateway preconditions (Stripe intent, Razorpay order) ───────────────

/**
 * CH-1b: the payment statuses an online payment may start from. A partially
 * paid order (staff took some cash, a split) is payable for what is left.
 * Both gateways use this one rule.
 */
export const ONLINE_PAYABLE_STATUSES = PAYABLE_ORDER_PAYMENT_STATUSES;

/**
 * The order a guest may start paying: this business's, not deleted, with
 * money still due. One lookup for every gateway (CH-1b; Razorpay used to
 * skip `deletedAt` and `partial`).
 */
export function payableOrderWhere(
  businessId: BusinessId,
  orderId: OrderId,
): Prisma.OrderWhereInput {
  return {
    id: orderId,
    businessId,
    deletedAt: null,
    paymentStatus: { in: [...ONLINE_PAYABLE_STATUSES] },
  };
}

/** The order fields a payment start reads. */
type PayableOrder = Parameters<typeof assertQrOrderPayable>[0];

/**
 * The shared precondition of starting an online payment: the order exists
 * for this business with money due, isn't cancelled, and (QR) may be paid.
 */
export function assertOrderOpenForPayment<T extends PayableOrder>(
  order: T | null,
): T {
  if (!order) throw new NotFoundException('Order not found or already paid');
  if (order.status === 'cancelled') {
    throw new BadRequestException('This order was cancelled');
  }
  assertQrOrderPayable(order);
  return order;
}

/** A payment can only start for a positive amount. */
export function assertPayableAmount(amount: number): void {
  if (!(amount > 0)) {
    throw new BadRequestException('Order has no payable amount');
  }
}

/**
 * The server total is what gets charged. The client's amount is only checked
 * so a client showing a stale price gets an error instead of a surprise.
 */
export function assertClientAmountMatches(
  serverTotal: number,
  clientAmount: number,
): void {
  if (!(Math.abs(serverTotal - clientAmount) <= 0.01)) {
    throw new BadRequestException('Amount mismatch');
  }
}

/** What a gateway is asked to charge, in major units. */
export interface OnlineCharge {
  amount: number;
  currency: string;
}

/**
 * CH-1b: what an online payment charges, for every gateway. The amount is
 * what is still owed (`balanceDue`, rounded to the paisa), so a partly paid
 * order is charged the remainder and settlement (which applies at most the
 * balance) never sees a planned overpayment. The currency is the order's
 * (`orderCurrency`: stamped from the business at checkout), the same value
 * settlement checks the capture against: never the client's. A client
 * amount, when sent, must match (a stale screen gets "Amount mismatch"
 * instead of a different charge); a client currency is ignored.
 */
export function onlineChargeOf(
  order: { balanceDue: unknown; currency?: string | null },
  clientAmount?: unknown,
): OnlineCharge {
  const amount = roundMoney(Number(order.balanceDue ?? 0));
  assertPayableAmount(amount);
  if (clientAmount !== undefined && clientAmount !== null) {
    assertClientAmountMatches(amount, Number(clientAmount));
  }
  return { amount, currency: orderCurrency(order.currency) };
}

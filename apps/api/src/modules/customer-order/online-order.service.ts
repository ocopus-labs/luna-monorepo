import { isCustomerPhoneOtpEnabled } from 'src/lib/sms/sms-boot-check';
import { publicStorefront } from 'src/lib/storefront';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitOrderAwaitingApproval } from 'src/lib/events/push.events';
import { emitSettingsChanged } from 'src/lib/events/settings.events';
import {
  assertBusinessFeatureGranted,
  businessFeatureGranted,
  consumeOrderQuota,
  loadGuestFeatureState,
  storefrontPlanOf,
  type GuestFeatureState,
} from 'src/lib/billing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { assignDailyNumber } from 'src/lib/common/utils/daily-number.util';
import { assertQrOrderPayable } from './qr-order-guard';
import { projectPublicMenu } from './public-menu';
import {
  Inject,
  Injectable,
  Logger,
  Optional,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  UnprocessableEntityException,
  ForbiddenException,
} from '@nestjs/common';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  createPendingDelivery,
  initialEtaWindow,
} from 'src/modules/delivery/delivery-record';
import { emitDeliveryUpdated } from 'src/lib/events/delivery.events';
import { emitGuestOrderPlaced } from 'src/lib/events/guest.events';
import { normalizePhone } from 'src/lib/common/utils/phone.util';
import {
  resolveDeliveryCharge,
  type DeliveryCharge,
} from 'src/modules/delivery/delivery-zone-charge';
import { OrderGateway } from 'src/modules/order/order.gateway';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { DodoService } from 'src/modules/subscription/dodo/dodo.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { DeliveryZoneService } from 'src/modules/delivery/delivery-zone.service';
import { PaymentCredentialsService } from 'src/modules/payment-credentials';
import { StripeGateway } from 'src/modules/payment/gateways/stripe.gateway';
import {
  RazorpayService,
  RazorpaySettlementService,
} from 'src/modules/payment';
import {
  priceOrder,
  toPricingLines,
} from 'src/modules/tax/utils/order-pricing';
import {
  CONTACT_RESTAURANT_MESSAGE,
  markPaymentStarted,
  recordUnappliedCaptureAlert,
} from 'src/lib/payments';
import {
  storeOpenState,
  type StoreOpenState,
} from 'src/lib/common/utils/store-hours.util';
import {
  normaliseBusinessHoursInput,
  type BusinessHours,
} from 'src/lib/common/utils/business-hours.util';
import { StockAvailabilityService } from 'src/modules/inventory/stock-availability.service';
import {
  applyCartTax,
  cartServiceCharge,
  assertCartStock,
  publicOrderDiscounts,
  publicOrderItems,
  publicOrderPricing,
  loadCustomerMenu,
  cartItemIds,
  quoteLines,
  resolveCartItems,
} from './customer-cart-pricing';
import {
  PAY_AT_DOOR_METHODS,
  belowMinimumBlocker,
  codRefusalError,
  deliveryBlockerFrom,
  deliveryClosedBlocker,
  deliverySettingsFrom,
  exceptionMessage,
  onlineOrderingConfigOf,
  onlineOrderingDisabled,
  orderTypeBlocker,
  storeClosed,
  storeClosedBlocker,
  type OrderBlocker,
} from './online-order-rules';
import { Prisma } from '@prisma/client';
import {
  BUSINESS_GATEWAYS,
  COD_REFUSAL_CODES,
  codRefusal,
  freeDeliveryApplies,
  haversineKm,
  isCheckoutMethodAccepted,
  storefrontMapPoint,
  type DeliverySettings,
  resolveBusinessPalette,
  settingsVersionOf,
  type BusinessGateway,
} from '@ocopus/domain';
import { v4 as uuidv4 } from 'uuid';
import { PhoneBurstLimiter } from 'src/lib/qr-abuse';
import {
  assertBusinessPubliclyUsable,
  assertSameRequest,
  generateOrderNumber,
  idempotencyKeyReused,
  isUniqueViolation,
  requestFingerprint,
} from 'src/lib/common';
import {
  findOrCreateCustomerByPhone,
  sealContact,
  sealText,
  openText,
} from 'src/lib/crypto';
import type { OrderingSettings, OnlineOrderingConfig } from './interfaces';
import {
  DEFAULT_ORDERING_SETTINGS,
  DEFAULT_ONLINE_ORDERING_CONFIG,
} from './interfaces';
import type {
  OnlineOrderCheckoutDto,
  OnlineQuoteDto,
  UpdateOnlineOrderingSettingsDto,
} from './dto';
import type {
  OrderItem,
  OrderPricing,
  OrderTimestamps,
  OrderAuditEntry,
} from 'src/modules/order/interfaces';
import {
  CustomerLinkerService,
  type EndCustomerSummary,
} from 'src/modules/customer-auth';
import { CouponService, type CouponResult } from 'src/modules/coupon';

/**
 * CX5 (plan §4.12): a signed-in account whose phone is verified and, when a
 * checkout phone is given, is that phone (canonical E.164). A typed number
 * alone never counts as verified.
 */
export function hasVerifiedPhone(
  endCustomer: Record<string, unknown> | undefined,
  checkoutPhone: string | null,
): boolean {
  if (!endCustomer || endCustomer.phoneNumberVerified !== true) return false;
  const own = normalizePhone(
    typeof endCustomer.phoneNumber === 'string'
      ? endCustomer.phoneNumber
      : null,
  );
  if (!own) return false;
  return checkoutPhone === null || normalizePhone(checkoutPhone) === own;
}

/**
 * QA-6 P1-3: the account a coupon and the per-business guest record may be
 * keyed on. With sign-in at checkout on, the session is required and linked
 * as before (CX4). With it off, any valid session places the order *for the
 * account* (`orders.end_customer_id`), but only an account whose own phone is
 * OTP-verified is an identity here: the guest record is linked by that
 * verified number and identity-gated coupons (first order, per customer)
 * count it. An unverified account (a Google sign-in) is a guest for those, so
 * a throwaway account never claims a typed number's record, its points or a
 * fresh first-order coupon.
 */
export function checkoutIdentity(
  endCustomer: Record<string, unknown> | undefined,
  signInRequired: boolean,
): Record<string, unknown> | undefined {
  if (!endCustomer || typeof endCustomer.id !== 'string') return undefined;
  if (signInRequired) return endCustomer;
  return hasVerifiedPhone(endCustomer, null) ? endCustomer : undefined;
}

/**
 * CX5: a partial delivery-settings save over what is stored. Delivery hours
 * are checked like business hours (BE-SET-06) and stored normalised; `null`
 * clears them (= the business hours).
 */
export function mergeDeliverySettings(
  stored: unknown,
  patch: object,
): Partial<DeliverySettings> {
  const base =
    stored && typeof stored === 'object'
      ? { ...(stored as Record<string, unknown>) }
      : {};
  const next: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (key === 'codFor' && value && typeof value === 'object') {
      next.codFor = {
        ...((base.codFor as Record<string, unknown>) ?? {}),
        ...Object.fromEntries(
          Object.entries(value).filter(([, v]) => v !== undefined),
        ),
      };
    } else if (key === 'windows') {
      if (value === null) {
        next.windows = null;
      } else {
        const checked = normaliseBusinessHoursInput(value);
        if (checked.ok === false) {
          const bad = checked as { day: string | null; reason: string };
          throw new BadRequestException({
            code: 'ONLINE_ORDERING_INVALID',
            message:
              'Check the delivery hours: each day needs an opening and a closing time.',
            details: {
              reason: 'delivery_hours',
              day: bad.day,
              problem: bad.reason,
            },
          });
        }
        next.windows = (checked as { hours: Record<string, unknown> }).hours;
      }
    } else {
      next[key] = value;
    }
  }
  return next as Partial<DeliverySettings>;
}

@Injectable()
export class OnlineOrderService {
  private readonly logger = new Logger(OnlineOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderGateway: OrderGateway,
    private readonly usageTrackingService: UsageTrackingService,
    private readonly dodoService: DodoService,
    private readonly taxService: TaxService,
    private readonly deliveryZoneService: DeliveryZoneService,
    private readonly paymentCredentialsService: PaymentCredentialsService,
    private readonly stripeGateway: StripeGateway,
    private readonly razorpayService: RazorpayService,
    private readonly customerLinker: CustomerLinkerService,
    private readonly couponService: CouponService,
    private readonly razorpaySettlement: RazorpaySettlementService,
    @Optional() private readonly stockGate?: StockAvailabilityService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  // ==================== Helpers ====================

  /**
   * The business's cached access state (tier, grants, toggles, grace) for
   * the guest plan gates (pricing v3 §3.1–3.2). The same `biz-features`
   * entry the staff guard reads, so a downgrade reaches both at once.
   */
  protected featureAccess(businessId: string): Promise<GuestFeatureState> {
    return loadGuestFeatureState(this.cache, this.prisma, businessId);
  }

  /** Open / closed / opens-at, from the outlet's hours in its own zone. */
  private storeState(restaurant: {
    settings: unknown;
    timezone?: string | null;
  }): StoreOpenState {
    const settings = (restaurant.settings ?? {}) as Record<string, unknown>;
    return storeOpenState(
      (settings.businessHours as BusinessHours | undefined) ?? null,
      restaurant.timezone,
    );
  }

  /**
   * Tax and one pricing pass over resolved lines: discount, then tax on the
   * discounted value, then the delivery fee (shared with POS,
   * tax/utils/order-pricing.ts). The quote and the checkout both price here,
   * so what the customer is shown is what they are charged (BE-02, G2).
   */
  private async priceOnlineCart(
    restaurant: { id: string; settings: unknown },
    orderItems: OrderItem[],
    menuItemMap: Map<string, any>,
    delivery: DeliveryCharge | null,
    couponResult: CouponResult | null,
    freeAbove: number | null = null,
  ): Promise<{
    pricing: OrderPricing;
    deliveryFeeWaived: boolean;
    freeDeliveryApplied: boolean;
  }> {
    const taxContext = await applyCartTax(
      { taxService: this.taxService, logger: this.logger },
      restaurant,
      orderItems,
      menuItemMap,
    );
    // A free-delivery coupon waives the zone fee; the fee is a pricing line
    // computed here, never settled out of band (BE-24).
    const deliveryFeeWaived = couponResult?.freeDelivery === true;
    // CX5: "free delivery above ₹X", on the items after the coupon.
    const itemsAfterCoupon =
      orderItems.reduce((sum, item) => sum + item.totalPrice, 0) -
      (couponResult?.discountAmount ?? 0);
    const freeDeliveryApplied =
      !!delivery &&
      delivery.fee > 0 &&
      !deliveryFeeWaived &&
      freeDeliveryApplies(freeAbove, Math.round(itemsAfterCoupon * 100) / 100);
    const deliveryFee =
      delivery && !deliveryFeeWaived && !freeDeliveryApplied ? delivery.fee : 0;
    const pricing: OrderPricing = priceOrder({
      lines: toPricingLines(orderItems),
      ...(couponResult?.discountAmount
        ? {
            discount: {
              type: 'fixed' as const,
              value: couponResult.discountAmount,
            },
          }
        : {}),
      ...(deliveryFee > 0 && { deliveryFee }),
      // CX5 (plan §4.13): the business's own delivery is part of a composite
      // supply; its fee is taxed at the principal (restaurant) rate.
      ...(delivery && { deliveryFeeTaxed: true }),
      // QA P0-4: online takeaway / delivery never carries the service
      // charge; the rule lives in `priceOrder` (dine-in only).
      ...cartServiceCharge(restaurant.settings, 'online'),
      tax: taxContext,
    });
    // The coupon's terms ride on the order, so a staff edit re-prices the
    // coupon instead of keeping a stale amount (BE-CUS-28).
    if (couponResult) pricing.coupon = couponResult.terms;
    return { pricing, deliveryFeeWaived, freeDeliveryApplied };
  }

  private getOnlineOrderingConfig(
    settings: Record<string, unknown>,
  ): OnlineOrderingConfig {
    return onlineOrderingConfigOf(settings);
  }

  /**
   * The online config as guests get it: delivery rides the `delivery`
   * business feature (plan §4.21), like the trackers and the board, so a
   * business without it takes no delivery orders whatever its
   * `acceptsDelivery` says (config, delivery check, quote and checkout).
   * Pricing v3 §3.2: "has it" is the plan check too (`featureGranted` with
   * the grants), so a downgrade takes effect without waiting for the trim.
   */
  private publicOnlineConfig(
    restaurant: { settings: unknown },
    access: GuestFeatureState,
  ): OnlineOrderingConfig {
    const config = this.getOnlineOrderingConfig(
      (restaurant.settings ?? {}) as Record<string, unknown>,
    );
    if (!businessFeatureGranted(access, 'delivery')) {
      config.acceptsDelivery = false;
    }
    return config;
  }

  // ==================== Public Endpoints ====================

  async getOnlineMenu(slug: string) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true, enabledFeatures: true },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const onlineConfig = this.getOnlineOrderingConfig(settings);

    if (!onlineConfig.enabled) throw onlineOrderingDisabled();

    // The same projection the browse menu and the dish page use (CX1).
    return projectPublicMenu(
      { prisma: this.prisma, stockGate: this.stockGate },
      restaurant,
    );
  }

  async getOnlineConfig(slug: string, now: Date = new Date()) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        name: true,
        slug: true,
        type: true,
        logo: true,
        description: true,
        settings: true,
        currency: true,
        timezone: true,
        // The guest page info block (GC1): the business's own address and
        // contact, shown only where the owner switched them on.
        address: true,
        contact: true,
        enabledFeatures: true,
      },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const access = await this.featureAccess(restaurant.id);
    const onlineConfig = this.publicOnlineConfig(restaurant, access);

    if (!onlineConfig.enabled) throw onlineOrderingDisabled();
    // Pricing v3 §3.1: without `online-ordering` the page renders the menu
    // view-only (Free) instead of failing; quote and checkout refuse.
    const acceptsOrders = businessFeatureGranted(access, 'online-ordering');
    if (!acceptsOrders) onlineConfig.acceptsDelivery = false;

    // Server-computed open / closed / opens-at (BE-24, Q2): the storefront
    // shows this and never evaluates `businessHours` itself.
    const store = this.storeState(restaurant);

    // Get delivery zones if delivery is accepted
    let deliveryZones: any[] = [];
    if (onlineConfig.acceptsDelivery) {
      try {
        const zones = await this.deliveryZoneService.getZones(restaurant.id);
        deliveryZones = zones.map((z) => ({
          id: z.id,
          name: z.name,
          deliveryFee: z.deliveryFee,
          minOrderAmount: z.minOrderAmount,
          estimatedMinutes: z.estimatedMinutes,
        }));
      } catch {
        // delivery zones not configured - that's OK
      }
    }
    // CX5: distance bands (maxKm from the outlet's pin) and the owner's
    // public delivery rules; the fee itself always comes from the quote.
    const deliveryRules = deliverySettingsFrom(onlineConfig);
    const deliveryBands = onlineConfig.acceptsDelivery
      ? (
          await this.prisma.deliveryBand.findMany({
            where: { businessId: restaurant.id, isActive: true },
            orderBy: { maxKm: 'asc' },
            select: {
              id: true,
              maxKm: true,
              fee: true,
              minOrder: true,
              extraMinutes: true,
            },
          })
        ).map((b) => ({
          id: b.id,
          maxKm: Number(b.maxKm),
          fee: Number(b.fee),
          minOrder: Number(b.minOrder),
          extraMinutes: b.extraMinutes,
        }))
      : [];

    // The column is the source of truth (checkout charges in it).
    const currency =
      restaurant.currency || (settings?.currency as string) || 'INR';

    // Look up per-business payment gateway credentials. We only expose public
    // (publishable) fields to the online ordering client — never secrets.
    const [stripeCred, razorpayCred] = await Promise.all([
      this.paymentCredentialsService
        .getCredential(restaurant.id, 'stripe')
        .catch(() => null),
      this.paymentCredentialsService
        .getCredential(restaurant.id, 'razorpay')
        .catch(() => null),
    ]);

    const stripeGateway = stripeCred
      ? {
          enabled: stripeCred.enabled,
          publishableKey: stripeCred.publishableKey ?? null,
          mode: stripeCred.mode,
        }
      : { enabled: false, publishableKey: null, mode: 'test' as const };

    const razorpayGateway = razorpayCred
      ? {
          enabled: razorpayCred.enabled,
          keyId: razorpayCred.keyId ?? null,
          mode: razorpayCred.mode,
        }
      : { enabled: false, keyId: null, mode: 'test' as const };

    // Guest page look and links (GC1), from the row above: no extra query.
    const storefront = publicStorefront(
      restaurant,
      'online',
      storefrontPlanOf(access),
      now,
    );
    // The weekly hours only feed the About sheet: open/closed and "opens at"
    // come from `store` above, computed here. So "Hide hours" (GC4) leaves
    // them out of the payload too. A business that never set Guest pages up
    // keeps the old payload byte for byte.
    const businessHours =
      storefront.configured && !storefront.showHours
        ? null
        : (settings?.businessHours as Record<string, unknown> | undefined) ||
          null;

    return {
      business: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
        type: restaurant.type,
        logo: restaurant.logo,
        description: restaurant.description,
        currency,
        timezone: store.timezone,
        // The restaurant's accent on its own storefront (BE-OO-16).
        palette: resolveBusinessPalette(settings?.palette),
      },
      store: {
        isOpen: store.isOpen,
        nextOpenAt: store.nextOpenAt,
        closesAt: store.closesAt,
        hoursConfigured: store.hoursConfigured,
      },
      onlineOrdering: {
        enabled: onlineConfig.enabled,
        // Pricing v3 §3.1: false = browse only (no cart, quote or checkout).
        acceptsOrders,
        acceptsDelivery: onlineConfig.acceptsDelivery,
        acceptsTakeaway: acceptsOrders && onlineConfig.acceptsTakeaway,
        minOrderAmount: onlineConfig.minOrderAmount,
        acceptedPaymentMethods: onlineConfig.acceptedPaymentMethods,
        estimatedPrepTime: onlineConfig.estimatedPrepTime,
        authEnabled: onlineConfig.authEnabled === true,
        requirePhoneVerification:
          onlineConfig.requirePhoneVerification === true,
        // CX7: guests can verify a phone here (SMS configured), so "pay on
        // delivery needs a verified phone" can offer it in place.
        phoneSignIn: isCustomerPhoneOtpEnabled(),
      },
      deliveryZones,
      // CX5: distance bands and what the storefront explains (free-above
      // hint, COD messages); only when delivery is on, so a pickup-only
      // store's payload stays as it was.
      ...(onlineConfig.acceptsDelivery && {
        deliveryBands,
        delivery: {
          freeAbove: deliveryRules.freeAbove,
          codCap: deliveryRules.codCap,
          codNeedsVerifiedPhone: deliveryRules.codNeedsVerifiedPhone,
          firstOrderPrepaid: deliveryRules.firstOrderPrepaid,
          codFor: deliveryRules.codFor,
          liveLocation: deliveryRules.liveLocation,
          hoursConfigured: deliveryRules.windows !== null,
        },
      }),
      businessHours,
      paymentMethods: {
        dodo: this.dodoService.isOrderPaymentConfigured(),
      },
      paymentGateways: {
        stripe: stripeGateway,
        razorpay: razorpayGateway,
        dodo: { enabled: this.dodoService.isOrderPaymentConfigured() },
      },
      storefront,
    };
  }

  /**
   * "Has this customer ordered before?" for firstOrderOnly coupons. Must match
   * CouponService.recordRedemption, which counts non-cancelled, non-deleted
   * orders — otherwise a preview could accept what checkout then refuses.
   */
  static priorOrdersWhere(
    businessId: string,
    customerId: string,
  ): Prisma.OrderWhereInput {
    return {
      businessId,
      customerId,
      deletedAt: null,
      status: { notIn: ['cancelled'] },
    };
  }

  // ==================== Online Payment Intent ====================

  /**
   * The business must have its own keys for the gateway (no platform
   * fallback, ORD-15). Removed mid-checkout → a clear code the checkout turns
   * into "contact the restaurant" instead of a Pay button.
   */
  private async assertGatewayAvailable(
    businessId: string,
    provider: 'stripe' | 'razorpay',
  ): Promise<void> {
    const cred = await this.paymentCredentialsService
      .getCredential(businessId, provider)
      .catch(() => null);
    if (!cred?.enabled || !cred.secretKey) {
      throw new ServiceUnavailableException({
        code: 'PAYMENTS_UNAVAILABLE',
        message:
          "Online payment isn't available for this restaurant right now. Please contact the restaurant.",
      });
    }
  }

  /**
   * Create a Stripe PaymentIntent for an online order on the business's own
   * Stripe account. The amount and currency are the SERVER's — the order's
   * balance due and currency — never the client's (CUS-04). The intent's
   * metadata (orderId, businessId, source) is what the Stripe webhook binds
   * the payment back to (CUS-05).
   */
  async createOnlineStripeIntent(
    slug: string,
    dto: {
      orderId: string;
      amount?: number;
      currency?: string;
      customerEmail?: string;
    },
  ) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true },
    });
    assertBusinessPubliclyUsable(restaurant?.status);
    // Pricing v3 §3.1: not plan-gated on purpose. The order exists (placed
    // while the plan allowed it); refusing its payment would only strand a
    // guest's order. New orders are gated at quote and checkout.

    // Verify the order belongs to this business and still has money due
    const order = await this.prisma.order.findFirst({
      where: {
        id: dto.orderId,
        businessId: restaurant.id,
        deletedAt: null,
        paymentStatus: { in: ['pending', 'partial'] },
      },
    });
    if (!order) throw new NotFoundException('Order not found or already paid');

    if (order.status === 'cancelled') {
      throw new BadRequestException('This order was cancelled');
    }
    assertQrOrderPayable(order);
    const amount = Math.round(Number(order.balanceDue) * 100) / 100;
    if (!(amount > 0)) {
      throw new BadRequestException('Order has no payable amount');
    }
    const currency = order.currency || 'INR';
    await this.assertGatewayAvailable(restaurant.id, 'stripe');
    // A payment is starting: recorded under the order lock so neither a
    // customer cancel nor the unpaid-order sweep can cancel under it.
    await markPaymentStarted(this.prisma, restaurant.id, order.id, 'stripe');

    // Create payment intent via per-business Stripe credentials
    const result = await this.stripeGateway.createPaymentIntentForBusiness(
      restaurant.id,
      {
        amount: Math.round(amount * 100), // minor units
        currency,
        orderId: order.id,
        customerEmail: dto.customerEmail,
        metadata: { source: 'online_order', slug },
      },
    );

    return {
      clientSecret: result.clientSecret,
      intentId: result.intentId,
      amount,
      currency,
    };
  }

  async createOnlineRazorpayOrder(
    slug: string,
    dto: { orderId: string; amount: number; currency: string },
  ) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true },
    });
    assertBusinessPubliclyUsable(restaurant?.status);
    // Pricing v3 §3.1: not plan-gated, like the Stripe intent (an existing
    // order is always payable).

    // Verify the order belongs to this business and is still pending
    const order = await this.prisma.order.findFirst({
      where: {
        id: dto.orderId,
        businessId: restaurant.id,
        paymentStatus: 'pending',
      },
    });
    if (!order) throw new NotFoundException('Order not found or already paid');
    if (order.status === 'cancelled') {
      throw new BadRequestException('This order was cancelled');
    }
    assertQrOrderPayable(order);

    // The server total is what gets charged. dto.amount is only checked so a
    // client showing a stale price gets an error instead of a surprise.
    const pricing = order.pricing as { total?: number } | null;
    const serverTotal = Number(pricing?.total || 0);
    if (!(serverTotal > 0)) {
      throw new BadRequestException('Order has no payable amount');
    }
    if (Math.abs(serverTotal - dto.amount) > 0.01) {
      throw new BadRequestException('Amount mismatch');
    }

    await this.assertGatewayAvailable(restaurant.id, 'razorpay');
    // A payment is starting (see markPaymentStarted).
    await markPaymentStarted(this.prisma, restaurant.id, order.id, 'razorpay');

    // Create Razorpay order via per-business credentials.
    // RazorpayService.createOrderForBusiness converts to paise internally
    // (amount * 100), so pass the raw currency-unit amount here.
    const rzpOrder = await this.razorpayService.createOrderForBusiness(
      restaurant.id,
      {
        amount: serverTotal,
        // Server-side currency: verify compares against order.currency.
        currency: order.currency || dto.currency,
        receipt: order.orderNumber,
        notes: { source: 'online_order', slug, orderId: dto.orderId },
      },
    );

    return {
      orderId: rzpOrder.id,
      amount: rzpOrder.amount,
      currency: rzpOrder.currency,
    };
  }

  /**
   * Verify a Razorpay checkout and settle the order.
   *
   * The checkout signature proves (razorpay_order_id, razorpay_payment_id)
   * came from this business's Razorpay account. Everything after that —
   * binding the payment to dto.orderId via the Razorpay order's notes,
   * capture, idempotency on razorpay_payment_id, recording captured money
   * under the order lock and flagging any excess for refund — is the shared
   * RazorpaySettlementService, which the Razorpay webhook also uses so a
   * charged customer is settled even if this call never lands.
   */
  async verifyOnlineRazorpayPayment(
    slug: string,
    dto: {
      orderId: string;
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    },
  ) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true },
    });
    assertBusinessPubliclyUsable(restaurant?.status);

    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, businessId: restaurant.id, deletedAt: null },
      select: { id: true },
    });
    if (!order) throw new NotFoundException('Order not found');

    // Verify signature with per-business credentials
    const verified =
      await this.razorpayService.verifyPaymentSignatureForBusiness(
        restaurant.id,
        {
          razorpay_order_id: dto.razorpay_order_id,
          razorpay_payment_id: dto.razorpay_payment_id,
          razorpay_signature: dto.razorpay_signature,
        },
      );

    if (!verified) {
      // A failed check because the business's Razorpay keys were removed
      // mid-checkout is not a bad signature: the customer may have been
      // charged on an account we can no longer read. Say so and raise it.
      const cred = await this.paymentCredentialsService
        .getCredential(restaurant.id, 'razorpay')
        .catch(() => null);
      if (!cred?.secretKey) {
        this.logger.error(
          `UNAPPLIED CAPTURE?: Razorpay payment ${dto.razorpay_payment_id} for order ${order.id} could not be verified because the business has no Razorpay credentials any more.`,
        );
        await recordUnappliedCaptureAlert(this.prisma, {
          businessId: restaurant.id,
          gateway: 'razorpay',
          gatewayPaymentId: dto.razorpay_payment_id,
          orderId: order.id,
          reason: 'credentials_missing',
        });
        throw new ConflictException({
          code: 'PAYMENT_NOT_APPLIED',
          message: CONTACT_RESTAURANT_MESSAGE,
        });
      }
      throw new BadRequestException('Invalid payment signature');
    }

    return this.razorpaySettlement.settle(restaurant.id, {
      razorpayOrderId: dto.razorpay_order_id,
      razorpayPaymentId: dto.razorpay_payment_id,
      expectedOrderId: order.id,
      source: 'verify',
    });
  }

  // ==================== Checkout ====================

  /**
   * Per-phone burst cap: 3 orders per phone per 10 minutes at this business,
   * on the canonical number; only placed orders count. A refusal is 429
   * `ORDER_PHONE_LIMIT` (QA P2-11), never a bare 400.
   */
  private readonly phoneBurst = new PhoneBurstLimiter('online');

  async checkout(
    slug: string,
    dto: OnlineOrderCheckoutDto,
    endCustomer?: Record<string, unknown>,
    opts: {
      /**
       * CX4: the session came along with sign-in at checkout off. The order
       * joins the account when it can; when the account can't be linked to
       * this business's guest record (the typed phone belongs to another
       * account), it is placed as a guest order instead of refused.
       */
      optionalSession?: boolean;
      /**
       * CX4: the business has sign-in at checkout off. The idempotency
       * fingerprint then leaves the account out, so a retry whose session
       * changed in between replays the order its key made.
       */
      signInOptional?: boolean;
    } = {},
  ) {
    // The phone's burst slot is held from the check; a place that fails gives
    // it back (QA P2-11).
    const phoneHold: { release?: () => void } = {};
    try {
      return await this.doCheckout(slug, dto, endCustomer, phoneHold, opts);
    } catch (err) {
      phoneHold.release?.();
      throw err;
    }
  }

  private async doCheckout(
    slug: string,
    dto: OnlineOrderCheckoutDto,
    endCustomer: Record<string, unknown> | undefined,
    phoneHold: { release?: () => void },
    opts: { optionalSession?: boolean; signInOptional?: boolean } = {},
  ) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        name: true,
        settings: true,
        currency: true,
        timezone: true,
        // CX5: the outlet pin distance bands are measured from.
        address: true,
        enabledFeatures: true,
      },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const access = await this.featureAccess(restaurant.id);
    const onlineConfig = this.publicOnlineConfig(restaurant, access);

    if (!onlineConfig.enabled) throw onlineOrderingDisabled();

    // Idempotent retry (BE-01), before the per-phone cooldown and the order
    // limit: a retry of a checkout that went through must return that order,
    // not trip the spam guard the first attempt armed.
    const idempotencyKey = dto.idempotencyKey;
    const fingerprint = idempotencyKey
      ? requestFingerprint({
          // The UI language isn't the order: a retry after a switch replays.
          ...withoutLocale(dto),
          // With sign-in at checkout off the account is a bonus, not part of
          // the request (CX4): a session that expired or appeared between
          // attempts must not turn a retry into a second order.
          endCustomerId:
            opts.signInOptional || opts.optionalSession
              ? null
              : (endCustomer?.id ?? null),
        })
      : null;
    if (idempotencyKey) {
      const replay = await this.findCheckoutReplay(
        restaurant.id,
        idempotencyKey,
        fingerprint!,
        onlineConfig.estimatedPrepTime,
      );
      if (replay) return replay;
    }

    // Pricing v3 §3.1: no new online order without `online-ordering` (plan
    // or grant, toggle on), grace included: a new order is a write. After
    // the replay, so a retry of an order already placed still returns it;
    // before any pricing, stock or customer work.
    assertBusinessFeatureGranted(access, 'online-ordering');

    // Closed stores take no orders (BE-24, ONL-FR-09). Checked after the
    // replay: a retry of an order placed just before closing returns it.
    const store = this.storeState(restaurant);
    if (!store.isOpen) throw storeClosed(store);

    // Validate order type
    const typeBlock = orderTypeBlocker(onlineConfig, dto.orderType);
    if (typeBlock) throw new BadRequestException(typeBlock);
    // CX5: the owner's delivery hours, when set (pickup may still be open).
    const deliveryRules = deliverySettingsFrom(onlineConfig);
    if (dto.orderType === 'delivery') {
      const closed = deliveryClosedBlocker(deliveryRules, restaurant.timezone);
      if (closed) throw new BadRequestException(closed);
    }

    // Delivery requires an address
    if (dto.orderType === 'delivery' && !dto.deliveryAddress) {
      throw new BadRequestException(
        'Delivery address is required for delivery orders',
      );
    }

    // Validate payment method. The owner's `online` covers the business's
    // own gateway the storefront pays through (`razorpay`).
    if (
      !isCheckoutMethodAccepted(
        onlineConfig.acceptedPaymentMethods,
        dto.paymentMethod,
      )
    ) {
      throw new BadRequestException({
        code: 'PAYMENT_METHOD_NOT_ACCEPTED',
        message: `Payment method "${dto.paymentMethod}" is not accepted. Accepted: ${onlineConfig.acceptedPaymentMethods.join(', ')}`,
        details: { accepted: onlineConfig.acceptedPaymentMethods },
      });
    }
    // Only the business's own connected gateway takes online payment (no
    // platform fallback, BE-RZP-20): refuse before an unpayable order exists.
    if ((BUSINESS_GATEWAYS as readonly string[]).includes(dto.paymentMethod)) {
      await this.assertGatewayAvailable(
        restaurant.id,
        dto.paymentMethod as BusinessGateway,
      );
    }

    // Per-phone spam protection
    phoneHold.release = this.phoneBurst.reserve(
      restaurant.id,
      dto.customerPhone,
    );

    // Server-side price validation: the same resolution the quote runs.
    const menuJson = await loadCustomerMenu(
      this.prisma,
      restaurant.id,
      cartItemIds(dto.items),
    );
    const { orderItems, menuItemMap } = resolveCartItems(
      menuJson,
      dto.items,
      this.logger,
    );
    // Out by stock: the storefront blocks it (409 ITEM_OUT_OF_STOCK, D5).
    await assertCartStock(
      this.stockGate,
      restaurant.id,
      'online',
      orderItems,
      menuItemMap,
    );

    const orderNumber = generateOrderNumber();
    const now = new Date().toISOString();
    const trackingToken = uuidv4();

    // Validate minimum order amount
    const subtotal = orderItems.reduce((sum, item) => sum + item.totalPrice, 0);

    // Delivery: the zone fee for the pin, server-side (BE-24). Checked before
    // the customer record is touched, so an out-of-zone order writes nothing.
    const delivery =
      dto.orderType === 'delivery'
        ? await resolveDeliveryCharge(
            this.prisma,
            restaurant.id,
            dto.deliveryLocation,
            Math.round(subtotal * 100) / 100,
            restaurant.address,
          )
        : null;
    const minBlock = belowMinimumBlocker(onlineConfig.minOrderAmount, subtotal);
    if (minBlock) throw new BadRequestException(minBlock);
    // CX5: COD switched off or needing a verified phone is known before the
    // total, so it refuses before the customer record is touched.
    const codEarly = codRefusalError(deliveryRules, dto.paymentMethod, {
      orderType: dto.orderType,
      total: 0,
      verifiedPhone: hasVerifiedPhone(endCustomer, dto.customerPhone),
      isFirstOrder: undefined,
    });
    if (codEarly) throw codEarly;

    // QA-6 P1-3: the account that placed it, whenever a valid session came
    // along (sign-in at checkout on or off, verified phone or not): the order
    // shows in that account's orders, hub, reviews and reorder.
    const placedById =
      typeof endCustomer?.id === 'string' ? endCustomer.id : undefined;
    // With sign-in off only a verified-phone account links the guest record
    // and counts for coupons (checkoutIdentity); an unverified one orders as
    // a guest for those, exactly as signed out.
    const signedInUnverified =
      !!placedById &&
      !!opts.signInOptional &&
      !checkoutIdentity(endCustomer, false);
    endCustomer = checkoutIdentity(endCustomer, !opts.signInOptional);

    // Find or create customer by phone; if a verified end-customer session is
    // present, use the linker so loyalty/order history stitches together.
    // Resolved before pricing so coupon eligibility (first-order, per-customer
    // limit) can be evaluated against the persisted customer identity.
    let linked: { id: string } | null = null;
    if (endCustomer) {
      try {
        linked = await this.customerLinker.findOrLinkCustomer({
          businessId: restaurant.id,
          endCustomer: endCustomer as unknown as EndCustomerSummary,
          // Google sign-in carries no phone number, so the one typed at checkout
          // is the only identifier available unless OTP verification is on.
          contactPhone: dto.customerPhone,
        });
      } catch (err) {
        // Sign-in at checkout is off (CX4): the session was a bonus, never a
        // requirement, so an account that can't be linked here orders as a
        // guest, exactly as it would have signed out.
        if (!(opts.optionalSession && err instanceof ConflictException)) {
          throw err;
        }
        this.logger.log(
          {
            event: 'checkout.optional_session_unlinked',
            businessId: restaurant.id,
            endCustomerId: endCustomer.id,
          },
          'Signed-in checkout placed as a guest order: account not linkable',
        );
        endCustomer = undefined;
      }
    }
    // Match the encrypted-PII lookup/write contract used everywhere else, so
    // anonymous online orders don't create plaintext, unindexed duplicates.
    // Both branches key off the canonical form, which is what gets written.
    const customer: { id: string } =
      linked ??
      (await findOrCreateCustomerByPhone(this.prisma, {
        businessId: restaurant.id,
        phone: dto.customerPhone,
        name: dto.customerName,
        createdBy: 'online_order',
        email: dto.customerEmail || null,
      }));

    // Validate + apply a coupon (server-authoritative). Discount is computed
    // from the server-side subtotal — never a client-supplied amount — so it
    // survives the anti-tamper check against the payment amount.
    let couponResult: CouponResult | null = null;
    if (dto.couponCode?.trim()) {
      // Same rule as CouponService.recordRedemption (under its lock): only the
      // customer's other live orders count — cancelled or deleted ones don't.
      const priorOrders = await this.prisma.order.count({
        where: OnlineOrderService.priorOrdersWhere(restaurant.id, customer.id),
      });
      couponResult = await this.couponService.validateAndCompute(
        restaurant.id,
        dto.couponCode,
        {
          subtotal,
          orderType: dto.orderType,
          endCustomerId: endCustomer?.id as string | undefined,
          isFirstOrder: priorOrders === 0,
          accountUnverified: signedInUnverified,
        },
      );
    }

    // Per-line tax rate, then one pricing pass shared with the quote and POS.
    const { pricing, deliveryFeeWaived, freeDeliveryApplied } =
      await this.priceOnlineCart(
        restaurant,
        orderItems,
        menuItemMap,
        delivery,
        couponResult,
        deliveryRules.freeAbove,
      );

    // CX5: cash on delivery / pickup rules (plan §4.12), on the server's
    // total. The first-order count runs only when that rule can refuse.
    const firstOrderMatters =
      PAY_AT_DOOR_METHODS.includes(dto.paymentMethod) &&
      dto.orderType === 'delivery' &&
      deliveryRules.firstOrderPrepaid;
    const codError = codRefusalError(deliveryRules, dto.paymentMethod, {
      orderType: dto.orderType,
      total: pricing.total,
      verifiedPhone: hasVerifiedPhone(endCustomer, dto.customerPhone),
      isFirstOrder: firstOrderMatters
        ? (await this.prisma.order.count({
            where: OnlineOrderService.settledOrdersWhere(
              restaurant.id,
              customer.id,
            ),
          })) === 0
        : undefined,
    });
    if (codError) throw codError;

    const discountsApplied = couponResult
      ? [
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
        ]
      : [];

    const timestamps: OrderTimestamps = { placedAt: now };
    const auditTrail: OrderAuditEntry[] = [
      {
        action: 'order.create',
        performedBy: 'customer',
        performedAt: now,
        details: {
          orderType: dto.orderType,
          orderSource: 'online',
          orderChannel: 'online',
          itemCount: orderItems.length,
          // No guest name or address in the trail (compliance PR-1): the
          // order's customer and delivery address hold them.
          paymentMethod: dto.paymentMethod,
          ...(dto.deliveryAddress && { hasDeliveryAddress: true }),
          ...(couponResult && {
            couponCode: couponResult.coupon.code,
            discountAmount: couponResult.discountAmount,
            deliveryFeeWaived,
          }),
          ...(freeDeliveryApplied && { freeDeliveryAbove: true }),
        },
      },
    ];

    let order: Prisma.OrderGetPayload<object>;
    try {
      order = await this.prisma.$transaction(async (tx) => {
        const daily = await assignDailyNumber(tx, restaurant.id);
        const created = await tx.order.create({
          data: {
            orderNumber,
            dailyNumber: daily.dailyNumber,
            businessDay: daily.businessDay,
            businessId: restaurant.id,
            currency: restaurant.currency,
            idempotencyKey: idempotencyKey ?? null,
            idempotencyHash: fingerprint,
            customerId: customer.id,
            // QA-6 P1-3: the placing account, never used to link `customer`.
            endCustomerId: placedById ?? null,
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
            // The indexed column the track routes look up; the JSON copy
            // stays for older readers.
            trackingToken,
            // Phone and email sealed at rest (compliance PR-2); the
            // JSON-path keys (trackingToken, paymentMethod) stay readable.
            customerInfo: sealContact(
              {
                name: dto.customerName,
                phone: dto.customerPhone,
                email: dto.customerEmail || null,
                trackingToken,
                paymentMethod: dto.paymentMethod,
                // The account that placed it: only that account sees the
                // tracking token in its history (the per-restaurant Customer
                // may be shared through an unverified phone).
                endCustomerId: placedById ?? null,
                // i18n PR 4: the checkout language (not PII).
                ...(dto.locale && { locale: dto.locale }),
              },
              { untrusted: true },
            ) as object,
            items: orderItems as unknown as object[],
            pricing: pricing as unknown as object,
            discountsApplied,
            paymentStatus: 'pending',
            balanceDue: pricing.total,
            status: 'pending_approval',
            priority: 'normal',
            timestamps: timestamps as unknown as object,
            auditTrail: auditTrail as unknown as object[],
          },
        });

        // The order's one delivery row, pending, in this transaction
        // (BE-DLV-01, BE-14), with the customer and the fee charged (CUS-16).
        if (dto.orderType === 'delivery') {
          await createPendingDelivery(tx, {
            businessId: restaurant.id,
            orderId: created.id,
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
            prepMinutes: onlineConfig.estimatedPrepTime,
          });
        }

        // Record the redemption inside the same transaction so the usage counter
        // and the order commit atomically (money-path invariant).
        if (couponResult) {
          await this.couponService.recordRedemption(tx, {
            couponId: couponResult.coupon.id,
            businessId: restaurant.id,
            customerId: customer.id,
            channel: 'online',
            endCustomerId: (endCustomer?.id as string | undefined) ?? null,
            orderId: created.id,
            discountAmount: couponResult.discountAmount,
          });
        }

        await tx.auditLog.create({
          data: {
            businessId: restaurant.id,
            userId: null,
            action: 'order.create',
            resource: 'order',
            resourceId: created.id,
            details: {
              orderNumber,
              orderSource: 'online',
              orderChannel: 'online',
              orderType: dto.orderType,
              // An id, never the guest's name (compliance PR-1).
              customerId: customer.id,
              total: pricing.total,
            } as object,
          },
        });

        // Count it against the plan, last in the transaction (BE-PA-08/20): the
        // limit is checked and the usage row incremented atomically, and a
        // rolled-back order un-counts itself.
        await consumeOrderQuota(tx, restaurant.id, { channel: 'online' });

        return created;
      });
    } catch (error) {
      // A concurrent send of the same key won: everything above (coupon
      // redemption included) rolled back; return the winner's order.
      if (idempotencyKey && isUniqueViolation(error)) {
        const replay = await this.findCheckoutReplay(
          restaurant.id,
          idempotencyKey,
          fingerprint!,
          onlineConfig.estimatedPrepTime,
        );
        if (replay) {
          // The winner holds this phone's slot; this request's goes back.
          phoneHold.release?.();
          phoneHold.release = undefined;
          return replay;
        }
      }
      throw error;
    }

    // The order is written: its burst slot stays counted whatever follows.
    phoneHold.release = undefined;
    // Emit WebSocket event so POS sees the order immediately
    this.orderGateway.emitOrderCreated(restaurant.id, order);
    // BE-DLV-02: the delivery board hears its new pending ticket.
    if (dto.orderType === 'delivery') {
      emitDeliveryUpdated(this.events, restaurant.id, {
        deliveryId: null,
        orderId: order.id,
        status: 'pending',
        reason: 'created',
      });
    }
    // Push E2 (an online order needs a manager); after commit, never throws.
    if (order.status === 'pending_approval') {
      emitOrderAwaitingApproval(this.events, restaurant.id, order.id);
    }
    // CX10: the guest's "order sent" email with the receipt link (after
    // commit, never throws; the listener queues it, the worker checks the
    // guest's switches and verified email).
    emitGuestOrderPlaced(this.events, restaurant.id, order.id);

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
      estimatedPrepTime: onlineConfig.estimatedPrepTime,
      ...(couponResult && {
        coupon: {
          code: couponResult.coupon.code,
          discountAmount: couponResult.discountAmount,
          freeDelivery: couponResult.freeDelivery,
        },
      }),
    };
  }

  /**
   * The checkout response for an order an earlier request placed with this
   * idempotency key, rebuilt from the stored order, or null. A key reused
   * with a different body is a 409 (`IDEMPOTENCY_KEY_REUSED`).
   */
  private async findCheckoutReplay(
    businessId: string,
    idempotencyKey: string,
    fingerprint: string,
    estimatedPrepTime: number,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { businessId_idempotencyKey: { businessId, idempotencyKey } },
    });
    if (!order || order.orderSource !== 'online') {
      // A key from another channel never replays here; with no order it is
      // simply unused.
      if (order) throw idempotencyKeyReused();
      return null;
    }
    assertSameRequest(order.idempotencyHash, fingerprint);

    const info = (order.customerInfo ?? {}) as { trackingToken?: string };
    const coupon = (
      (order.discountsApplied ?? []) as unknown as Array<{
        code?: string;
        couponId?: string;
        amount?: number;
        freeDelivery?: boolean;
      }>
    ).find((d) => d.couponId);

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
      // The column the track routes resolve; the JSON copy only for an order
      // placed before the column existed and not yet backfilled.
      trackingToken: (order.trackingToken ?? info.trackingToken) as string,
      estimatedPrepTime,
      ...(coupon && {
        coupon: {
          code: coupon.code as string,
          discountAmount: Number(coupon.amount ?? 0),
          freeDelivery: coupon.freeDelivery === true,
        },
      }),
      idempotentReplay: true as const,
    };
  }

  // ==================== Delivery check (CX5) ====================

  /**
   * `POST public/business/:slug/delivery/check` (plan §12.2, §6.1): can this
   * pin get a delivery, for how much, when, and how far is pickup. One
   * answer for the address sheet's live check (debounced by the page); the
   * quote stays the price of record (it adds GST on the fee and coupons).
   * Never echoes the pin. `serviceable: false` carries the blocker code
   * (`DELIVERY_OUT_OF_ZONE`, `DELIVERY_LOCATION_REQUIRED`, `DELIVERY_CLOSED`,
   * `ORDER_TYPE_NOT_ACCEPTED`); below the minimum is still serviceable,
   * with `shortBy`.
   */
  async checkDelivery(
    slug: string,
    dto: { lat: number; lng: number; subtotal?: number },
    now: Date = new Date(),
  ) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        settings: true,
        timezone: true,
        address: true,
        currency: true,
        enabledFeatures: true,
      },
    });
    assertBusinessPubliclyUsable(restaurant?.status);
    const access = await this.featureAccess(restaurant.id);
    const onlineConfig = this.publicOnlineConfig(restaurant, access);
    if (!onlineConfig.enabled) throw onlineOrderingDisabled();
    assertBusinessFeatureGranted(access, 'online-ordering');
    const rules = deliverySettingsFrom(onlineConfig);
    const outlet = storefrontMapPoint(restaurant.address);
    // To 0.1 km: enough for "Pickup is 2.4 km away", too coarse to place
    // the outlet's pin by triangulation when its address is hidden.
    const pickupDistanceKm = outlet
      ? Math.round(
          haversineKm([outlet.lat, outlet.lng], [dto.lat, dto.lng]) * 10,
        ) / 10
      : null;
    const base = {
      currency: restaurant.currency || 'INR',
      acceptsTakeaway: onlineConfig.acceptsTakeaway,
      pickupDistanceKm,
      freeAbove: rules.freeAbove,
    };
    const refused = (code: string, message: string, extra: object = {}) => ({
      ...base,
      serviceable: false as const,
      reason: code,
      message,
      fee: null,
      minOrder: null,
      shortBy: null,
      freeDelivery: false,
      etaFrom: null,
      etaTo: null,
      area: null,
      ...extra,
    });
    const typeBlock = orderTypeBlocker(onlineConfig, 'delivery');
    if (typeBlock) return refused(typeBlock.code, typeBlock.message);

    let charge: DeliveryCharge;
    try {
      charge = await resolveDeliveryCharge(
        this.prisma,
        restaurant.id,
        { lat: dto.lat, lng: dto.lng },
        null,
        restaurant.address,
      );
    } catch (error) {
      const blocker = deliveryBlockerFrom(error);
      if (!blocker) throw error;
      return refused(blocker.code, blocker.message);
    }
    const closed = deliveryClosedBlocker(rules, restaurant.timezone, now);
    const subtotal =
      dto.subtotal !== undefined ? Math.round(dto.subtotal * 100) / 100 : null;
    const minOrder = Math.max(
      charge.minOrderAmount ?? 0,
      onlineConfig.minOrderAmount || 0,
    );
    const shortBy =
      subtotal !== null && minOrder > 0 && subtotal < minOrder
        ? Math.round((minOrder - subtotal) * 100) / 100
        : null;
    const freeDelivery =
      subtotal !== null && charge.fee > 0
        ? freeDeliveryApplies(rules.freeAbove, subtotal)
        : false;
    const eta = initialEtaWindow(
      now,
      onlineConfig.estimatedPrepTime,
      charge.estimatedMinutes,
    );
    const area =
      charge.source === 'zone'
        ? { kind: 'zone' as const, id: charge.zoneId, name: charge.zoneName }
        : charge.source === 'band'
          ? {
              kind: 'band' as const,
              id: charge.bandId,
              maxKm: charge.bandMaxKm,
            }
          : null;
    if (closed) {
      return refused(closed.code, closed.message, {
        details: closed.details,
        fee: charge.fee,
        minOrder,
        area,
      });
    }
    return {
      ...base,
      serviceable: true as const,
      reason: null,
      message: null,
      // Before GST and before coupons; the quote is the price of record.
      fee: freeDelivery ? 0 : charge.fee,
      minOrder,
      shortBy,
      freeDelivery,
      etaFrom: eta?.from.toISOString() ?? null,
      etaTo: eta?.to.toISOString() ?? null,
      area,
    };
  }

  // ==================== Public Quote ====================

  /**
   * The storefront's priced cart, before anything is written (BE-02, PRD 06
   * ONL-FR-12). Same resolution and pricing pass as `checkout`, so the quoted
   * `pricing.total` is the amount the order is created for, delivery fee and
   * coupon included.
   *
   * Line-contract violations (unknown or unavailable item, changed price, bad
   * option) are still a 400 `ORDER_ITEM_INVALID` with `details.lineIndex`, so
   * the cart can flag the line. Everything that is about the *order* rather
   * than a line (closed, order type off, below a minimum, pin missing or out
   * of zone) comes back as a `blocker` with the rest of the quote, so the page
   * can show the total and say why Place is disabled. A coupon that doesn't
   * apply is reported on `coupon` and the rest is priced without it.
   */
  async quote(
    slug: string,
    dto: OnlineQuoteDto,
    endCustomer?: Record<string, unknown>,
  ) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        settings: true,
        currency: true,
        timezone: true,
        // CX5: the outlet pin distance bands are measured from.
        address: true,
        enabledFeatures: true,
      },
    });
    assertBusinessPubliclyUsable(restaurant?.status);

    const access = await this.featureAccess(restaurant.id);
    const onlineConfig = this.publicOnlineConfig(restaurant, access);
    if (!onlineConfig.enabled) throw onlineOrderingDisabled();
    // Pricing v3 §3.1: no price for an order the outlet can't take (the
    // same rule as checkout; nothing the client sends changes it).
    assertBusinessFeatureGranted(access, 'online-ordering');
    const deliveryRules = deliverySettingsFrom(onlineConfig);

    const blockers: OrderBlocker[] = [];
    const store = this.storeState(restaurant);
    if (!store.isOpen) blockers.push(storeClosedBlocker(store));
    const typeBlock = orderTypeBlocker(onlineConfig, dto.orderType);
    if (typeBlock) blockers.push(typeBlock);

    const menuJson = await loadCustomerMenu(
      this.prisma,
      restaurant.id,
      cartItemIds(dto.items),
    );
    const { orderItems, menuItemMap } = resolveCartItems(
      menuJson,
      dto.items,
      this.logger,
    );
    // Out by stock: the storefront blocks it (409 ITEM_OUT_OF_STOCK, D5).
    await assertCartStock(
      this.stockGate,
      restaurant.id,
      'online',
      orderItems,
      menuItemMap,
    );
    const subtotal = orderItems.reduce((sum, item) => sum + item.totalPrice, 0);

    let delivery: DeliveryCharge | null = null;
    if (dto.orderType === 'delivery') {
      // CX5: outside the owner's delivery hours.
      const closed = deliveryClosedBlocker(deliveryRules, restaurant.timezone);
      if (closed) blockers.push(closed);
      try {
        delivery = await resolveDeliveryCharge(
          this.prisma,
          restaurant.id,
          dto.deliveryLocation,
          Math.round(subtotal * 100) / 100,
          restaurant.address,
        );
      } catch (error) {
        const blocker = deliveryBlockerFrom(error);
        if (!blocker) throw error;
        blockers.push(blocker);
        // Below the zone minimum: the pin is fine, so the fee is still known
        // and belongs in the quote the customer sees.
        if (blocker.code === 'DELIVERY_BELOW_MINIMUM') {
          delivery = await resolveDeliveryCharge(
            this.prisma,
            restaurant.id,
            dto.deliveryLocation,
            null,
            restaurant.address,
          );
        }
      }
    }
    const minBlock = belowMinimumBlocker(onlineConfig.minOrderAmount, subtotal);
    if (minBlock) blockers.push(minBlock);

    let couponResult: CouponResult | null = null;
    let coupon:
      | {
          code: string;
          applied: true;
          description: string | null;
          discountAmount: number;
          freeDelivery: boolean;
          checkedAtPlace: boolean;
        }
      | { code: string; applied: false; reason: string }
      | null = null;
    if (dto.couponCode?.trim()) {
      // QA-6: the same identity the checkout will key the coupon on.
      const identity = checkoutIdentity(
        endCustomer,
        onlineConfig.authEnabled === true,
      );
      const endCustomerId = identity?.id as string | undefined;
      try {
        couponResult = await this.couponService.validateAndCompute(
          restaurant.id,
          dto.couponCode,
          {
            subtotal,
            orderType: dto.orderType,
            endCustomerId,
            isFirstOrder: await this.isFirstOrderFor(
              restaurant.id,
              endCustomerId,
            ),
            accountUnverified: !!endCustomer?.id && !identity,
          },
        );
        coupon = {
          code: couponResult.coupon.code,
          applied: true,
          description: couponResult.coupon.description ?? null,
          discountAmount: couponResult.discountAmount,
          freeDelivery: couponResult.freeDelivery,
          // A guest's first-order / per-customer limits are only known from
          // the phone at checkout, which may still refuse the code.
          checkedAtPlace:
            !endCustomerId &&
            (couponResult.coupon.firstOrderOnly === true ||
              couponResult.coupon.perCustomerLimit != null),
        };
      } catch (error) {
        // A refused code (or coupons switched off, FEATURE_DISABLED) is a
        // quote line, not a failed quote.
        if (
          !(error instanceof BadRequestException) &&
          !(error instanceof UnprocessableEntityException) &&
          !(error instanceof ForbiddenException)
        ) {
          throw error;
        }
        coupon = {
          code: dto.couponCode.trim().toUpperCase(),
          applied: false,
          reason: exceptionMessage(error),
        };
      }
    }

    const { pricing, freeDeliveryApplied } = await this.priceOnlineCart(
      restaurant,
      orderItems,
      menuItemMap,
      delivery,
      couponResult,
      deliveryRules.freeAbove,
    );

    // CX5 (plan §4.12): whether "pay on delivery / pickup" is open for this
    // cart, so the page can explain before Place. A guest's first-order
    // status is only known from the phone at checkout.
    const signedInId = endCustomer?.id as string | undefined;
    const codBlocked = codRefusal(deliveryRules, {
      orderType: dto.orderType,
      total: pricing.total,
      verifiedPhone: hasVerifiedPhone(endCustomer, null),
      isFirstOrder:
        dto.orderType === 'delivery' && deliveryRules.firstOrderPrepaid
          ? await this.isFirstSettledOrderFor(restaurant.id, signedInId)
          : undefined,
    });
    const eta =
      delivery && delivery.estimatedMinutes
        ? initialEtaWindow(
            new Date(),
            onlineConfig.estimatedPrepTime,
            delivery.estimatedMinutes,
          )
        : null;

    return {
      currency: restaurant.currency || 'INR',
      orderType: dto.orderType,
      lines: quoteLines(orderItems),
      pricing,
      coupon,
      delivery: delivery
        ? {
            zoneId: delivery.zoneId,
            zoneName: delivery.zoneName,
            // CX5: what priced it (zone wins over band) and how far it is.
            source: delivery.source,
            bandId: delivery.bandId,
            bandMaxKm: delivery.bandMaxKm,
            distanceKm:
              delivery.distanceKm !== null
                ? Math.round(delivery.distanceKm * 10) / 10
                : null,
            // The matched fee before any waiver; the charged one (and its
            // GST) is `pricing.deliveryFee` / `pricing.deliveryFeeTax`.
            fee: delivery.fee,
            feeWaived: couponResult?.freeDelivery === true,
            freeAboveApplied: freeDeliveryApplied,
            freeAbove: deliveryRules.freeAbove,
            feeTax: pricing.deliveryFeeTax ?? 0,
            feeTaxRate: pricing.deliveryFeeTaxRate ?? 0,
            estimatedMinutes: delivery.estimatedMinutes,
            etaFrom: eta?.from.toISOString() ?? null,
            etaTo: eta?.to.toISOString() ?? null,
            minOrderAmount: delivery.minOrderAmount,
          }
        : null,
      cod: {
        available: codBlocked === null,
        reason: codBlocked ? COD_REFUSAL_CODES[codBlocked] : null,
        codCap: dto.orderType === 'delivery' ? deliveryRules.codCap : null,
      },
      minOrderAmount: onlineConfig.minOrderAmount,
      store: {
        isOpen: store.isOpen,
        nextOpenAt: store.nextOpenAt,
        closesAt: store.closesAt,
      },
      blockers,
      canPlace: blockers.length === 0,
    };
  }

  /**
   * CX5 (plan §4.12): "first order must be prepaid" counts only orders the
   * guest actually paid or received, so an abandoned unpaid order doesn't
   * unlock cash on delivery. (Coupons' first-order rule keeps
   * `priorOrdersWhere`.)
   */
  static settledOrdersWhere(
    businessId: string,
    customerId: string,
  ): Prisma.OrderWhereInput {
    return {
      businessId,
      customerId,
      deletedAt: null,
      OR: [{ paymentStatus: 'paid' }, { status: 'completed' }],
    };
  }

  /** The quote's view of {@link settledOrdersWhere} for a signed-in guest. */
  private async isFirstSettledOrderFor(
    businessId: string,
    endCustomerId: string | undefined,
  ): Promise<boolean | undefined> {
    if (!endCustomerId) return undefined;
    const linked = await this.prisma.customer.findFirst({
      where: { businessId, endCustomerId },
      select: { id: true },
    });
    if (!linked) return true;
    const settled = await this.prisma.order.count({
      where: OnlineOrderService.settledOrdersWhere(businessId, linked.id),
    });
    return settled === 0;
  }

  /**
   * First-order status for a signed-in customer (firstOrderOnly coupons),
   * keyed on the per-restaurant Customer linked to the end customer; unknown
   * (undefined) for guests, whose phone isn't known until checkout.
   */
  private async isFirstOrderFor(
    businessId: string,
    endCustomerId: string | undefined,
  ): Promise<boolean | undefined> {
    if (!endCustomerId) return undefined;
    const linked = await this.prisma.customer.findFirst({
      where: { businessId, endCustomerId },
      select: { id: true },
    });
    if (!linked) return true;
    const priorOrders = await this.prisma.order.count({
      where: OnlineOrderService.priorOrdersWhere(businessId, linked.id),
    });
    return priorOrders === 0;
  }

  // ==================== Coupon Preview ====================

  /**
   * Validates a coupon against a client-supplied subtotal/orderType so the
   * checkout can show the discount before the order is placed. This is a
   * preview only — the authoritative discount is recomputed server-side from
   * verified prices at checkout(). `isFirstOrder` is evaluated from the
   * verified end-customer session when present.
   */
  async previewCoupon(
    slug: string,
    input: { code: string; subtotal: number; orderType: string },
    endCustomer?: Record<string, unknown>,
  ) {
    const restaurant = await this.prisma.business.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true },
    });
    assertBusinessPubliclyUsable(restaurant?.status);
    // Pricing v3 §3.1: a coupon only previews where checkout would run.
    assertBusinessFeatureGranted(
      await this.featureAccess(restaurant.id),
      'online-ordering',
    );

    // QA-6: the same identity the checkout will key the coupon on.
    const settings = (restaurant.settings ?? {}) as {
      ordering?: { onlineOrdering?: { authEnabled?: unknown } };
    };
    const identity = checkoutIdentity(
      endCustomer,
      settings.ordering?.onlineOrdering?.authEnabled === true,
    );
    const endCustomerId = identity?.id as string | undefined;
    // Prior orders are keyed on the per-restaurant Customer linked to the end
    // customer; unlinked counts as a first order.
    const isFirstOrder = await this.isFirstOrderFor(
      restaurant.id,
      endCustomerId,
    );

    const result = await this.couponService.validateAndCompute(
      restaurant.id,
      input.code,
      {
        subtotal: input.subtotal,
        orderType: input.orderType,
        endCustomerId,
        isFirstOrder,
        accountUnverified: !!endCustomer?.id && !identity,
      },
    );

    return {
      code: result.coupon.code,
      description: result.coupon.description,
      discountType: result.coupon.discountType,
      discountAmount: result.discountAmount,
      freeDelivery: result.freeDelivery,
    };
  }

  // ==================== Settings Management ====================

  async getOnlineOrderingSettings(
    businessId: string,
  ): Promise<OnlineOrderingConfig & { version: number }> {
    const restaurant = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    const config = this.getOnlineOrderingConfig(settings);
    return {
      ...config,
      // CX5: the delivery rules with their defaults filled in.
      delivery: deliverySettingsFrom(config),
      version: settingsVersionOf(settings, 'onlineOrdering'),
    };
  }

  async updateOnlineOrderingSettings(
    businessId: string,
    input: UpdateOnlineOrderingSettingsDto,
    userId: string,
  ): Promise<OnlineOrderingConfig & { version: number }> {
    const { expectedVersion, ...dto } = input;
    if (dto.requirePhoneVerification === true) {
      throw new BadRequestException({
        code: 'ONLINE_ORDERING_INVALID',
        message:
          'Phone verification is not available yet. Customers sign in with Google or check out as guests.',
        details: { reason: 'phone_verification_unavailable' },
      });
    }
    // `online` is offered only with a gateway that settles (SET-FR-41,
    // BE-SET-04). Checked when the store is switched on or its methods
    // change; a stored `online` whose gateway broke later doesn't block
    // unrelated saves (the settings page warns about it instead).
    const readiness =
      dto.enabled === true || dto.acceptedPaymentMethods !== undefined
        ? await this.paymentCredentialsService.getReadiness(businessId)
        : null;
    // Read-modify-write under the business row lock (business-settings.util):
    // the QR ordering screen writes the same `ordering` key.
    return this.prisma
      .$transaction(async (tx) => {
        const existingSettings = await readSettingsForUpdate(tx, businessId);
        const existingOrdering = {
          ...DEFAULT_ORDERING_SETTINGS,
          ...(existingSettings?.ordering as Partial<OrderingSettings>),
        };

        assertSettingsVersion(
          existingSettings,
          'onlineOrdering',
          expectedVersion,
        );
        const storedOnline = (existingOrdering.onlineOrdering ||
          {}) as Partial<OnlineOrderingConfig>;
        const newOnlineConfig: OnlineOrderingConfig = {
          ...DEFAULT_ONLINE_ORDERING_CONFIG,
          ...storedOnline,
          ...dto,
          // CX5: delivery rules merge key by key over what is stored.
          ...(dto.delivery && {
            delivery: mergeDeliverySettings(
              storedOnline.delivery,
              dto.delivery,
            ),
          }),
        };
        assertOnlineOrderingConfig(newOnlineConfig, readiness);

        // The QR keys are written back as stored, never as defaults: a
        // persisted default (BE-OO-25 `qrRequireSeated`) would outlive a
        // default change.
        const nextSettings = bumpSettingsVersions(
          {
            ...existingSettings,
            ordering: {
              ...(existingSettings?.ordering as Partial<OrderingSettings>),
              onlineOrdering: newOnlineConfig,
            },
          },
          ['onlineOrdering'],
        );
        await tx.business.update({
          where: { id: businessId },
          data: { settings: nextSettings as object },
        });

        await tx.auditLog.create({
          data: {
            businessId,
            userId,
            action: 'online_ordering.settings_updated',
            resource: 'ordering',
            details: { changes: dto } as object,
          },
        });
        return {
          ...newOnlineConfig,
          delivery: deliverySettingsFrom(newOnlineConfig),
          version: settingsVersionOf(nextSettings, 'onlineOrdering'),
        };
      })
      .then((saved) => {
        // After commit: other devices reload (BE-READ-03).
        emitSettingsChanged(
          this.events,
          businessId,
          { versions: { onlineOrdering: saved.version } },
          ['onlineOrdering'],
        );
        return saved;
      });
  }
}

/**
 * The rules a saved storefront config must meet (BE-SET-06): an enabled store
 * takes at least one order type and one payment method, and `online` needs a
 * ready gateway when `readiness` was evaluated for this save.
 */
export function assertOnlineOrderingConfig(
  config: OnlineOrderingConfig,
  readiness: { ready: boolean; status: string } | null,
): void {
  if (config.enabled) {
    if (!config.acceptsTakeaway && !config.acceptsDelivery) {
      throw new BadRequestException({
        code: 'ONLINE_ORDERING_INVALID',
        message: 'Choose at least one order type (takeaway) to open the store.',
        details: { reason: 'no_order_type' },
      });
    }
    if (config.acceptedPaymentMethods.length === 0) {
      throw new BadRequestException({
        code: 'ONLINE_ORDERING_INVALID',
        message: 'Choose at least one payment method to open the store.',
        details: { reason: 'no_payment_method' },
      });
    }
  }
  if (
    readiness &&
    !readiness.ready &&
    config.enabled &&
    config.acceptedPaymentMethods.includes('online')
  ) {
    throw new ConflictException({
      code: 'PAYMENT_GATEWAY_NOT_READY',
      message:
        readiness.status === 'webhook_secret_missing'
          ? 'Pay online needs the gateway webhook secret: payments would never be confirmed. Add it in Payment credentials, or remove Pay online.'
          : 'Pay online needs a connected payment gateway. Connect Razorpay or Stripe in Payment credentials, or remove Pay online.',
      details: { status: readiness.status },
    });
  }
}

/** A checkout body without its UI language (i18n PR 4), for the fingerprint. */
function withoutLocale<T extends { locale?: unknown }>(
  dto: T,
): Omit<T, 'locale'> {
  const rest: T = { ...dto };
  delete rest.locale;
  return rest;
}

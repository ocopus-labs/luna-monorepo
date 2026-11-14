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
} from '@nestjs/common';
import {
  assertSettingsVersion,
  bumpSettingsVersions,
  readSettingsForUpdate,
} from 'src/lib/common/utils/business-settings.util';
import { PrismaService } from 'src/modules/prisma';
import {
  GUEST_DELIVERY,
  type GuestDelivery,
  type GuestDeliveryCharge as DeliveryCharge,
} from 'src/lib/packs/guest-delivery.port';
import { emitDeliveryUpdated } from 'src/lib/events/delivery.events';
import { emitGuestOrderPlaced } from 'src/lib/events/guest.events';
import { OrderGateway } from 'src/modules/order';
import { DodoService, UsageTrackingService } from 'src/modules/subscription';
import { TaxService } from 'src/modules/tax';
import { PaymentCredentialsService } from 'src/modules/payment-credentials';
import {
  RazorpayService,
  RazorpaySettlementService,
  StripeGateway,
} from 'src/modules/payment';
import {
  assertGatewayChargesCurrency,
  CONTACT_RESTAURANT_MESSAGE,
  markPaymentStarted,
  recordUnappliedCaptureAlert,
  sumMoney,
  toGatewayMinorUnits,
} from 'src/lib/payments';
import {
  storeOpenState,
  type StoreOpenState,
} from 'src/lib/common/utils/store-hours.util';
import type { BusinessHours } from 'src/lib/common/utils/business-hours.util';
import { StockAvailabilityService } from 'src/modules/inventory';
import {
  assertCartStock,
  loadCustomerMenu,
  cartItemIds,
  quoteLines,
  resolveCartItems,
  type CartLineInput,
} from './customer-cart-pricing';
import {
  PAY_AT_DOOR_METHODS,
  belowMinimumBlocker,
  codRefusalError,
  deliveryBlockerFrom,
  deliveryClosedBlocker,
  deliverySettingsFrom,
  hasSavedPaymentMethods,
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
  defaultOnlinePaymentMethods,
  freeDeliveryApplies,
  haversineKm,
  storefrontMapPoint,
  type DeliverySettings,
  resolveBusinessPalette,
  settingsVersionOf,
  type BusinessGateway,
} from '@ocopus/domain';
import type { BusinessId, OrderId, UserId } from '@ocopus/domain';
import { PhoneBurstLimiter } from 'src/lib/qr-abuse';
import {
  assertBusinessPubliclyUsable,
  assertSameRequest,
  idempotencyKeyReused,
  isUniqueViolation,
} from 'src/lib/common';
import {
  customerPhoneWhere,
  findOrCreateCustomerByPhone,
  resolveCustomerPhone,
} from 'src/lib/crypto';
import type { OrderingSettings, OnlineOrderingConfig } from './interfaces';
import type {
  OnlineOrderCheckoutDto,
  OnlineQuoteDto,
  UpdateOnlineOrderingSettingsDto,
} from './dto';
import {
  CustomerLinkerService,
  type EndCustomerSummary,
} from 'src/modules/customer-auth';
import { CouponService, type CouponResult } from 'src/modules/coupon';
import {
  checkoutIdentity,
  couponIdentity,
  customerOrdersWhere,
  hasVerifiedPhone,
} from './online-order-identity';
import {
  assertOnlineOrderingConfig,
  assertPhoneVerificationOff,
  nextOnlineOrderingConfig,
  saveNeedsGatewayReadiness,
  type GatewayReadiness,
  type OnlineOrderingSettingsPatch,
} from './online-ordering-settings';
import {
  priceOnlineCart as priceOnlineCartWith,
  type OnlineCartPrice,
  type OnlineCartPricingInput,
} from './online-cart-price';
import {
  assertCheckoutMethodAccepted,
  assertDeliveryAddress,
  assertOrderOpenForPayment,
  checkoutAuditLog,
  checkoutWriteOf,
  checkoutFingerprint,
  checkoutResponse,
  couponSummaryOf,
  newCheckoutStamp,
  onlineChargeOf,
  onlineOrderData,
  payableOrderWhere,
  pendingDeliveryOf,
  redemptionOf,
  storedCouponSummary,
  type CheckoutParty,
  type CheckoutRequest,
  type CheckoutWrite,
} from './online-checkout';
import {
  appliedQuoteCoupon,
  isCouponRefusal,
  quoteDeliveryLine,
  refusedQuoteCoupon,
  type QuoteCoupon,
} from './online-quote';

// The pure rules moved out in CH-1; their importers keep this path.
export { checkoutIdentity, hasVerifiedPhone } from './online-order-identity';
export {
  assertOnlineOrderingConfig,
  mergeDeliverySettings,
} from './online-ordering-settings';

/** The business columns checkout reads. */
const CHECKOUT_BUSINESS_SELECT = {
  status: true,
  id: true,
  name: true,
  settings: true,
  currency: true,
  timezone: true,
  // CX5: the outlet pin distance bands are measured from.
  address: true,
  enabledFeatures: true,
} satisfies Prisma.BusinessSelect;

/** The business columns the quote reads (checkout's, without the name). */
const QUOTE_BUSINESS_SELECT = {
  status: true,
  id: true,
  settings: true,
  currency: true,
  timezone: true,
  // CX5: the outlet pin distance bands are measured from.
  address: true,
  enabledFeatures: true,
} satisfies Prisma.BusinessSelect;

/** The business columns the delivery check reads. */
const DELIVERY_CHECK_BUSINESS_SELECT = {
  status: true,
  id: true,
  settings: true,
  timezone: true,
  address: true,
  currency: true,
  enabledFeatures: true,
} satisfies Prisma.BusinessSelect;

/** The business row an online flow works with (`name` only on checkout). */
type OnlineStoreBusiness = Omit<
  Prisma.BusinessGetPayload<{ select: typeof CHECKOUT_BUSINESS_SELECT }>,
  'name'
> & { name?: string };

/** A public business, its plan access and its guest-facing online config. */
interface OnlineStore {
  restaurant: OnlineStoreBusiness;
  access: GuestFeatureState;
  onlineConfig: OnlineOrderingConfig;
}

/**
 * One checkout as it moves through its steps: the request, the business it
 * is for, the owner's delivery rules and the idempotency key's fingerprint.
 */
interface CheckoutContext extends CheckoutRequest, OnlineStore {
  deliveryRules: DeliverySettings;
  idempotencyKey: string | undefined;
  fingerprint: string | null;
}

/** A resolved, stock-checked cart (the same resolution quote and checkout run). */
interface ResolvedCart {
  orderItems: OnlineCartPricingInput['orderItems'];
  menuItemMap: OnlineCartPricingInput['menuItemMap'];
  subtotal: number;
}

/** What a checkout transaction produced: the order, or the race winner's replay. */
type PlacedCheckout =
  | { order: Prisma.OrderGetPayload<object>; replay?: undefined }
  | { order?: undefined; replay: CheckoutReplay };

type CheckoutReplay = Awaited<
  ReturnType<OnlineOrderService['findCheckoutReplay']>
>;

const roundMoney = (n: number) => Math.round(n * 100) / 100;

const isBusinessGateway = (method: string): method is BusinessGateway =>
  (BUSINESS_GATEWAYS as readonly string[]).includes(method);

/** CX5: the first-order-prepaid rule can refuse this pay-at-door delivery. */
const firstOrderPrepaidApplies = (
  dto: Pick<OnlineOrderCheckoutDto, 'orderType' | 'paymentMethod'>,
  rules: DeliverySettings,
) =>
  PAY_AT_DOOR_METHODS.includes(dto.paymentMethod) &&
  dto.orderType === 'delivery' &&
  rules.firstOrderPrepaid;

/** A quote's first blockers: the store closed, the order type not taken. */
function openingBlockers(
  store: StoreOpenState,
  config: { acceptsDelivery: boolean; acceptsTakeaway: boolean },
  dto: Pick<OnlineQuoteDto, 'orderType'>,
): OrderBlocker[] {
  const blockers: OrderBlocker[] = [];
  if (!store.isOpen) blockers.push(storeClosedBlocker(store));
  const typeBlock = orderTypeBlocker(config, dto.orderType);
  if (typeBlock) blockers.push(typeBlock);
  return blockers;
}

/** The store's open state as the quote answers it. */
const storeAnswer = (store: StoreOpenState) => ({
  isOpen: store.isOpen,
  nextOpenAt: store.nextOpenAt,
  closesAt: store.closesAt,
});

@Injectable()
export class OnlineOrderService {
  private readonly logger = new Logger(OnlineOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderGateway: OrderGateway,
    private readonly usageTrackingService: UsageTrackingService,
    private readonly dodoService: DodoService,
    private readonly taxService: TaxService,
    // BND-3b: zones, the fee for a pin and the delivery row, from the
    // delivery pack through a port (refused when the pack is off).
    @Inject(GUEST_DELIVERY) private readonly delivery: GuestDelivery,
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
  protected featureAccess(businessId: BusinessId): Promise<GuestFeatureState> {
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
   * Tax and one pricing pass over resolved lines (`online-cart-price.ts`).
   * The quote and the checkout both price here, so what the customer is
   * shown is what they are charged (BE-02, G2).
   */
  private priceOnlineCart(input: OnlineCartPricingInput) {
    return priceOnlineCartWith(
      { taxService: this.taxService, logger: this.logger },
      input,
    );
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

  /**
   * A public business by slug with its plan access and online config, for
   * the guest flows that need online ordering on (quote, checkout, delivery
   * check). Suspended / deleted businesses are closed to the public (M4).
   */
  private async loadOnlineStore(
    slug: string,
    select: Prisma.BusinessSelect,
  ): Promise<OnlineStore> {
    const restaurant = (await this.prisma.business.findUnique({
      where: { slug },
      select,
    })) as OnlineStoreBusiness;
    assertBusinessPubliclyUsable(restaurant?.status);
    const access = await this.featureAccess(restaurant.id);
    const onlineConfig = this.publicOnlineConfig(restaurant, access);
    if (!onlineConfig.enabled) throw onlineOrderingDisabled();
    return { restaurant, access, onlineConfig };
  }

  /**
   * The cart priced from the server's menu (never the client's prices), and
   * refused when a line is out of stock (409 ITEM_OUT_OF_STOCK, D5).
   */
  private async resolveCart(
    businessId: BusinessId,
    items: readonly CartLineInput[],
  ): Promise<ResolvedCart> {
    const menuJson = await loadCustomerMenu(
      this.prisma,
      businessId,
      cartItemIds(items),
    );
    const { orderItems, menuItemMap } = resolveCartItems(
      menuJson,
      items,
      this.logger,
    );
    await assertCartStock(
      this.stockGate,
      businessId,
      'online',
      orderItems,
      menuItemMap,
    );
    // CH-1b: exact and rounded once, so the minimum order, the delivery
    // band, the coupon and the quote all see the same paisa.
    const subtotal = sumMoney(orderItems.map((item) => item.totalPrice));
    return { orderItems, menuItemMap, subtotal };
  }

  /**
   * "Has this customer ordered before?" for firstOrderOnly coupons. Must match
   * CouponService.recordRedemption, which counts non-cancelled, non-deleted
   * orders — otherwise a preview could accept what checkout then refuses.
   */
  static priorOrdersWhere(
    businessId: BusinessId,
    customerId: string,
  ): Prisma.OrderWhereInput {
    return customerOrdersWhere(businessId, customerId);
  }

  /**
   * CX5 (plan §4.12): "first order must be prepaid" counts only orders the
   * guest actually paid or received, so an abandoned unpaid order doesn't
   * unlock cash on delivery. (Coupons' first-order rule keeps
   * `priorOrdersWhere`.)
   */
  static settledOrdersWhere(
    businessId: BusinessId,
    customerId: string,
  ): Prisma.OrderWhereInput {
    return customerOrdersWhere(businessId, customerId, { settledOnly: true });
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
        const zones = await this.delivery.getZones(restaurant.id);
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

  // ==================== Online Payment Intent ====================

  /**
   * A public business by slug for the payment routes. Suspended / deleted
   * businesses are closed to the public (M4).
   */
  private async loadPublicBusiness(
    slug: string,
    select: Prisma.BusinessSelect,
  ): Promise<{ id: string; status: string }> {
    const restaurant = (await this.prisma.business.findUnique({
      where: { slug },
      select,
    })) as { id: string; status: string };
    assertBusinessPubliclyUsable(restaurant?.status);
    return restaurant;
  }

  /**
   * The business must have its own keys for the gateway (no platform
   * fallback, ORD-15). Removed mid-checkout → a clear code the checkout turns
   * into "contact the restaurant" instead of a Pay button. CH-1c: so is a
   * currency the gateway can't charge (never a mis-scaled charge).
   */
  private async assertGatewayAvailable(
    businessId: BusinessId,
    provider: 'stripe' | 'razorpay',
    currency: string,
  ): Promise<void> {
    assertGatewayChargesCurrency(provider, currency);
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
   * The shared last precondition of a gateway payment start: the business's
   * own keys, then the start recorded under the order lock so neither a
   * customer cancel nor the unpaid-order sweep can cancel under it.
   */
  private async startGatewayPayment(
    order: { businessId: BusinessId; orderId: OrderId; currency: string },
    provider: 'stripe' | 'razorpay',
  ): Promise<void> {
    const { businessId, orderId, currency } = order;
    await this.assertGatewayAvailable(businessId, provider, currency);
    await markPaymentStarted(this.prisma, businessId, orderId, provider);
  }

  /**
   * The order an online payment starts on and what it charges (CH-1b): one
   * rule for Stripe and Razorpay. This business's live order with money due
   * (`pending` or `partial`), not cancelled, QR-accepted; charged its
   * balance due in its own currency, never the client's (CUS-04). A client
   * amount, when sent, must match.
   */
  private async payableOnlineOrder(
    slug: string,
    dto: { orderId: OrderId; amount?: number },
  ) {
    const restaurant = await this.loadPublicBusiness(slug, {
      status: true,
      id: true,
    });
    // Pricing v3 §3.1: not plan-gated on purpose. The order exists (placed
    // while the plan allowed it); refusing its payment would only strand a
    // guest's order. New orders are gated at quote and checkout.
    const order = assertOrderOpenForPayment(
      await this.prisma.order.findFirst({
        where: payableOrderWhere(restaurant.id, dto.orderId),
      }),
    );
    const charge = onlineChargeOf(order, dto.amount);
    return { restaurant, order, charge };
  }

  /**
   * Create a Stripe PaymentIntent for an online order on the business's own
   * Stripe account, for the server's charge (`payableOnlineOrder`). The
   * intent's metadata (orderId, businessId, source) is what the Stripe
   * webhook binds the payment back to (CUS-05).
   */
  async createOnlineStripeIntent(
    slug: string,
    dto: {
      orderId: OrderId;
      amount?: number;
      currency?: string;
      customerEmail?: string;
    },
  ) {
    const { restaurant, order, charge } = await this.payableOnlineOrder(
      slug,
      dto,
    );
    const { amount, currency } = charge;
    await this.startGatewayPayment(
      { businessId: restaurant.id, orderId: order.id, currency },
      'stripe',
    );

    // Create payment intent via per-business Stripe credentials
    const result = await this.stripeGateway.createPaymentIntentForBusiness(
      restaurant.id,
      {
        // CH-1c: the currency's own smallest unit (paise, yen, fils).
        amount: toGatewayMinorUnits('stripe', amount, currency),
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

  /**
   * Create a Razorpay order for an online order on the business's own
   * account, for the server's charge (`payableOnlineOrder`). Verify and the
   * webhook bind the payment back through `notes.orderId` and settle it
   * under the order lock (RazorpaySettlementService).
   */
  async createOnlineRazorpayOrder(
    slug: string,
    dto: { orderId: OrderId; amount: number; currency: string },
  ) {
    const { restaurant, order, charge } = await this.payableOnlineOrder(
      slug,
      dto,
    );
    await this.startGatewayPayment(
      {
        businessId: restaurant.id,
        orderId: order.id,
        currency: charge.currency,
      },
      'razorpay',
    );

    // RazorpayService.createOrderForBusiness converts to the currency's
    // smallest unit (CH-1c), so pass the major-unit amount here.
    const rzpOrder = await this.razorpayService.createOrderForBusiness(
      restaurant.id,
      {
        amount: charge.amount,
        currency: charge.currency,
        receipt: order.orderNumber,
        notes: { source: 'online_order', slug, orderId: order.id },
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
      orderId: OrderId;
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    },
  ) {
    const restaurant = await this.loadPublicBusiness(slug, {
      status: true,
      id: true,
    });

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
      throw await this.unverifiedRazorpayError(
        restaurant.id,
        order.id,
        dto.razorpay_payment_id,
      );
    }

    return this.razorpaySettlement.settle(restaurant.id, {
      razorpayOrderId: dto.razorpay_order_id,
      razorpayPaymentId: dto.razorpay_payment_id,
      expectedOrderId: order.id,
      source: 'verify',
    });
  }

  /**
   * Why a Razorpay signature didn't verify. A failed check because the
   * business's Razorpay keys were removed mid-checkout is not a bad
   * signature: the customer may have been charged on an account we can no
   * longer read. Say so and raise it (a persisted alert).
   */
  private async unverifiedRazorpayError(
    businessId: BusinessId,
    orderId: OrderId,
    razorpayPaymentId: string,
  ): Promise<Error> {
    const cred = await this.paymentCredentialsService
      .getCredential(businessId, 'razorpay')
      .catch(() => null);
    if (cred?.secretKey) {
      return new BadRequestException('Invalid payment signature');
    }
    this.logger.error(
      `UNAPPLIED CAPTURE?: Razorpay payment ${razorpayPaymentId} for order ${orderId} could not be verified because the business has no Razorpay credentials any more.`,
    );
    await recordUnappliedCaptureAlert(this.prisma, {
      businessId,
      gateway: 'razorpay',
      gatewayPaymentId: razorpayPaymentId,
      orderId,
      reason: 'credentials_missing',
    });
    return new ConflictException({
      code: 'PAYMENT_NOT_APPLIED',
      message: CONTACT_RESTAURANT_MESSAGE,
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
      return await this.doCheckout({
        slug,
        dto,
        endCustomer,
        phoneHold,
        opts,
      });
    } catch (err) {
      phoneHold.release?.();
      throw err;
    }
  }

  /**
   * The checkout pipeline. Each step is a named method below; the order of
   * the steps (and so of every read and refusal) is the contract:
   * load the store → replay a known key → is it open (plan, hours, type,
   * address) → payment method and gateway → hold the phone's slot → price
   * the cart from the server's menu → delivery fee and early COD rules →
   * the guest record → coupon → one pricing pass → COD on the total → one
   * transaction (order, delivery row, redemption, audit, quota) → notify.
   */
  private async doCheckout(req: CheckoutRequest) {
    const store = await this.loadOnlineStore(
      req.slug,
      CHECKOUT_BUSINESS_SELECT,
    );
    const ctx: CheckoutContext = {
      ...req,
      ...store,
      deliveryRules: deliverySettingsFrom(store.onlineConfig),
      idempotencyKey: req.dto.idempotencyKey,
      fingerprint: checkoutFingerprint(req),
    };

    // Idempotent retry (BE-01), before the per-phone cooldown and the order
    // limit: a retry of a checkout that went through must return that order,
    // not trip the spam guard the first attempt armed.
    const replay = await this.replayCheckout(ctx);
    if (replay) return replay;

    this.assertCheckoutOpen(ctx);
    await this.assertCheckoutPayment(ctx);
    // Per-phone spam protection
    ctx.phoneHold.release = this.phoneBurst.reserve(
      ctx.restaurant.id,
      ctx.dto.customerPhone,
    );

    // Server-side price validation: the same resolution the quote runs.
    const cart = await this.resolveCart(ctx.restaurant.id, ctx.dto.items);
    const stamp = newCheckoutStamp();
    const delivery = await this.resolveCheckoutDelivery(ctx, cart.subtotal);
    this.assertCodBeforeTotal(ctx);
    const party = await this.resolveCheckoutParty(ctx);
    const couponResult = await this.checkoutCoupon(ctx, party, cart.subtotal);

    // Per-line tax rate, then one pricing pass shared with the quote and POS.
    const priced = await this.priceOnlineCart({
      restaurant: ctx.restaurant,
      orderItems: cart.orderItems,
      menuItemMap: cart.menuItemMap,
      delivery,
      couponResult,
      freeAbove: ctx.deliveryRules.freeAbove,
    });
    await this.assertCodOnTotal(ctx, party, priced.pricing.total);

    const write = checkoutWriteOf(ctx, {
      stamp,
      party,
      orderItems: cart.orderItems,
      priced,
      delivery,
      couponResult,
    });
    const placed = await this.placeCheckoutOrder(ctx, write);
    if (placed.replay) return placed.replay;

    // The order is written: its burst slot stays counted whatever follows.
    ctx.phoneHold.release = undefined;
    this.announceCheckoutOrder(ctx.restaurant.id, placed.order, ctx.dto);
    return checkoutResponse(
      placed.order,
      stamp.trackingToken,
      ctx.onlineConfig.estimatedPrepTime,
      couponSummaryOf(couponResult),
    );
  }

  /** The order an earlier send of this idempotency key placed, or null. */
  private replayCheckout(ctx: CheckoutContext) {
    if (!ctx.idempotencyKey) return Promise.resolve(null);
    return this.findCheckoutReplay(
      ctx.restaurant.id,
      ctx.idempotencyKey,
      // A key always has a fingerprint (checkoutFingerprint).
      ctx.fingerprint!,
      ctx.onlineConfig.estimatedPrepTime,
    );
  }

  /**
   * Can this store take this order now? Checked after the replay, so a retry
   * of an order placed just before a downgrade or closing still returns it,
   * and before any pricing, stock or customer work.
   */
  private assertCheckoutOpen(ctx: CheckoutContext): void {
    const { dto } = ctx;
    // Pricing v3 §3.1: no new online order without `online-ordering` (plan
    // or grant, toggle on), grace included: a new order is a write.
    assertBusinessFeatureGranted(ctx.access, 'online-ordering');
    // Closed stores take no orders (BE-24, ONL-FR-09).
    const store = this.storeState(ctx.restaurant);
    if (!store.isOpen) throw storeClosed(store);
    const typeBlock = orderTypeBlocker(ctx.onlineConfig, dto.orderType);
    if (typeBlock) throw new BadRequestException(typeBlock);
    // CX5: the owner's delivery hours, when set (pickup may still be open).
    if (dto.orderType === 'delivery') {
      const closed = deliveryClosedBlocker(
        ctx.deliveryRules,
        ctx.restaurant.timezone,
      );
      if (closed) throw new BadRequestException(closed);
    }
    assertDeliveryAddress(dto);
  }

  /**
   * The payment method is one the owner accepts, and a gateway method has
   * the business's own connected keys (no platform fallback, BE-RZP-20):
   * refused before an unpayable order exists.
   */
  private async assertCheckoutPayment(ctx: CheckoutContext): Promise<void> {
    const method = ctx.dto.paymentMethod;
    assertCheckoutMethodAccepted(
      ctx.onlineConfig.acceptedPaymentMethods,
      method,
    );
    if (isBusinessGateway(method)) {
      await this.assertGatewayAvailable(
        ctx.restaurant.id,
        method,
        ctx.restaurant.currency || 'INR',
      );
    }
  }

  /**
   * Delivery: the zone fee for the pin, server-side (BE-24). Checked before
   * the customer record is touched, so an out-of-zone order writes nothing;
   * then the minimum order.
   */
  private async resolveCheckoutDelivery(
    ctx: CheckoutContext,
    subtotal: number,
  ): Promise<DeliveryCharge | null> {
    const delivery =
      ctx.dto.orderType === 'delivery'
        ? await this.delivery.resolveCharge(
            this.prisma,
            ctx.restaurant.id,
            ctx.dto.deliveryLocation,
            roundMoney(subtotal),
            ctx.restaurant.address,
          )
        : null;
    const minBlock = belowMinimumBlocker(
      ctx.onlineConfig.minOrderAmount,
      subtotal,
    );
    if (minBlock) throw new BadRequestException(minBlock);
    return delivery;
  }

  /**
   * CX5: COD switched off or needing a verified phone is known before the
   * total, so it refuses before the customer record is touched (on the
   * session as it came, before the identity rules).
   */
  private assertCodBeforeTotal(ctx: CheckoutContext): void {
    const codEarly = codRefusalError(ctx.deliveryRules, ctx.dto.paymentMethod, {
      orderType: ctx.dto.orderType,
      total: 0,
      verifiedPhone: hasVerifiedPhone(ctx.endCustomer, ctx.dto.customerPhone),
      isFirstOrder: undefined,
    });
    if (codEarly) throw codEarly;
  }

  /**
   * Who the order is for. QA-6 P1-3: the account that placed it, whenever a
   * valid session came along (sign-in at checkout on or off, verified phone
   * or not): the order shows in that account's orders, hub, reviews and
   * reorder. With sign-in off only a verified-phone account links the guest
   * record and counts for coupons (checkoutIdentity); an unverified one
   * orders as a guest for those, exactly as signed out. Resolved before
   * pricing so coupon eligibility (first-order, per-customer limit) can be
   * evaluated against the persisted customer identity.
   */
  private async resolveCheckoutParty(
    ctx: CheckoutContext,
  ): Promise<CheckoutParty> {
    const { dto, endCustomer, opts } = ctx;
    const placedById =
      typeof endCustomer?.id === 'string' ? endCustomer.id : undefined;
    const signedInUnverified =
      !!placedById &&
      !!opts.signInOptional &&
      !checkoutIdentity(endCustomer, false);
    const { linked, identity } = await this.linkCheckoutAccount(
      ctx,
      checkoutIdentity(endCustomer, !opts.signInOptional),
    );
    // Match the encrypted-PII lookup/write contract used everywhere else, so
    // anonymous online orders don't create plaintext, unindexed duplicates.
    // Both branches key off the canonical form, which is what gets written.
    const customer: { id: string } =
      linked ??
      (await findOrCreateCustomerByPhone(this.prisma, {
        businessId: ctx.restaurant.id,
        phone: dto.customerPhone,
        name: dto.customerName,
        createdBy: 'online_order',
        email: dto.customerEmail || null,
      }));
    return { customer, identity, placedById, signedInUnverified };
  }

  /**
   * With a verified end-customer session, the linker finds or links the
   * guest record so loyalty and order history stitch together.
   */
  private async linkCheckoutAccount(
    ctx: CheckoutContext,
    identity: Record<string, unknown> | undefined,
  ): Promise<{
    linked: { id: string } | null;
    identity: Record<string, unknown> | undefined;
  }> {
    if (!identity) return { linked: null, identity };
    try {
      const linked = await this.customerLinker.findOrLinkCustomer({
        businessId: ctx.restaurant.id,
        endCustomer: identity as unknown as EndCustomerSummary,
        // Google sign-in carries no phone number, so the one typed at checkout
        // is the only identifier available unless OTP verification is on.
        contactPhone: ctx.dto.customerPhone,
      });
      return { linked, identity };
    } catch (err) {
      // Sign-in at checkout is off (CX4): the session was a bonus, never a
      // requirement, so an account that can't be linked here orders as a
      // guest, exactly as it would have signed out.
      if (!(ctx.opts.optionalSession && err instanceof ConflictException)) {
        throw err;
      }
      this.logger.log(
        {
          event: 'checkout.optional_session_unlinked',
          businessId: ctx.restaurant.id,
          endCustomerId: identity.id,
        },
        'Signed-in checkout placed as a guest order: account not linkable',
      );
      return { linked: null, identity: undefined };
    }
  }

  /**
   * Validate + apply a coupon (server-authoritative). The discount is
   * computed from the server-side subtotal — never a client-supplied amount —
   * so it survives the anti-tamper check against the payment amount.
   */
  private async checkoutCoupon(
    ctx: CheckoutContext,
    party: CheckoutParty,
    subtotal: number,
  ): Promise<CouponResult | null> {
    if (!ctx.dto.couponCode?.trim()) return null;
    // Same rule as CouponService.recordRedemption (under its lock): only the
    // customer's other live orders count — cancelled or deleted ones don't.
    const priorOrders = await this.prisma.order.count({
      where: customerOrdersWhere(ctx.restaurant.id, party.customer.id),
    });
    return this.couponService.validateAndCompute(
      ctx.restaurant.id,
      ctx.dto.couponCode,
      {
        subtotal,
        orderType: ctx.dto.orderType,
        endCustomerId: party.identity?.id as string | undefined,
        isFirstOrder: priorOrders === 0,
        accountUnverified: party.signedInUnverified,
      },
    );
  }

  /**
   * CX5: cash on delivery / pickup rules (plan §4.12), on the server's
   * total. The first-order count runs only when that rule can refuse.
   */
  private async assertCodOnTotal(
    ctx: CheckoutContext,
    party: CheckoutParty,
    total: number,
  ): Promise<void> {
    const { dto } = ctx;
    const codError = codRefusalError(ctx.deliveryRules, dto.paymentMethod, {
      orderType: dto.orderType,
      total,
      verifiedPhone: hasVerifiedPhone(party.identity, dto.customerPhone),
      isFirstOrder: firstOrderPrepaidApplies(dto, ctx.deliveryRules)
        ? (await this.prisma.order.count({
            where: customerOrdersWhere(ctx.restaurant.id, party.customer.id, {
              settledOnly: true,
            }),
          })) === 0
        : undefined,
    });
    if (codError) throw codError;
  }

  /**
   * The order transaction. A concurrent send of the same key that won makes
   * this one roll back (coupon redemption included); its order is returned.
   */
  private async placeCheckoutOrder(
    ctx: CheckoutContext,
    write: CheckoutWrite,
  ): Promise<PlacedCheckout> {
    try {
      const order = await this.prisma.$transaction((tx) =>
        this.writeCheckoutOrder(tx, write),
      );
      return { order };
    } catch (error) {
      const replay = await this.replayAfterLostRace(ctx, error);
      if (replay) return { replay };
      throw error;
    }
  }

  /** The race winner's order for a unique violation on the key, else null. */
  private async replayAfterLostRace(
    ctx: CheckoutContext,
    error: unknown,
  ): Promise<CheckoutReplay | null> {
    if (!ctx.idempotencyKey || !isUniqueViolation(error)) return null;
    const replay = await this.replayCheckout(ctx);
    if (replay) {
      // The winner holds this phone's slot; this request's goes back.
      ctx.phoneHold.release?.();
      ctx.phoneHold.release = undefined;
    }
    return replay;
  }

  /**
   * Everything a checkout writes, in one transaction: the order with its
   * daily number, its pending delivery row, the coupon redemption, the audit
   * row and the plan's order count.
   */
  private async writeCheckoutOrder(
    tx: Prisma.TransactionClient,
    write: CheckoutWrite,
  ) {
    const daily = await assignDailyNumber(tx, write.businessId);
    const created = await tx.order.create({
      data: onlineOrderData(write, daily),
    });

    // The order's one delivery row, pending, in this transaction
    // (BE-DLV-01, BE-14), with the customer and the fee charged (CUS-16).
    if (write.dto.orderType === 'delivery') {
      await this.delivery.createPending(
        tx,
        pendingDeliveryOf(write, created.id),
      );
    }

    // Record the redemption inside the same transaction so the usage counter
    // and the order commit atomically (money-path invariant).
    if (write.couponResult) {
      await this.couponService.recordRedemption(
        tx,
        redemptionOf(write, created.id),
      );
    }

    await tx.auditLog.create({ data: checkoutAuditLog(write, created.id) });

    // Count it against the plan, last in the transaction (BE-PA-08/20): the
    // limit is checked and the usage row incremented atomically, and a
    // rolled-back order un-counts itself.
    await consumeOrderQuota(tx, write.businessId, { channel: 'online' });

    return created;
  }

  /** After commit: the till, the delivery board, the manager push, the guest email. */
  private announceCheckoutOrder(
    businessId: BusinessId,
    order: Prisma.OrderGetPayload<object>,
    dto: OnlineOrderCheckoutDto,
  ): void {
    // Emit WebSocket event so POS sees the order immediately
    this.orderGateway.emitOrderCreated(businessId, order);
    // BE-DLV-02: the delivery board hears its new pending ticket.
    if (dto.orderType === 'delivery') {
      emitDeliveryUpdated(this.events, businessId, {
        deliveryId: null,
        orderId: order.id,
        status: 'pending',
        reason: 'created',
      });
    }
    // Push E2 (an online order needs a manager); after commit, never throws.
    if (order.status === 'pending_approval') {
      emitOrderAwaitingApproval(this.events, businessId, order.id);
    }
    // CX10: the guest's "order sent" email with the receipt link (after
    // commit, never throws; the listener queues it, the worker checks the
    // guest's switches and verified email).
    emitGuestOrderPlaced(this.events, businessId, order.id);
  }

  /**
   * The checkout response for an order an earlier request placed with this
   * idempotency key, rebuilt from the stored order, or null. A key reused
   * with a different body is a 409 (`IDEMPOTENCY_KEY_REUSED`).
   */
  private async findCheckoutReplay(
    businessId: BusinessId,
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
    return {
      ...checkoutResponse(
        order,
        // The column the track routes resolve; the JSON copy only for an
        // order placed before the column existed and not yet backfilled.
        (order.trackingToken ?? info.trackingToken) as string,
        estimatedPrepTime,
        storedCouponSummary(order.discountsApplied),
      ),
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
    const { restaurant, access, onlineConfig } = await this.loadOnlineStore(
      slug,
      DELIVERY_CHECK_BUSINESS_SELECT,
    );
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
      charge = await this.delivery.resolveCharge(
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
    const eta = this.delivery.etaWindow(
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
    const { restaurant, access, onlineConfig } = await this.loadOnlineStore(
      slug,
      QUOTE_BUSINESS_SELECT,
    );
    // Pricing v3 §3.1: no price for an order the outlet can't take (the
    // same rule as checkout; nothing the client sends changes it).
    assertBusinessFeatureGranted(access, 'online-ordering');
    const deliveryRules = deliverySettingsFrom(onlineConfig);

    const store = this.storeState(restaurant);
    const blockers = openingBlockers(store, onlineConfig, dto);

    const cart = await this.resolveCart(restaurant.id, dto.items);
    const delivery = await this.quoteDelivery(
      { dto, restaurant, deliveryRules, subtotal: cart.subtotal },
      blockers,
    );
    const minBlock = belowMinimumBlocker(
      onlineConfig.minOrderAmount,
      cart.subtotal,
    );
    if (minBlock) blockers.push(minBlock);

    const { couponResult, coupon } = await this.quoteCoupon({
      businessId: restaurant.id,
      dto,
      onlineConfig,
      endCustomer,
      subtotal: cart.subtotal,
    });
    const priced = await this.priceOnlineCart({
      restaurant,
      orderItems: cart.orderItems,
      menuItemMap: cart.menuItemMap,
      delivery,
      couponResult,
      freeAbove: deliveryRules.freeAbove,
    });

    const cod = await this.quoteCod({
      businessId: restaurant.id,
      dto,
      deliveryRules,
      endCustomer,
      signInRequired: onlineConfig.authEnabled === true,
      total: priced.pricing.total,
    });

    return {
      currency: restaurant.currency || 'INR',
      orderType: dto.orderType,
      lines: quoteLines(cart.orderItems),
      pricing: priced.pricing,
      coupon,
      delivery: this.quoteDeliveryAnswer(delivery, couponResult, priced, {
        deliveryRules,
        prepMinutes: onlineConfig.estimatedPrepTime,
      }),
      cod,
      minOrderAmount: onlineConfig.minOrderAmount,
      store: storeAnswer(store),
      blockers,
      canPlace: blockers.length === 0,
    };
  }

  /**
   * CX5 (plan §4.12): whether "pay on delivery / pickup" is open for this
   * cart, so the page can explain before Place. A guest's first-order
   * status is only known from the phone at checkout.
   */
  private async quoteCod(q: {
    businessId: BusinessId;
    dto: OnlineQuoteDto;
    deliveryRules: DeliverySettings;
    endCustomer: Record<string, unknown> | undefined;
    signInRequired: boolean;
    total: number;
  }) {
    const { dto, deliveryRules } = q;
    const isDelivery = dto.orderType === 'delivery';
    const codBlocked = codRefusal(deliveryRules, {
      orderType: dto.orderType,
      total: q.total,
      verifiedPhone: hasVerifiedPhone(q.endCustomer, null),
      isFirstOrder:
        isDelivery && deliveryRules.firstOrderPrepaid
          ? await this.isFirstCheckoutOrder(q, { settledOnly: true })
          : undefined,
    });
    return {
      available: codBlocked === null,
      reason: codBlocked ? COD_REFUSAL_CODES[codBlocked] : null,
      codCap: isDelivery ? deliveryRules.codCap : null,
    };
  }

  /**
   * CH-1b: "has this guest ordered here before?" on the record the checkout
   * will key on, so the quote, the coupon preview and the checkout agree.
   * Checkout counts the per-business guest record found by phone: the
   * identity's own phone (`checkoutIdentity`, then the linker's lookup),
   * else the typed one. Before checkout there is no typed phone, so this
   * reads (never writes) the identity's record by its phone; a guest, an
   * unverified account with sign-in off or an account without a phone is
   * undefined ("checked at place"). No record yet is a first order.
   * `settledOnly` is the COD first-order-prepaid count, else the
   * firstOrderOnly coupon count (`customerOrdersWhere`, the same rows
   * checkout and CouponService.recordRedemption count).
   */
  private async isFirstCheckoutOrder(
    q: {
      businessId: BusinessId;
      endCustomer: Record<string, unknown> | undefined;
      signInRequired: boolean;
    },
    opts: { settledOnly?: boolean } = {},
  ): Promise<boolean | undefined> {
    const identity = checkoutIdentity(q.endCustomer, q.signInRequired);
    const phone = resolveCustomerPhone(
      typeof identity?.phoneNumber === 'string' ? identity.phoneNumber : null,
    );
    if (!phone) return undefined;
    const record = await this.prisma.customer.findFirst({
      where: {
        businessId: q.businessId,
        ...customerPhoneWhere(phone),
        status: { in: ['active', 'inactive'] },
      },
      select: { id: true },
    });
    if (!record) return true;
    const earlier = await this.prisma.order.count({
      where: customerOrdersWhere(q.businessId, record.id, opts),
    });
    return earlier === 0;
  }

  /** The quote's delivery line with its first arrival window, or null. */
  private quoteDeliveryAnswer(
    delivery: DeliveryCharge | null,
    couponResult: CouponResult | null,
    priced: Pick<OnlineCartPrice, 'pricing' | 'freeDeliveryApplied'>,
    context: { deliveryRules: DeliverySettings; prepMinutes: number },
  ) {
    if (!delivery) return null;
    const eta = delivery.estimatedMinutes
      ? this.delivery.etaWindow(
          new Date(),
          context.prepMinutes,
          delivery.estimatedMinutes,
        )
      : null;
    return quoteDeliveryLine(delivery, couponResult, priced, {
      deliveryRules: context.deliveryRules,
      eta,
    });
  }

  /**
   * The quote's delivery charge. Outside the owner's delivery hours or an
   * unservable pin is a blocker, not a failure. Below the zone minimum the
   * pin is fine, so the fee is still known and belongs in the quote.
   */
  private async quoteDelivery(
    q: {
      dto: OnlineQuoteDto;
      restaurant: OnlineStoreBusiness;
      deliveryRules: DeliverySettings;
      subtotal: number;
    },
    blockers: OrderBlocker[],
  ): Promise<DeliveryCharge | null> {
    if (q.dto.orderType !== 'delivery') return null;
    const { restaurant } = q;
    // CX5: outside the owner's delivery hours.
    const closed = deliveryClosedBlocker(q.deliveryRules, restaurant.timezone);
    if (closed) blockers.push(closed);
    try {
      return await this.delivery.resolveCharge(
        this.prisma,
        restaurant.id,
        q.dto.deliveryLocation,
        roundMoney(q.subtotal),
        restaurant.address,
      );
    } catch (error) {
      const blocker = deliveryBlockerFrom(error);
      if (!blocker) throw error;
      blockers.push(blocker);
      if (blocker.code !== 'DELIVERY_BELOW_MINIMUM') return null;
      return this.delivery.resolveCharge(
        this.prisma,
        restaurant.id,
        q.dto.deliveryLocation,
        null,
        restaurant.address,
      );
    }
  }

  /**
   * The quote's coupon: applied, or refused as a line (the rest is priced
   * without it). Keyed on the same identity the checkout will use (QA-6).
   */
  private async quoteCoupon(q: {
    businessId: BusinessId;
    dto: OnlineQuoteDto;
    onlineConfig: OnlineOrderingConfig;
    endCustomer: Record<string, unknown> | undefined;
    subtotal: number;
  }): Promise<{
    couponResult: CouponResult | null;
    coupon: QuoteCoupon | null;
  }> {
    const { dto, endCustomer } = q;
    if (!dto.couponCode?.trim()) return { couponResult: null, coupon: null };
    const signInRequired = q.onlineConfig.authEnabled === true;
    const { endCustomerId, accountUnverified } = couponIdentity(
      endCustomer,
      signInRequired,
    );
    try {
      const couponResult = await this.couponService.validateAndCompute(
        q.businessId,
        dto.couponCode,
        {
          subtotal: q.subtotal,
          orderType: dto.orderType,
          endCustomerId,
          isFirstOrder: await this.isFirstCheckoutOrder({
            businessId: q.businessId,
            endCustomer,
            signInRequired,
          }),
          accountUnverified,
        },
      );
      return {
        couponResult,
        coupon: appliedQuoteCoupon(couponResult, endCustomerId),
      };
    } catch (error) {
      if (!isCouponRefusal(error)) throw error;
      return {
        couponResult: null,
        coupon: refusedQuoteCoupon(dto.couponCode, error),
      };
    }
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
    const signInRequired =
      settings.ordering?.onlineOrdering?.authEnabled === true;
    const identity = checkoutIdentity(endCustomer, signInRequired);
    const endCustomerId = identity?.id as string | undefined;
    // CH-1b: prior orders on the record the checkout keys on (by phone).
    const isFirstOrder = await this.isFirstCheckoutOrder({
      businessId: restaurant.id,
      endCustomer,
      signInRequired,
    });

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
    businessId: BusinessId,
  ): Promise<OnlineOrderingConfig & { version: number }> {
    const restaurant = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    const config = await this.withResolvedPaymentMethods(
      businessId,
      settings,
      this.getOnlineOrderingConfig(settings),
    );
    return {
      ...config,
      // CX5: the delivery rules with their defaults filled in.
      delivery: deliverySettingsFrom(config),
      version: settingsVersionOf(settings, 'onlineOrdering'),
    };
  }

  /**
   * CQ-15: methods the owner never saved are shown as they would be saved:
   * cash, plus `online` only when payments are ready. Saved methods are
   * returned as saved (a broken gateway is warned about, not dropped).
   */
  private async withResolvedPaymentMethods(
    businessId: BusinessId,
    settings: unknown,
    config: OnlineOrderingConfig,
  ): Promise<OnlineOrderingConfig> {
    if (hasSavedPaymentMethods(settings)) return config;
    const readiness =
      await this.paymentCredentialsService.getReadiness(businessId);
    return {
      ...config,
      acceptedPaymentMethods: defaultOnlinePaymentMethods(readiness.ready),
    };
  }

  async updateOnlineOrderingSettings(
    businessId: BusinessId,
    input: UpdateOnlineOrderingSettingsDto,
    userId: UserId,
  ): Promise<OnlineOrderingConfig & { version: number }> {
    const { expectedVersion, ...dto } = input;
    assertPhoneVerificationOff(dto);
    const readiness = saveNeedsGatewayReadiness(dto)
      ? await this.paymentCredentialsService.getReadiness(businessId)
      : null;
    // Read-modify-write under the business row lock (business-settings.util):
    // the QR ordering screen writes the same `ordering` key.
    return this.prisma
      .$transaction((tx) =>
        this.saveOnlineOrderingSettings(tx, {
          businessId,
          userId,
          dto,
          expectedVersion,
          readiness,
        }),
      )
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

  /** The settings save inside its transaction: check, merge, write, audit. */
  private async saveOnlineOrderingSettings(
    tx: Prisma.TransactionClient,
    save: {
      businessId: BusinessId;
      userId: UserId;
      dto: OnlineOrderingSettingsPatch;
      expectedVersion: number | undefined;
      readiness: GatewayReadiness | null;
    },
  ): Promise<OnlineOrderingConfig & { version: number }> {
    const { businessId, dto } = save;
    const existingSettings = await readSettingsForUpdate(tx, businessId);
    assertSettingsVersion(
      existingSettings,
      'onlineOrdering',
      save.expectedVersion,
    );
    // What the owner saved, not the defaults (CQ-15: unsaved payment methods
    // are resolved from readiness in `nextOnlineOrderingConfig`).
    const storedOnline = ((
      existingSettings?.ordering as Partial<OrderingSettings> | undefined
    )?.onlineOrdering ?? {}) as Partial<OnlineOrderingConfig>;
    // CQ-15: unsaved methods default to cash, plus `online` when this save
    // read a ready gateway (an unrelated save never reads it: cash only).
    const newOnlineConfig = nextOnlineOrderingConfig(
      storedOnline,
      dto,
      save.readiness?.ready === true,
    );
    assertOnlineOrderingConfig(newOnlineConfig, save.readiness);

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
        userId: save.userId,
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
  }
}

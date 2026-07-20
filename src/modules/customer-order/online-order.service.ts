import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OrderGateway } from 'src/modules/order/order.gateway';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { DodoService } from 'src/modules/subscription/dodo/dodo.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { DeliveryZoneService } from 'src/modules/delivery/delivery-zone.service';
import { PaymentCredentialsService } from 'src/modules/payment-credentials';
import { StripeGateway } from 'src/modules/payment/gateways/stripe.gateway';
import { RazorpayService } from 'src/modules/payment';
import { calculateTaxForOrder } from 'src/modules/tax/utils/tax-calculator';
import { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { generateOrderNumber, normalizePhone, phoneKey } from 'src/lib/common';
import { buildEncryptedCustomerPii, customerPhoneIndex } from 'src/lib/crypto';
import type { OrderingSettings, OnlineOrderingConfig } from './interfaces';
import {
  DEFAULT_ORDERING_SETTINGS,
  DEFAULT_ONLINE_ORDERING_CONFIG,
} from './interfaces';
import type {
  OnlineOrderCheckoutDto,
  UpdateOnlineOrderingSettingsDto,
} from './dto';
import type {
  OrderItem,
  OrderPricing,
  OrderTimestamps,
  OrderAuditEntry,
} from 'src/modules/order/interfaces';
import type { TaxBreakdown } from 'src/modules/tax/interfaces';
import {
  CustomerLinkerService,
  type EndCustomerSummary,
} from 'src/modules/customer-auth';
import { CouponService, type CouponResult } from 'src/modules/coupon';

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
  ) {}

  // ==================== Helpers ====================

  private getOnlineOrderingConfig(
    settings: Record<string, unknown>,
  ): OnlineOrderingConfig {
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };
    return {
      ...DEFAULT_ONLINE_ORDERING_CONFIG,
      ...(ordering.onlineOrdering || {}),
    };
  }

  private validateModifierPrices(
    submitted: any,
    actual: any,
    itemName: string,
  ): void {
    if (submitted.size && actual.sizes) {
      const actualSize = actual.sizes.find(
        (s: any) =>
          s.id === submitted.size.id || s.name === submitted.size.name,
      );
      if (
        actualSize &&
        Math.abs(actualSize.price - submitted.size.price) > 0.01
      ) {
        throw new BadRequestException(
          `Size price for "${itemName}" has changed. Please refresh.`,
        );
      }
    }
    if (submitted.spiceLevel && actual.spiceLevels) {
      const actualSpice = actual.spiceLevels.find(
        (s: any) =>
          s.id === submitted.spiceLevel.id ||
          s.name === submitted.spiceLevel.name,
      );
      if (
        actualSpice &&
        Math.abs(actualSpice.price - submitted.spiceLevel.price) > 0.01
      ) {
        throw new BadRequestException(
          `Spice level price for "${itemName}" has changed. Please refresh.`,
        );
      }
    }
    if (submitted.addOns && actual.addOns) {
      for (const submittedAddOn of submitted.addOns) {
        const actualAddOn = actual.addOns.find(
          (a: any) =>
            a.id === submittedAddOn.id || a.name === submittedAddOn.name,
        );
        if (
          actualAddOn &&
          Math.abs(actualAddOn.price - submittedAddOn.price) > 0.01
        ) {
          throw new BadRequestException(
            `Add-on "${submittedAddOn.name}" price for "${itemName}" has changed. Please refresh.`,
          );
        }
      }
    }
  }

  private calculateItemTotal(item: {
    basePrice: number;
    quantity: number;
    modifiers?: any;
  }): number {
    let total = item.basePrice * item.quantity;

    if (item.modifiers) {
      if (item.modifiers.size) {
        total += item.modifiers.size.price * item.quantity;
      }
      if (item.modifiers.spiceLevel) {
        total += item.modifiers.spiceLevel.price * item.quantity;
      }
      if (item.modifiers.addOns) {
        for (const addOn of item.modifiers.addOns) {
          total += addOn.price * item.quantity;
        }
      }
    }

    return total;
  }

  private calculatePricing(
    items: OrderItem[],
    taxRate: number = 0,
    taxBreakdown?: TaxBreakdown,
    discountAmount: number = 0,
  ): OrderPricing {
    const subtotal = items.reduce((sum, item) => sum + item.totalPrice, 0);
    const taxAmount = taxBreakdown
      ? taxBreakdown.totalTax
      : (subtotal * taxRate) / 100;
    const effectiveRate =
      taxBreakdown && subtotal > 0
        ? Math.round((taxAmount / subtotal) * 10000) / 100
        : taxRate;

    // Coupon discount applies to the subtotal (post-tax total is reduced by the
    // same amount). Clamp so the total never goes negative.
    const discount = Math.min(
      Math.max(discountAmount, 0),
      subtotal + taxAmount,
    );
    const total = subtotal + taxAmount - discount;

    return {
      subtotal,
      taxRate: effectiveRate,
      taxAmount,
      ...(discount > 0 && { discountType: 'fixed' as const }),
      discountAmount: discount,
      total,
      ...(taxBreakdown && { taxBreakdown }),
    };
  }

  // ==================== Public Endpoints ====================

  async getOnlineMenu(slug: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true, settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    const onlineConfig = this.getOnlineOrderingConfig(settings);

    if (!onlineConfig.enabled) {
      throw new BadRequestException(
        'Online ordering is not enabled for this business',
      );
    }

    const menuData = await this.prisma.menuItem.findFirst({
      where: { restaurantId: restaurant.id },
      select: { categories: true },
    });

    if (!menuData) {
      return { categories: [] };
    }

    const data = menuData.categories as unknown as {
      categories: any[];
      items: any[];
    };
    const cats = data?.categories || [];
    const items = (data?.items || []).filter(
      (item: any) => item.isAvailable !== false,
    );

    // Per-item rating aggregates (avg + count), keyed by menu-item id.
    const ratingRows = await this.prisma.menuItemReview.groupBy({
      by: ['menuItemId'],
      where: { restaurantId: restaurant.id },
      _avg: { rating: true },
      _count: { rating: true },
    });
    const ratingMap = new Map(
      ratingRows.map((r) => [
        r.menuItemId,
        {
          avgRating:
            r._avg.rating != null ? Math.round(r._avg.rating * 10) / 10 : null,
          reviewCount: r._count.rating,
        },
      ]),
    );

    const categories = cats
      .filter((cat: any) => cat.isActive !== false)
      .map((cat: any) => ({
        id: cat.id,
        name: cat.name,
        description: cat.description,
        image: cat.image,
        items: items
          .filter((item: any) => item.categoryId === cat.id)
          .map((item: any) => ({
            id: item.id,
            name: item.name,
            description: item.description,
            price: item.price,
            image: item.image,
            isVeg: item.isVeg,
            modifiers: item.modifiers || null,
            tags: item.tags || [],
            ...(ratingMap.get(item.id) ?? { avgRating: null, reviewCount: 0 }),
          })),
      }))
      .filter((cat: any) => cat.items.length > 0);

    return { categories };
  }

  async getOnlineConfig(slug: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        slug: true,
        type: true,
        logo: true,
        description: true,
        settings: true,
      },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    const onlineConfig = this.getOnlineOrderingConfig(settings);

    if (!onlineConfig.enabled) {
      throw new BadRequestException(
        'Online ordering is not enabled for this business',
      );
    }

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

    const currency = (settings?.currency as string) || 'INR';
    const businessHours = (settings?.businessHours as any) || null;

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

    return {
      business: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
        type: restaurant.type,
        logo: restaurant.logo,
        description: restaurant.description,
        currency,
      },
      onlineOrdering: {
        enabled: onlineConfig.enabled,
        acceptsDelivery: onlineConfig.acceptsDelivery,
        acceptsTakeaway: onlineConfig.acceptsTakeaway,
        minOrderAmount: onlineConfig.minOrderAmount,
        acceptedPaymentMethods: onlineConfig.acceptedPaymentMethods,
        estimatedPrepTime: onlineConfig.estimatedPrepTime,
        authEnabled: onlineConfig.authEnabled === true,
        requirePhoneVerification:
          onlineConfig.requirePhoneVerification === true,
      },
      deliveryZones,
      businessHours,
      paymentMethods: {
        dodo: this.dodoService.isOrderPaymentConfigured(),
      },
      paymentGateways: {
        stripe: stripeGateway,
        razorpay: razorpayGateway,
        dodo: { enabled: this.dodoService.isOrderPaymentConfigured() },
      },
    };
  }

  // ==================== Online Payment Intent ====================

  async createOnlineStripeIntent(
    slug: string,
    dto: {
      orderId: string;
      amount: number;
      currency: string;
      customerEmail?: string;
    },
  ) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true, settings: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');

    // Verify the order belongs to this business and is still pending
    const order = await this.prisma.order.findFirst({
      where: {
        id: dto.orderId,
        restaurantId: restaurant.id,
        paymentStatus: 'pending',
      },
    });
    if (!order) throw new NotFoundException('Order not found or already paid');

    // Create payment intent via per-business Stripe credentials
    const result = await this.stripeGateway.createPaymentIntentForBusiness(
      restaurant.id,
      {
        amount: Math.round(dto.amount * 100), // convert to cents/paise
        currency: dto.currency,
        orderId: dto.orderId,
        customerEmail: dto.customerEmail,
        metadata: { source: 'online_order', slug },
      },
    );

    return {
      clientSecret: result.clientSecret,
      intentId: result.intentId,
    };
  }

  async createOnlineRazorpayOrder(
    slug: string,
    dto: { orderId: string; amount: number; currency: string },
  ) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true, settings: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');

    // Verify the order belongs to this business and is still pending
    const order = await this.prisma.order.findFirst({
      where: {
        id: dto.orderId,
        restaurantId: restaurant.id,
        paymentStatus: 'pending',
      },
    });
    if (!order) throw new NotFoundException('Order not found or already paid');

    // Verify amount matches order total (anti-tamper)
    const pricing = order.pricing as { total?: number } | null;
    if (Math.abs((pricing?.total || 0) - dto.amount) > 0.01) {
      throw new BadRequestException('Amount mismatch');
    }

    // Create Razorpay order via per-business credentials.
    // RazorpayService.createOrderForBusiness converts to paise internally
    // (amount * 100), so pass the raw currency-unit amount here.
    const rzpOrder = await this.razorpayService.createOrderForBusiness(
      restaurant.id,
      {
        amount: dto.amount,
        currency: dto.currency,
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

  async verifyOnlineRazorpayPayment(
    slug: string,
    dto: {
      orderId: string;
      razorpay_order_id: string;
      razorpay_payment_id: string;
      razorpay_signature: string;
    },
  ) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');

    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, restaurantId: restaurant.id },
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
      throw new BadRequestException('Invalid payment signature');
    }

    // Mark order as paid
    await this.prisma.order.update({
      where: { id: order.id },
      data: {
        paymentStatus: 'paid',
        balanceDue: 0,
      },
    });

    return { verified: true, orderId: order.id };
  }

  // ==================== Checkout ====================

  /**
   * Per-phone cooldown: max 3 orders per phone per 10 minutes.
   * Simple in-memory map (cleared on restart, good enough for single-instance).
   */
  private phoneOrderTimestamps = new Map<string, number[]>();
  private static readonly PHONE_COOLDOWN_WINDOW_MS = 10 * 60 * 1000;
  private static readonly PHONE_COOLDOWN_MAX_ORDERS = 3;

  private checkPhoneCooldown(phone: string, businessId: string): void {
    // Bucket on the canonical number: keyed on the raw string, "3 orders per 10
    // minutes" resets by adding a space or dropping the country code.
    const key = `${businessId}:${phoneKey(phone)}`;
    const now = Date.now();
    const cutoff = now - OnlineOrderService.PHONE_COOLDOWN_WINDOW_MS;

    const timestamps = (this.phoneOrderTimestamps.get(key) || []).filter(
      (t) => t > cutoff,
    );

    if (timestamps.length >= OnlineOrderService.PHONE_COOLDOWN_MAX_ORDERS) {
      throw new BadRequestException(
        'Too many orders from this phone number. Please wait a few minutes.',
      );
    }

    timestamps.push(now);
    this.phoneOrderTimestamps.set(key, timestamps);
  }

  async checkout(
    slug: string,
    dto: OnlineOrderCheckoutDto,
    endCustomer?: Record<string, unknown>,
  ) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true, name: true, settings: true, currency: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    const onlineConfig = this.getOnlineOrderingConfig(settings);

    if (!onlineConfig.enabled) {
      throw new BadRequestException(
        'Online ordering is not enabled for this business',
      );
    }

    // Validate order type
    if (dto.orderType === 'delivery' && !onlineConfig.acceptsDelivery) {
      throw new BadRequestException(
        'Delivery orders are not accepted by this business',
      );
    }
    if (dto.orderType === 'takeaway' && !onlineConfig.acceptsTakeaway) {
      throw new BadRequestException(
        'Takeaway orders are not accepted by this business',
      );
    }

    // Delivery requires an address
    if (dto.orderType === 'delivery' && !dto.deliveryAddress) {
      throw new BadRequestException(
        'Delivery address is required for delivery orders',
      );
    }

    // Validate payment method
    if (!onlineConfig.acceptedPaymentMethods.includes(dto.paymentMethod)) {
      throw new BadRequestException(
        `Payment method "${dto.paymentMethod}" is not accepted. Accepted: ${onlineConfig.acceptedPaymentMethods.join(', ')}`,
      );
    }

    // Per-phone spam protection
    this.checkPhoneCooldown(dto.customerPhone, restaurant.id);

    // Check subscription order limit
    const limitCheck = await this.usageTrackingService.checkOrderLimit(
      restaurant.id,
    );
    if (!limitCheck.allowed) {
      throw new BadRequestException(
        'This business has reached its order limit. Please try again later.',
      );
    }

    // Server-side price validation
    const menuData = await this.prisma.menuItem.findFirst({
      where: { restaurantId: restaurant.id },
      select: { categories: true },
    });
    const menuJson = menuData?.categories as unknown as {
      categories: any[];
      items: any[];
    } | null;
    const allMenuItems: any[] = menuJson?.items || [];

    const menuItemMap = new Map<string, any>();
    for (const mi of allMenuItems) {
      menuItemMap.set(mi.id, mi);
    }

    for (const dtoItem of dto.items) {
      const menuItem = menuItemMap.get(dtoItem.menuItemId);
      if (!menuItem) {
        throw new BadRequestException(
          `Menu item "${dtoItem.name}" is no longer available`,
        );
      }
      if (menuItem.isAvailable === false) {
        throw new BadRequestException(
          `"${menuItem.name}" is currently unavailable`,
        );
      }
      if (Math.abs(menuItem.price - dtoItem.basePrice) > 0.01) {
        this.logger.warn(
          `Price mismatch for ${dtoItem.menuItemId}: client=${dtoItem.basePrice}, actual=${menuItem.price}`,
        );
        throw new BadRequestException(
          `Price for "${menuItem.name}" has changed. Please refresh and try again.`,
        );
      }
      if (dtoItem.modifiers && menuItem.modifiers) {
        this.validateModifierPrices(
          dtoItem.modifiers,
          menuItem.modifiers,
          menuItem.name,
        );
      }
    }

    // Build order items using verified server-side prices
    const orderNumber = generateOrderNumber();
    const now = new Date().toISOString();
    const trackingToken = uuidv4();

    const orderItems: OrderItem[] = dto.items.map((item) => {
      const menuItem = menuItemMap.get(item.menuItemId)!;
      return {
        id: uuidv4(),
        menuItemId: item.menuItemId,
        name: menuItem.name,
        quantity: item.quantity,
        basePrice: menuItem.price,
        totalPrice: this.calculateItemTotal({
          basePrice: menuItem.price,
          quantity: item.quantity,
          modifiers: item.modifiers,
        }),
        modifiers: item.modifiers,
        status: 'pending' as const,
        categoryId: menuItem.categoryId as string | undefined,
      };
    });

    // Validate minimum order amount
    const subtotal = orderItems.reduce((sum, item) => sum + item.totalPrice, 0);
    if (
      onlineConfig.minOrderAmount > 0 &&
      subtotal < onlineConfig.minOrderAmount
    ) {
      throw new BadRequestException(
        `Minimum order amount is ${onlineConfig.minOrderAmount}. Your order total is ${subtotal}.`,
      );
    }

    // Find or create customer by phone; if a verified end-customer session is
    // present, use the linker so loyalty/order history stitches together.
    // Resolved before pricing so coupon eligibility (first-order, per-customer
    // limit) can be evaluated against the persisted customer identity.
    let customer: { id: string };
    if (endCustomer) {
      customer = await this.customerLinker.findOrLinkCustomer({
        restaurantId: restaurant.id,
        endCustomer: endCustomer as unknown as EndCustomerSummary,
        // Google sign-in carries no phone number, so the one typed at checkout
        // is the only identifier available unless OTP verification is on.
        contactPhone: dto.customerPhone,
      });
    } else {
      // Match the encrypted-PII lookup/write contract used everywhere else, so
      // anonymous online orders don't create plaintext, unindexed duplicates.
      // Both branches key off the canonical form, which is what gets written.
      const canonicalPhone =
        normalizePhone(dto.customerPhone) ?? dto.customerPhone;
      const idx = customerPhoneIndex(canonicalPhone);
      const found = idx
        ? await this.prisma.customer.findFirst({
            where: { restaurantId: restaurant.id, phoneIndex: idx },
          })
        : await this.prisma.customer.findUnique({
            where: {
              restaurantId_phone: {
                restaurantId: restaurant.id,
                phone: canonicalPhone,
              },
            },
          });

      if (found) {
        customer = found;
      } else {
        customer = await this.prisma.customer.create({
          data: {
            restaurantId: restaurant.id,
            name: dto.customerName,
            createdBy: 'online_order',
            ...buildEncryptedCustomerPii({
              phone: dto.customerPhone,
              email: dto.customerEmail || null,
            }),
          } as Prisma.CustomerUncheckedCreateInput,
        });
      }
    }

    // Validate + apply a coupon (server-authoritative). Discount is computed
    // from the server-side subtotal — never a client-supplied amount — so it
    // survives the anti-tamper check against the payment amount.
    let couponResult: CouponResult | null = null;
    if (dto.couponCode?.trim()) {
      const priorOrders = await this.prisma.order.count({
        where: { restaurantId: restaurant.id, customerId: customer.id },
      });
      couponResult = await this.couponService.validateAndCompute(
        restaurant.id,
        dto.couponCode,
        {
          subtotal,
          orderType: dto.orderType,
          endCustomerId: endCustomer?.id as string | undefined,
          isFirstOrder: priorOrders === 0,
        },
      );
    }

    // Calculate tax
    let taxBreakdown: TaxBreakdown | undefined;
    try {
      const taxSettings = await this.taxService.getSettings(restaurant.id);
      if (taxSettings.enabled) {
        const taxableItems = orderItems.map((item) => {
          const menuItem = menuItemMap.get(item.menuItemId);
          return {
            id: item.id,
            name: item.name,
            taxCode: menuItem?.taxCode,
            taxCategory: menuItem?.taxCategory,
            customTaxRate: menuItem?.customTaxRate,
            taxableValue: item.totalPrice,
          };
        });
        // Takeaway/delivery of prepared food is still restaurant *service*, so
        // GST place of supply remains the restaurant's own location — always
        // intra-state (CGST+SGST), even for an out-of-state delivery address.
        // Deliberately does not pass a customer region code.
        // See `tax/utils/place-of-supply.ts`.
        taxBreakdown = calculateTaxForOrder(taxableItems, taxSettings);
      }
    } catch (err) {
      this.logger.warn(`Tax calculation skipped: ${err}`);
    }

    const pricing = this.calculatePricing(
      orderItems,
      0,
      taxBreakdown,
      couponResult?.discountAmount ?? 0,
    );

    // Delivery-fee coupons don't touch the subtotal — the online order settles
    // the delivery fee out of band after placement, so we carry a flag the
    // operator honours when confirming the fee.
    const deliveryFeeWaived = couponResult?.freeDelivery === true;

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
          customerName: dto.customerName,
          paymentMethod: dto.paymentMethod,
          ...(dto.deliveryAddress && { deliveryAddress: dto.deliveryAddress }),
          ...(couponResult && {
            couponCode: couponResult.coupon.code,
            discountAmount: couponResult.discountAmount,
            deliveryFeeWaived,
          }),
        },
      },
    ];

    const order = await this.prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
          orderNumber,
          restaurantId: restaurant.id,
          currency: restaurant.currency,
          customerId: customer.id,
          tableId: null,
          tableNumber: null,
          staffId: null,
          staffName: null,
          orderSource: 'online',
          orderType: dto.orderType,
          orderChannel: 'online',
          deliveryAddress: dto.deliveryAddress || null,
          deliveryNotes: dto.deliveryNotes || null,
          customerInfo: {
            name: dto.customerName,
            phone: dto.customerPhone,
            email: dto.customerEmail || null,
            trackingToken,
            paymentMethod: dto.paymentMethod,
          } as object,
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

      // Record the redemption inside the same transaction so the usage counter
      // and the order commit atomically (money-path invariant).
      if (couponResult) {
        await this.couponService.recordRedemption(tx, {
          couponId: couponResult.coupon.id,
          restaurantId: restaurant.id,
          endCustomerId: (endCustomer?.id as string | undefined) ?? null,
          orderId: created.id,
          discountAmount: couponResult.discountAmount,
        });
      }

      await tx.auditLog.create({
        data: {
          restaurantId: restaurant.id,
          userId: null,
          action: 'order.create',
          resource: 'order',
          resourceId: created.id,
          details: {
            orderNumber,
            orderSource: 'online',
            orderChannel: 'online',
            orderType: dto.orderType,
            customerName: dto.customerName,
            total: pricing.total,
          } as object,
        },
      });

      return created;
    });

    // Increment order usage
    await this.usageTrackingService.incrementOrderUsage(restaurant.id);

    // Emit WebSocket event so POS sees the order immediately
    this.orderGateway.emitOrderCreated(restaurant.id, order);

    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        items: order.items,
        pricing: order.pricing,
        discountsApplied: order.discountsApplied,
        orderType: order.orderType,
        orderChannel: order.orderChannel,
        deliveryAddress: order.deliveryAddress,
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
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!restaurant) throw new NotFoundException('Business not found');

    let isFirstOrder: boolean | undefined;
    const endCustomerId = endCustomer?.id as string | undefined;
    if (endCustomerId) {
      // Prior orders are keyed on the per-restaurant Customer, linked from the
      // end-customer's verified phone. Fall back to "unknown" if unlinked.
      const linked = await this.prisma.customer.findFirst({
        where: { restaurantId: restaurant.id, endCustomerId },
        select: { id: true },
      });
      if (linked) {
        const priorOrders = await this.prisma.order.count({
          where: { restaurantId: restaurant.id, customerId: linked.id },
        });
        isFirstOrder = priorOrders === 0;
      } else {
        isFirstOrder = true;
      }
    }

    const result = await this.couponService.validateAndCompute(
      restaurant.id,
      input.code,
      {
        subtotal: input.subtotal,
        orderType: input.orderType,
        endCustomerId,
        isFirstOrder,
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
  ): Promise<OnlineOrderingConfig> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return this.getOnlineOrderingConfig(settings);
  }

  async updateOnlineOrderingSettings(
    businessId: string,
    dto: UpdateOnlineOrderingSettingsDto,
    userId: string,
  ): Promise<OnlineOrderingConfig> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const existingSettings = restaurant.settings as Record<string, unknown>;
    const existingOrdering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(existingSettings?.ordering as Partial<OrderingSettings>),
    };

    const newOnlineConfig: OnlineOrderingConfig = {
      ...DEFAULT_ONLINE_ORDERING_CONFIG,
      ...(existingOrdering.onlineOrdering || {}),
      ...dto,
    };

    const newOrdering = {
      ...existingOrdering,
      onlineOrdering: newOnlineConfig,
    };

    await this.prisma.$transaction(async (tx) => {
      await tx.restaurant.update({
        where: { id: businessId },
        data: {
          settings: {
            ...existingSettings,
            ordering: newOrdering,
          } as object,
        },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId,
          action: 'online_ordering.settings_updated',
          resource: 'ordering',
          details: { changes: dto } as object,
        },
      });
    });

    return newOnlineConfig;
  }
}

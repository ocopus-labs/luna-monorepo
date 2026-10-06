import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { OrderGateway } from 'src/modules/order/order.gateway';
import { QrService } from 'src/modules/qr/qr.service';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { DodoService } from 'src/modules/subscription/dodo/dodo.service';
import { TaxService } from 'src/modules/tax/tax.service';
import {
  businessPricingSettings,
  lineTaxInfo,
  priceOrder,
  toPricingLines,
  type TaxContext,
} from 'src/modules/tax/utils/order-pricing';
import type { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import type { OrderingSettings } from './interfaces';
import { DEFAULT_ORDERING_SETTINGS } from './interfaces';
import type { CustomerPlaceOrderDto, UpdateOrderingSettingsDto } from './dto';
import type {
  OrderItem,
  OrderPricing,
  OrderTimestamps,
  OrderAuditEntry,
} from 'src/modules/order/interfaces';
import {
  assertBusinessPubliclyUsable,
  assertSameRequest,
  generateOrderNumber,
  generatePaymentNumber,
  idempotencyKeyReused,
  isUniqueViolation,
  normalizePhone,
  requestFingerprint,
} from 'src/lib/common';
import { buildEncryptedCustomerPii, customerPhoneIndex } from 'src/lib/crypto';
import {
  closedSelfReportIdempotencyKey,
  selfReportIdempotencyKey,
} from 'src/lib/payments';

/**
 * Methods a customer may self-report. Cash is paid at the counter and recorded
 * by staff; gateway methods (razorpay/stripe) are verified via their own flows.
 */
const SELF_REPORT_METHODS: readonly string[] = [
  'upi',
  'card',
  'net_banking',
  'wallet',
];

@Injectable()
export class CustomerOrderService {
  private readonly logger = new Logger(CustomerOrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderGateway: OrderGateway,
    private readonly qrService: QrService,
    private readonly usageTrackingService: UsageTrackingService,
    private readonly dodoService: DodoService,
    private readonly taxService: TaxService,
  ) {}

  private validateModifierPrices(
    submitted: any,
    actual: any,
    itemName: string,
  ): void {
    // Validate size price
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
    // Validate spice level price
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
    // Validate add-on prices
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

  async getOrderingSettings(businessId: string): Promise<OrderingSettings> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const settings = restaurant.settings as Record<string, unknown>;
    return {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };
  }

  async updateOrderingSettings(
    businessId: string,
    dto: UpdateOrderingSettingsDto,
    userId: string,
  ): Promise<OrderingSettings> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { settings: true },
    });

    if (!restaurant) {
      throw new NotFoundException('Business not found');
    }

    const existingSettings = restaurant.settings as Record<string, unknown>;
    const currentOrdering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(existingSettings?.ordering as Partial<OrderingSettings>),
    };

    const newOrdering: OrderingSettings = {
      ...currentOrdering,
      ...dto,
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
          action: 'ordering.settings_updated',
          resource: 'ordering',
          details: { changes: dto } as object,
        },
      });
    });

    return newOrdering;
  }

  async getPublicBusinessInfo(slug: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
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
      },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };

    if (!ordering.selfOrderEnabled) {
      throw new BadRequestException(
        'Self-ordering is not enabled for this business',
      );
    }

    // Extract only the currency from settings for public display
    const currency = (settings?.currency as string) || 'INR';

    return {
      business: {
        id: restaurant.id,
        name: restaurant.name,
        slug: restaurant.slug,
        type: restaurant.type,
        logo: restaurant.logo,
        description: restaurant.description,
        currency,
        ordering: {
          requirePrepayment: ordering.requirePrepayment,
        },
        paymentMethods: {
          dodo: this.dodoService.isOrderPaymentConfigured(),
        },
      },
    };
  }

  async getPublicMenu(slug: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { status: true, id: true, settings: true },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };

    if (!ordering.selfOrderEnabled) {
      throw new BadRequestException(
        'Self-ordering is not enabled for this business',
      );
    }

    const menuData = await this.prisma.menuItem.findFirst({
      where: { restaurantId: restaurant.id },
      select: { categories: true },
    });

    if (!menuData) {
      return { categories: [] };
    }

    // menuData.categories is { categories: MenuCategory[], items: MenuItem[] }
    // Items are flat with categoryId, NOT nested inside categories
    const data = menuData.categories as unknown as {
      categories: any[];
      items: any[];
    };
    const cats = data?.categories || [];
    const items = (data?.items || []).filter(
      (item: any) => item.isAvailable !== false,
    );

    const categories = cats
      .filter((cat: any) => cat.isActive !== false)
      .map((cat: any) => ({
        id: cat.id,
        name: cat.name,
        description: cat.description,
        image: cat.image,
        items: items.filter((item: any) => item.categoryId === cat.id),
      }))
      .filter((cat: any) => cat.items.length > 0);

    return { categories };
  }

  /**
   * Per-phone cooldown: max 3 orders per phone per 10 minutes.
   * Simple in-memory map (cleared on restart, good enough for single-instance).
   */
  private phoneOrderTimestamps = new Map<string, number[]>();
  private static readonly PHONE_COOLDOWN_WINDOW_MS = 10 * 60 * 1000; // 10 min
  private static readonly PHONE_COOLDOWN_MAX_ORDERS = 3;

  private checkPhoneCooldown(phone: string, businessId: string): void {
    const key = `${businessId}:${phone}`;
    const now = Date.now();
    const cutoff = now - CustomerOrderService.PHONE_COOLDOWN_WINDOW_MS;

    const timestamps = (this.phoneOrderTimestamps.get(key) || []).filter(
      (t) => t > cutoff,
    );

    if (timestamps.length >= CustomerOrderService.PHONE_COOLDOWN_MAX_ORDERS) {
      throw new BadRequestException(
        'Too many orders from this phone number. Please wait a few minutes.',
      );
    }

    timestamps.push(now);
    this.phoneOrderTimestamps.set(key, timestamps);
  }

  async placeCustomerOrder(slug: string, dto: CustomerPlaceOrderDto) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        status: true,
        id: true,
        name: true,
        settings: true,
        currency: true,
      },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const settings = restaurant.settings as Record<string, unknown>;
    const ordering = {
      ...DEFAULT_ORDERING_SETTINGS,
      ...(settings?.ordering as Partial<OrderingSettings>),
    };

    if (!ordering.selfOrderEnabled) {
      throw new BadRequestException(
        'Self-ordering is not enabled for this business',
      );
    }

    // Idempotent retry (BE-01), before the per-phone cooldown that the first
    // attempt armed.
    const idempotencyKey = dto.idempotencyKey;
    const fingerprint = idempotencyKey ? requestFingerprint(dto) : null;
    if (idempotencyKey) {
      const replay = await this.findQrOrderReplay(
        restaurant.id,
        idempotencyKey,
        fingerprint!,
      );
      if (replay) return replay;
    }

    // Per-phone spam protection
    this.checkPhoneCooldown(dto.customerPhone, restaurant.id);

    // Validate table exists
    const table = await this.prisma.table.findUnique({
      where: {
        restaurantId_tableNumber: {
          restaurantId: restaurant.id,
          tableNumber: dto.tableNumber,
        },
      },
    });

    if (!table) {
      throw new NotFoundException(`Table ${dto.tableNumber} not found`);
    }

    // Check subscription order limit
    const limitCheck = await this.usageTrackingService.checkOrderLimit(
      restaurant.id,
    );
    if (!limitCheck.allowed) {
      throw new BadRequestException(
        'This business has reached its order limit. Please try again later.',
      );
    }

    // ── Server-side price validation ──
    // Load actual menu to verify prices — never trust the client
    const menuData = await this.prisma.menuItem.findFirst({
      where: { restaurantId: restaurant.id },
      select: { categories: true },
    });
    const menuJson = menuData?.categories as unknown as {
      categories: any[];
      items: any[];
    } | null;
    const allMenuItems: any[] = menuJson?.items || [];

    // Build a lookup map: menuItemId → menu item
    const menuItemMap = new Map<string, any>();
    for (const mi of allMenuItems) {
      menuItemMap.set(mi.id, mi);
    }

    // Validate each item's price against the actual menu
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
      // Verify base price matches (allow tiny floating-point tolerance)
      if (Math.abs(menuItem.price - dtoItem.basePrice) > 0.01) {
        this.logger.warn(
          `Price mismatch for ${dtoItem.menuItemId}: client=${dtoItem.basePrice}, actual=${menuItem.price}`,
        );
        throw new BadRequestException(
          `Price for "${menuItem.name}" has changed. Please refresh and try again.`,
        );
      }
      // Validate modifier prices if present
      if (dtoItem.modifiers && menuItem.modifiers) {
        this.validateModifierPrices(
          dtoItem.modifiers,
          menuItem.modifiers,
          menuItem.name,
        );
      }
    }

    // Find or create the per-restaurant Customer by phone. Same encrypted-PII
    // contract as every other writer (CUS-09): phone is AES-256-GCM encrypted
    // with a random IV, so equality lookups go through the blind index, and
    // new rows are written with buildEncryptedCustomerPii (ciphertext +
    // phoneIndex). Both branches key off the canonical phone.
    const canonicalPhone =
      normalizePhone(dto.customerPhone) ?? dto.customerPhone;
    const phoneIdx = customerPhoneIndex(canonicalPhone);
    let customer = phoneIdx
      ? await this.prisma.customer.findFirst({
          where: { restaurantId: restaurant.id, phoneIndex: phoneIdx },
        })
      : await this.prisma.customer.findUnique({
          where: {
            restaurantId_phone: {
              restaurantId: restaurant.id,
              phone: canonicalPhone,
            },
          },
        });

    if (!customer) {
      customer = await this.prisma.customer.create({
        data: {
          restaurantId: restaurant.id,
          name: dto.customerName,
          createdBy: 'customer_self_order',
          ...buildEncryptedCustomerPii({ phone: dto.customerPhone }),
        } as Prisma.CustomerUncheckedCreateInput,
      });
    }

    // Build order items using VERIFIED prices from menu
    const orderNumber = generateOrderNumber();
    const now = new Date().toISOString();
    const trackingToken = uuidv4();

    const orderItems: OrderItem[] = dto.items.map((item) => {
      const menuItem = menuItemMap.get(item.menuItemId)!;
      return {
        id: uuidv4(),
        menuItemId: item.menuItemId,
        name: menuItem.name, // Use server name, not client-provided
        quantity: item.quantity,
        basePrice: menuItem.price, // Use server price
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

    // Per-line tax rate (the item's own rate under a tax regime), then one
    // pricing pass: discount → service charge → tax on the discounted value,
    // shared with POS (tax/utils/order-pricing.ts). Prepared food is restaurant
    // *service*, so the place of supply is the restaurant's own location
    // (intra-state CGST+SGST) — no customer region is passed.
    let taxContext: TaxContext = { mode: 'flat' };
    let regimeDefaultRate = 0;
    const flatRate = businessPricingSettings(restaurant.settings).taxRate;
    try {
      const taxSettings = await this.taxService.getSettings(restaurant.id);
      if (taxSettings.enabled) {
        taxContext = {
          mode: 'regime',
          regime: taxSettings.regime,
          regionCode: taxSettings.regionCode,
        };
        regimeDefaultRate = taxSettings.defaultTaxRate;
      }
    } catch (err) {
      this.logger.warn(`Tax calculation skipped: ${err}`);
    }
    for (const item of orderItems) {
      // Same rate source as POS: the regime when set, else settings.taxRate.
      const info = lineTaxInfo(taxContext, menuItemMap.get(item.menuItemId), {
        regimeDefaultRate,
        flatRate,
      });
      item.taxRate = info.taxRate;
      if (info.taxCode) item.taxCode = info.taxCode;
    }

    const pricing: OrderPricing = priceOrder({
      lines: toPricingLines(orderItems),
      tax: taxContext,
    });

    const timestamps: OrderTimestamps = { placedAt: now };
    const auditTrail: OrderAuditEntry[] = [
      {
        action: 'order.create',
        performedBy: 'customer',
        performedAt: now,
        details: {
          orderType: 'dine_in',
          orderSource: 'customer_qr',
          itemCount: orderItems.length,
          customerName: dto.customerName,
        },
      },
    ];

    let order: Prisma.OrderGetPayload<{ include: { table: true } }>;
    try {
      order = await this.prisma.$transaction(async (tx) => {
        const created = await tx.order.create({
          data: {
            orderNumber,
            restaurantId: restaurant.id,
            currency: restaurant.currency,
            idempotencyKey: idempotencyKey ?? null,
            idempotencyHash: fingerprint,
            customerId: customer.id,
            tableId: table.id,
            tableNumber: dto.tableNumber,
            staffId: null,
            staffName: null,
            orderSource: 'customer_qr',
            orderType: 'dine_in',
            customerInfo: {
              name: dto.customerName,
              phone: dto.customerPhone,
              trackingToken,
            } as object,
            items: orderItems as unknown as object[],
            pricing: pricing as unknown as object,
            discountsApplied: [],
            paymentStatus: 'pending',
            balanceDue: pricing.total,
            status: 'pending_approval',
            priority: 'normal',
            timestamps: timestamps as unknown as object,
            auditTrail: auditTrail as unknown as object[],
          },
          include: { table: true },
        });

        await tx.auditLog.create({
          data: {
            restaurantId: restaurant.id,
            userId: null,
            action: 'order.create',
            resource: 'order',
            resourceId: created.id,
            details: {
              orderNumber,
              orderSource: 'customer_qr',
              customerName: dto.customerName,
              tableNumber: dto.tableNumber,
              total: pricing.total,
            } as object,
          },
        });

        return created;
      });
    } catch (error) {
      if (idempotencyKey && isUniqueViolation(error)) {
        const replay = await this.findQrOrderReplay(
          restaurant.id,
          idempotencyKey,
          fingerprint!,
        );
        if (replay) return replay;
      }
      throw error;
    }

    // Increment order usage
    await this.usageTrackingService.incrementOrderUsage(restaurant.id);

    // Emit WebSocket event — POS sees the order immediately
    this.orderGateway.emitOrderCreated(restaurant.id, order);

    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        items: order.items,
        pricing: order.pricing,
        tableNumber: order.tableNumber,
        createdAt: order.createdAt,
      },
      trackingToken,
    };
  }

  /**
   * The response for a QR order an earlier request placed with this
   * idempotency key, or null. A key reused with a different body, or one that
   * belongs to an order from another channel, is a 409.
   */
  private async findQrOrderReplay(
    restaurantId: string,
    idempotencyKey: string,
    fingerprint: string,
  ) {
    const order = await this.prisma.order.findUnique({
      where: { restaurantId_idempotencyKey: { restaurantId, idempotencyKey } },
    });
    if (!order) return null;
    if (order.orderSource !== 'customer_qr') throw idempotencyKeyReused();
    assertSameRequest(order.idempotencyHash, fingerprint);
    const info = (order.customerInfo ?? {}) as { trackingToken?: string };
    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        items: order.items,
        pricing: order.pricing,
        tableNumber: order.tableNumber,
        createdAt: order.createdAt,
      },
      trackingToken: info.trackingToken as string,
      idempotentReplay: true as const,
    };
  }

  async getOrderByToken(trackingToken: string) {
    // Search for tracking token in customerInfo JSON
    const orders = await this.prisma.order.findMany({
      where: {
        deletedAt: null,
        customerInfo: {
          path: ['trackingToken'],
          equals: trackingToken,
        },
      },
      include: { table: true },
      take: 1,
    });

    if (orders.length === 0) {
      throw new NotFoundException('Order not found');
    }

    const order = orders[0];
    const pricing = order.pricing as Record<string, unknown>;

    // A customer self-report that staff haven't confirmed yet — lets the
    // tracking page say "awaiting confirmation" instead of "Unpaid".
    const pendingSelfReport =
      order.paymentStatus === 'paid' || order.status === 'cancelled'
        ? null
        : await this.prisma.payment.findFirst({
            where: {
              restaurantId: order.restaurantId,
              orderId: order.id,
              idempotencyKey: selfReportIdempotencyKey(order.id),
              status: 'pending',
              deletedAt: null,
            },
            select: { id: true },
          });

    return {
      order: {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        paymentStatus: order.paymentStatus,
        paymentAwaitingVerification: !!pendingSelfReport,
        items: order.items,
        pricing,
        tableNumber: order.tableNumber,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        estimatedCompletionTime: order.estimatedCompletionTime,
      },
    };
  }

  /**
   * Customer self-reported payment (e.g. "I paid by UPI, here's the ref").
   *
   * Nothing here is verified — a transactionReference is just a string the
   * customer typed — so a self-report must NEVER settle the order. It records
   * a single `pending` Payment row (awaiting staff verification) for the
   * order's current balance due and leaves the order untouched. Staff settle
   * or reject it via PaymentService.confirmSelfReportedPayment /
   * rejectSelfReportedPayment.
   *
   * One open self-report per order: the row carries a deterministic
   * idempotencyKey (unique per restaurant), so repeat submissions update the
   * open row instead of piling up new ones. Rejected/superseded reports move to
   * a closed key, which frees the live key for a fresh report.
   */
  async createCustomerPayment(
    trackingToken: string,
    dto: { amount: number; method: string; transactionReference?: string },
  ) {
    const method = String(dto.method || '').toLowerCase();
    if (!SELF_REPORT_METHODS.includes(method)) {
      throw new BadRequestException(
        `Payment method must be one of: ${SELF_REPORT_METHODS.join(', ')}`,
      );
    }

    const orders = await this.prisma.order.findMany({
      where: {
        deletedAt: null,
        customerInfo: {
          path: ['trackingToken'],
          equals: trackingToken,
        },
      },
      take: 1,
    });

    if (orders.length === 0) {
      throw new NotFoundException('Order not found');
    }

    const order = orders[0];

    if (order.paymentStatus === 'paid') {
      throw new BadRequestException('Order is already paid');
    }
    if (order.status === 'cancelled') {
      throw new BadRequestException('Order has been cancelled');
    }

    // What the customer owes now (a partly paid order owes less than total).
    const balanceDue = Number(order.balanceDue);
    if (!(balanceDue > 0)) {
      throw new BadRequestException('Nothing is due on this order');
    }
    // Tolerance for rounding in what the customer typed.
    if (Math.abs(dto.amount - balanceDue) > 1) {
      this.logger.warn(
        `Payment amount mismatch for order ${order.orderNumber}: submitted=${dto.amount}, expected=${balanceDue}`,
      );
      throw new BadRequestException(
        'Payment amount does not match the amount due',
      );
    }

    const idempotencyKey = selfReportIdempotencyKey(order.id);
    const reportFields = {
      method,
      gatewayTransactionId: dto.transactionReference?.trim() || null,
      // Server-side balance, not the client amount.
      amount: balanceDue,
    };

    // Includes soft-deleted rows: a deleted report still holds the unique key.
    const findHolder = () =>
      this.prisma.payment.findFirst({
        where: {
          restaurantId: order.restaurantId,
          orderId: order.id,
          idempotencyKey,
        },
      });

    const reuseOrFree = async (holder: {
      id: string;
      status: string;
      deletedAt: Date | null;
    }) => {
      if (holder.deletedAt === null && holder.status === 'pending') {
        const updated = await this.prisma.payment.updateMany({
          where: {
            id: holder.id,
            restaurantId: order.restaurantId,
            status: 'pending',
            deletedAt: null,
          },
          data: reportFields,
        });
        if (updated.count !== 1) {
          throw new ConflictException(
            'Your payment report was just processed. Refresh to see the latest status.',
          );
        }
        return this.prisma.payment.findFirst({
          where: { id: holder.id, restaurantId: order.restaurantId },
        });
      }
      if (holder.deletedAt === null) {
        // Confirmed (or otherwise settled) — not something a customer edits.
        throw new BadRequestException(
          'A payment for this order has already been recorded',
        );
      }
      // Soft-deleted by staff: move it off the live key, then report afresh.
      await this.prisma.payment.updateMany({
        where: { id: holder.id, restaurantId: order.restaurantId },
        data: { idempotencyKey: closedSelfReportIdempotencyKey(order.id) },
      });
      return null;
    };

    const create = () =>
      this.prisma.payment.create({
        data: {
          restaurantId: order.restaurantId,
          orderId: order.id,
          orderNumber: order.orderNumber,
          paymentNumber: generatePaymentNumber(),
          currency: order.currency,
          ...reportFields,
          status: 'pending',
          idempotencyKey,
          customerInfo: {
            source: 'customer_qr',
            selfReported: true,
            trackingToken,
          },
          taxDetails: {},
          processedBy: null,
          processedAt: null,
        },
      });

    let payment: Awaited<ReturnType<typeof create>> | null = null;
    const holder = await findHolder();
    if (holder) payment = await reuseOrFree(holder);
    if (!payment) {
      try {
        payment = await create();
      } catch (error) {
        // Concurrent duplicate submission lost the unique race.
        if ((error as { code?: string })?.code !== 'P2002') throw error;
        const raced = await findHolder();
        if (!raced) throw error;
        payment = await reuseOrFree(raced);
        if (!payment) {
          throw new ConflictException(
            'Please try submitting your payment again.',
          );
        }
      }
    }

    return {
      payment,
      status: 'pending_verification' as const,
      message: 'Payment submitted. It will be confirmed by staff shortly.',
    };
  }

  async generatePublicPaymentQr(slug: string, amount: number, note?: string) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { status: true, id: true },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    return this.qrService.generatePaymentQr(restaurant.id, amount, note);
  }

  /**
   * Create a Dodo Payments checkout session for an order.
   * Returns { checkoutUrl, sessionId } or null if Dodo not configured.
   */
  async createDodoPaymentSession(trackingToken: string, returnUrl: string) {
    if (!this.dodoService.isOrderPaymentConfigured()) {
      return null;
    }

    const orders = await this.prisma.order.findMany({
      where: {
        deletedAt: null,
        customerInfo: {
          path: ['trackingToken'],
          equals: trackingToken,
        },
      },
      take: 1,
    });

    if (orders.length === 0) {
      throw new NotFoundException('Order not found');
    }

    const order = orders[0];

    if (
      ['paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus)
    ) {
      throw new BadRequestException('Order is already paid');
    }
    if (order.status === 'cancelled') {
      throw new BadRequestException('This order was cancelled');
    }

    const customerInfo = order.customerInfo as Record<string, string>;
    // Charge what is still due — not the order total, which would overcharge
    // an order that is already partly paid.
    const amountDue = Math.round(Number(order.balanceDue) * 100) / 100;
    if (!(amountDue > 0)) {
      throw new BadRequestException('Order has no payable amount');
    }

    // Dodo expects amount in smallest currency unit (paise for INR)
    const amountInSmallestUnit = Math.round(amountDue * 100);

    try {
      const result = await this.dodoService.createOrderPaymentCheckout({
        orderId: order.id,
        orderNumber: order.orderNumber,
        trackingToken,
        businessId: order.restaurantId,
        amountInSmallestUnit,
        currency: order.currency || 'INR',
        customerName: customerInfo.name || 'Customer',
        customerPhone: customerInfo.phone || '',
        returnUrl,
      });

      return result;
    } catch (error) {
      this.logger.error(
        `Dodo checkout creation failed: ${error.message}`,
        error.stack,
      );
      throw new BadRequestException(
        'Payment checkout unavailable. Please try again.',
      );
    }
  }

  /**
   * Check if Dodo payment is configured for order payments.
   */
  isDodoPaymentAvailable(): boolean {
    return this.dodoService.isOrderPaymentConfigured();
  }

  /**
   * Submit customer feedback/rating for a completed order.
   */
  async submitFeedback(
    trackingToken: string,
    feedback: { rating: number; comment?: string },
  ) {
    if (feedback.rating < 1 || feedback.rating > 5) {
      throw new BadRequestException('Rating must be between 1 and 5');
    }

    const orders = await this.prisma.order.findMany({
      where: {
        deletedAt: null,
        customerInfo: {
          path: ['trackingToken'],
          equals: trackingToken,
        },
      },
      take: 1,
    });

    if (orders.length === 0) {
      throw new NotFoundException('Order not found');
    }

    const order = orders[0];

    // Only allow feedback on completed/served orders
    if (!['completed', 'serving', 'ready'].includes(order.status)) {
      throw new BadRequestException(
        'Feedback can only be submitted for completed orders',
      );
    }

    // Don't allow duplicate feedback
    if (order.feedback) {
      throw new BadRequestException(
        'Feedback already submitted for this order',
      );
    }

    await this.prisma.order.update({
      where: { id: order.id },
      data: {
        feedback: {
          rating: feedback.rating,
          comment: feedback.comment || null,
          submittedAt: new Date().toISOString(),
        },
      },
    });

    return { message: 'Thank you for your feedback!' };
  }
}

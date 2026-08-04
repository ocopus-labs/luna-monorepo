import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import {
  CreateOrderDto,
  UpdateOrderStatusDto,
  AddItemsToOrderDto,
  UpdateItemQuantityDto,
  ApplyDiscountDto,
  CancelItemDto,
  TransferOrderDto,
  MergeOrderDto,
  SplitOrderDto,
} from './dto';
import type {
  OrderItem,
  OrderPricing,
  OrderTimestamps,
  OrderDiscount,
  OrderAuditEntry,
} from './interfaces';
import { OrderGateway } from './order.gateway';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { TableService } from 'src/modules/table/table.service';
import { LoyaltyService } from 'src/modules/loyalty/loyalty.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { calculateTaxForOrder } from 'src/modules/tax/utils/tax-calculator';
import { resolvePlaceOfSupply } from 'src/modules/tax/utils/place-of-supply';
import type { TaxBreakdown } from 'src/modules/tax/interfaces';
import { InventoryService } from 'src/modules/inventory/inventory.service';
import { MenuService } from 'src/modules/menu/menu.service';
import { generateOrderNumber, PrintService } from 'src/lib/common';
import type { ReceiptData } from 'src/lib/common';
import type { MenuItemIngredient } from 'src/modules/menu/interfaces';
import {
  calculateCommissions,
  type CommissionEarning,
  type CommissionRate,
} from 'src/modules/commission/commission.calculator';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  OrderCreatedEvent,
  OrderCompletedEvent,
  OrderStatusChangedEvent,
} from 'src/lib/events';

/**
 * Provenance and links another *service* stamps on an order it is creating.
 *
 * Deliberately not part of `CreateOrderDto`: nothing here is validated by the
 * request pipe, because nothing here may ever come from a request body. A
 * client that could set `appointmentId` could attach its order to someone
 * else's booking; a client that could set `orderSource` could launder a
 * walk-in into booked revenue. `OrderController` does not pass this argument
 * at all.
 */
export interface CreateOrderOptions {
  /** Overrides the `pos` column default. `appointment` is the first non-POS caller inside the till. */
  orderSource?: string;
  /** Free-text analytics dimension alongside `orderType`. */
  orderChannel?: string;
  /**
   * Claim this appointment for the order being created, in the same
   * transaction that creates it.
   *
   * Doing it here rather than in a follow-up write is the whole point:
   * `Appointment.orderId` is unique, so two tills checking the same
   * appointment out at once must produce one order, not two. The claim is a
   * conditional `updateMany` on `orderId: null`; the loser matches no rows,
   * throws, and takes its own half-written order down with it. A post-commit
   * link would instead leave an orphan order with real money attached to it.
   */
  appointmentId?: string;
  /**
   * Who performed each line, as `BusinessUser` ids aligned to `dto.items` by
   * index. Drives commission; a `null` entry earns nothing.
   *
   * Index alignment rather than a field on `OrderItemDto` is on purpose.
   * `items` is the validated request body, and a client that could name the
   * performing staff could route another member's commission to itself. This
   * sits in the options argument, which no controller passes and no request can
   * reach — and the one caller that does pass it builds both arrays in the same
   * loop, so the alignment is local rather than a contract across a boundary.
   */
  performedBy?: (string | null)[];
  /**
   * Bill for work already performed, even if the catalog has since marked the
   * service unavailable.
   *
   * The availability flag means "do not let anyone order this now" — a
   * treatment withdrawn because the stylist who performed it has left. It
   * cannot mean "never invoice the appointment where it was performed
   * yesterday", which is what refusing here would amount to. Prices are still
   * validated; only the availability gate is lifted.
   */
  allowUnavailableItems?: boolean;
}

@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orderGateway: OrderGateway,
    private readonly usageTrackingService: UsageTrackingService,
    private readonly tableService: TableService,
    private readonly loyaltyService: LoyaltyService,
    private readonly taxService: TaxService,
    private readonly inventoryService: InventoryService,
    private readonly menuService: MenuService,
    private readonly eventEmitter: EventEmitter2,
    private readonly printService: PrintService,
  ) {}

  private calculateItemTotal(item: CreateOrderDto['items'][0]): number {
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

  /**
   * Validate order item prices against the menu database.
   * Prevents client-side price manipulation.
   */
  private async validateItemPrices(
    businessId: string,
    items: CreateOrderDto['items'],
    allowUnavailable = false,
  ): Promise<void> {
    const menu = await this.menuService.getMenu(businessId);
    const menuItemMap = new Map(menu.items.map((mi) => [mi.id, mi]));
    const modifierGroupMap = new Map(
      menu.modifierGroups.map((mg) => [mg.id, mg]),
    );

    // Build a flat lookup of all modifier options by ID across all sources
    const modifierOptionPrices = new Map<string, number>();
    for (const mg of menu.modifierGroups) {
      for (const opt of mg.options) {
        modifierOptionPrices.set(opt.id, opt.price);
      }
    }
    for (const mi of menu.items) {
      if (mi.modifiers) {
        for (const size of mi.modifiers.sizes || []) {
          modifierOptionPrices.set(size.id, size.price);
        }
        for (const spice of mi.modifiers.spiceLevels || []) {
          modifierOptionPrices.set(spice.id, spice.price);
        }
        for (const addOn of mi.modifiers.addOns || []) {
          modifierOptionPrices.set(addOn.id, addOn.price);
        }
      }
    }

    for (const item of items) {
      const menuItem = menuItemMap.get(item.menuItemId);
      if (!menuItem) {
        throw new BadRequestException(
          `Menu item "${item.name}" (${item.menuItemId}) not found`,
        );
      }

      // See `CreateOrderOptions.allowUnavailableItems`: an appointment
      // checkout invoices work already performed, so availability — which
      // governs whether something may be *ordered* — does not apply to it.
      if (!menuItem.isAvailable && !allowUnavailable) {
        throw new BadRequestException(
          `Menu item "${menuItem.name}" is currently unavailable`,
        );
      }

      if (item.basePrice !== menuItem.price) {
        throw new BadRequestException(
          `Price mismatch for "${menuItem.name}": submitted ${item.basePrice}, actual ${menuItem.price}`,
        );
      }

      // Validate modifier prices
      if (item.modifiers) {
        if (item.modifiers.size) {
          const expected = modifierOptionPrices.get(item.modifiers.size.id);
          if (expected === undefined) {
            throw new BadRequestException(
              `Unknown size modifier "${item.modifiers.size.name}" for "${menuItem.name}"`,
            );
          }
          if (item.modifiers.size.price !== expected) {
            throw new BadRequestException(
              `Price mismatch for size "${item.modifiers.size.name}": submitted ${item.modifiers.size.price}, actual ${expected}`,
            );
          }
        }

        if (item.modifiers.spiceLevel) {
          const expected = modifierOptionPrices.get(
            item.modifiers.spiceLevel.id,
          );
          if (expected === undefined) {
            throw new BadRequestException(
              `Unknown spice modifier "${item.modifiers.spiceLevel.name}" for "${menuItem.name}"`,
            );
          }
          if (item.modifiers.spiceLevel.price !== expected) {
            throw new BadRequestException(
              `Price mismatch for spice level "${item.modifiers.spiceLevel.name}": submitted ${item.modifiers.spiceLevel.price}, actual ${expected}`,
            );
          }
        }

        if (item.modifiers.addOns) {
          for (const addOn of item.modifiers.addOns) {
            const expected = modifierOptionPrices.get(addOn.id);
            if (expected === undefined) {
              throw new BadRequestException(
                `Unknown add-on "${addOn.name}" for "${menuItem.name}"`,
              );
            }
            if (addOn.price !== expected) {
              throw new BadRequestException(
                `Price mismatch for add-on "${addOn.name}": submitted ${addOn.price}, actual ${expected}`,
              );
            }
          }
        }
      }
    }
  }

  /**
   * Load the rates each line's commission depends on, and hand them to the
   * pure calculator.
   *
   * Returns nothing at all when no line names a staff member, which is every
   * order a restaurant will ever place — so the extra query is paid for only by
   * the businesses that use the feature.
   */
  private async resolveCommissions(
    businessId: string,
    orderItems: OrderItem[],
    catalogItems: {
      id: string;
      commissionType?: string;
      commissionValue?: number;
    }[],
    performedBy: (string | null)[] | undefined,
  ): Promise<CommissionEarning[]> {
    if (!performedBy?.some(Boolean)) return [];

    // Tenant-scoped, and it doubles as the check that these ids belong here:
    // an id from outside the business simply has no rate and earns nothing.
    const members = await this.prisma.businessUser.findMany({
      where: {
        restaurantId: businessId,
        id: { in: performedBy.filter((id): id is string => Boolean(id)) },
      },
      select: { id: true, commissionType: true, commissionValue: true },
    });

    const staffRates: Record<string, CommissionRate | null> = {};
    for (const member of members) {
      staffRates[member.id] =
        member.commissionType && member.commissionValue != null
          ? {
              type: member.commissionType as CommissionRate['type'],
              value: Number(member.commissionValue),
            }
          : null;
    }

    // The query above is the tenant check, and this is where it bites. An id
    // from another business must be dropped rather than merely left rateless:
    // a per-service rate would otherwise still fire and attribute the earning
    // to it, and `staff_commissions.business_user_id` references
    // `business_users(id)` with no tenant component -- so Postgres would take
    // the row. Same hole `appointments.staff_id` has, closed the same way.
    const inTenant = new Set(members.map((member) => member.id));
    const catalogById = new Map(catalogItems.map((item) => [item.id, item]));

    return calculateCommissions({
      staffRates,
      lines: orderItems.map((item, index) => {
        const catalog = catalogById.get(item.menuItemId);
        const staffId = performedBy[index] ?? null;
        return {
          menuItemId: item.menuItemId ?? null,
          name: item.name,
          amount: item.totalPrice,
          quantity: item.quantity,
          staffId: staffId && inTenant.has(staffId) ? staffId : null,
          serviceRate:
            catalog?.commissionType && catalog.commissionValue != null
              ? {
                  type: catalog.commissionType as CommissionRate['type'],
                  value: catalog.commissionValue,
                }
              : null,
        };
      }),
    });
  }

  private calculatePricing(
    items: OrderItem[],
    taxRate: number = 0,
    discount?: { type: 'percentage' | 'fixed'; value: number },
    serviceCharge: number = 0,
    taxBreakdown?: TaxBreakdown,
  ): OrderPricing {
    const subtotal = items.reduce((sum, item) => sum + item.totalPrice, 0);

    // Use tax breakdown total if available, otherwise fall back to flat rate
    const taxAmount = taxBreakdown
      ? taxBreakdown.totalTax
      : (subtotal * taxRate) / 100;
    const effectiveRate =
      taxBreakdown && subtotal > 0
        ? Math.round((taxAmount / subtotal) * 10000) / 100
        : taxRate;

    let discountAmount = 0;
    if (discount) {
      discountAmount =
        discount.type === 'percentage'
          ? (subtotal * discount.value) / 100
          : discount.value;
    }

    const total = subtotal + taxAmount - discountAmount + serviceCharge;

    return {
      subtotal,
      taxRate: effectiveRate,
      taxAmount,
      discountType: discount?.type,
      discountValue: discount?.value,
      discountAmount,
      serviceCharge,
      total,
      ...(taxBreakdown && { taxBreakdown }),
    };
  }

  /**
   * Derive the order-level status from item statuses.
   * Returns null if no transition should happen.
   */
  private deriveOrderStatus(
    items: OrderItem[],
    currentOrderStatus: string,
  ): string | null {
    const nonCancelled = items.filter((i) => i.status !== 'cancelled');
    if (nonCancelled.length === 0) return null;

    const allServed = nonCancelled.every((i) => i.status === 'served');
    const allReadyOrServed = nonCancelled.every(
      (i) => i.status === 'ready' || i.status === 'served',
    );
    const anyPreparing = nonCancelled.some(
      (i) =>
        i.status === 'preparing' ||
        i.status === 'ready' ||
        i.status === 'served',
    );

    if (allServed && currentOrderStatus !== 'serving') return 'serving';
    if (allReadyOrServed && !allServed && currentOrderStatus !== 'ready')
      return 'ready';
    if (anyPreparing && currentOrderStatus === 'active') return 'preparing';

    return null;
  }

  async createOrder(
    businessId: string,
    staffId: string | null,
    staffName: string | null,
    dto: CreateOrderDto,
    context?: { ipAddress?: string; userAgent?: string },
    options?: CreateOrderOptions,
  ) {
    // Check subscription order limit
    const limitCheck =
      await this.usageTrackingService.checkOrderLimit(businessId);
    if (!limitCheck.allowed) {
      throw new ForbiddenException(
        limitCheck.message ||
          `Monthly order limit reached (${limitCheck.current}/${limitCheck.limit}). Please upgrade your subscription.`,
      );
    }

    // Validate all item prices and availability against menu database
    await this.validateItemPrices(
      businessId,
      dto.items,
      options?.allowUnavailableItems,
    );

    // Build category lookup for station routing (getMenu is cached, no extra DB hit)
    const menuForCategories = await this.menuService.getMenu(businessId);
    const itemCategoryMap = new Map<string, string>();
    for (const mi of menuForCategories.items) {
      itemCategoryMap.set(mi.id, mi.categoryId);
    }

    // Build kitchen-requirement lookups for auto-ready logic
    const categoryRequiresKitchenMap = new Map<string, boolean>();
    for (const cat of menuForCategories.categories) {
      categoryRequiresKitchenMap.set(cat.id, cat.requiresKitchen ?? true);
    }
    const menuItemRequiresKitchenMap = new Map<
      string,
      boolean | null | undefined
    >();
    for (const mi of menuForCategories.items) {
      menuItemRequiresKitchenMap.set(mi.id, mi.requiresKitchen);
    }

    const orderNumber = generateOrderNumber();
    const now = new Date().toISOString();

    // Transform items with calculated totals
    const orderItems: OrderItem[] = dto.items.map((item) => {
      const categoryId = itemCategoryMap.get(item.menuItemId);
      const itemRequiresKitchen = menuItemRequiresKitchenMap.get(
        item.menuItemId,
      );
      const categoryRequiresKitchen = categoryId
        ? categoryRequiresKitchenMap.get(categoryId)
        : true;
      const requiresKitchen =
        itemRequiresKitchen ?? categoryRequiresKitchen ?? true;

      return {
        id: uuidv4(),
        menuItemId: item.menuItemId,
        name: item.name,
        quantity: item.quantity,
        basePrice: item.basePrice,
        totalPrice: this.calculateItemTotal(item),
        modifiers: item.modifiers,
        status: requiresKitchen ? 'pending' : 'ready',
        categoryId,
      };
    });

    // Calculate tax breakdown if tax regime is enabled
    let taxBreakdown: TaxBreakdown | undefined;
    try {
      const taxSettings = await this.taxService.getSettings(businessId);
      if (taxSettings.enabled) {
        // Look up menu items to get their tax codes/categories
        const menuData = await this.prisma.menuItem.findFirst({
          where: { restaurantId: businessId },
          select: { categories: true },
        });
        const allMenuItems = menuData
          ? ((menuData.categories as any[]) || []).flatMap(
              (cat: any) => cat.items || [],
            )
          : [];

        const taxableItems = orderItems.map((item) => {
          const menuItem = allMenuItems.find(
            (mi: any) => mi.id === item.menuItemId,
          );
          return {
            id: item.id,
            name: item.name,
            taxCode: menuItem?.taxCode,
            taxCategory: menuItem?.taxCategory,
            customTaxRate: menuItem?.customTaxRate,
            taxableValue: item.totalPrice,
          };
        });

        // Resolve place of supply. For service businesses this is always the
        // business's own state; for goods businesses (retail/wholesale) an
        // out-of-state registered buyer makes the supply inter-state (IGST).
        const [restaurant, customer] = await Promise.all([
          this.prisma.restaurant.findUnique({
            where: { id: businessId },
            select: { type: true },
          }),
          dto.customerId
            ? this.prisma.customer.findFirst({
                where: { id: dto.customerId, restaurantId: businessId },
                select: { taxId: true },
              })
            : null,
        ]);

        const placeOfSupply = resolvePlaceOfSupply({
          businessRegionCode: taxSettings.regionCode,
          businessType: restaurant?.type,
          customerGstin: customer?.taxId,
        });

        taxBreakdown = calculateTaxForOrder(
          taxableItems,
          taxSettings,
          placeOfSupply,
        );
      }
    } catch (err) {
      this.logger.warn(`Tax calculation skipped: ${err}`);
    }

    // Calculate pricing
    const pricing = this.calculatePricing(
      orderItems,
      dto.taxRate,
      dto.discount,
      dto.serviceCharge,
      taxBreakdown,
    );

    // Build timestamps
    const timestamps: OrderTimestamps = {
      placedAt: now,
    };

    // Build discounts array
    const discountsApplied: OrderDiscount[] = [];
    if (dto.discount) {
      discountsApplied.push({
        id: uuidv4(),
        code: dto.discount.code,
        type: dto.discount.type,
        value: dto.discount.value,
        amount: pricing.discountAmount,
        reason: dto.discount.reason,
      });
    }

    // Initial audit trail
    const auditTrail: OrderAuditEntry[] = [
      {
        action: 'order.create',
        performedBy: staffId || 'customer',
        performedAt: now,
        details: { orderType: dto.orderType, itemCount: orderItems.length },
      },
    ];

    // Calculate estimated completion time
    let estimatedCompletionTime: Date | null = null;
    if (dto.estimatedMinutes) {
      estimatedCompletionTime = new Date(
        Date.now() + dto.estimatedMinutes * 60000,
      );
    }

    // The outlet's currency, stamped onto the order below. Fetched separately
    // rather than reusing the restaurant lookup in the tax block above -- that
    // one only runs when tax is enabled, and selects `type` only.
    const outlet = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { currency: true },
    });
    const currency = outlet?.currency ?? 'INR';

    // Rates are resolved before the transaction opens. The arithmetic is pure
    // and lives in `commission.calculator`; all this does is feed it.
    const earnings = await this.resolveCommissions(
      businessId,
      orderItems,
      menuForCategories.items,
      options?.performedBy,
    );

    const order = await this.prisma.$transaction(async (tx) => {
      const created = await tx.order.create({
        data: {
          orderNumber,
          restaurantId: businessId,
          currency,
          customerId: dto.customerId || null,
          tableId: dto.tableId || null,
          tableNumber: dto.tableNumber || null,
          staffId,
          staffName,
          orderType: dto.orderType,
          // Column defaults are `pos` / NULL, which is what every till order
          // keeps. Only a service-to-service caller sets these.
          ...(options?.orderSource && { orderSource: options.orderSource }),
          ...(options?.orderChannel && { orderChannel: options.orderChannel }),
          customerInfo: (dto.customerInfo || {}) as object,
          items: orderItems as unknown as object[],
          pricing: pricing as unknown as object,
          discountsApplied: discountsApplied as unknown as object[],
          paymentStatus: 'pending',
          balanceDue: pricing.total,
          status: 'active',
          priority: dto.priority || 'normal',
          estimatedCompletionTime,
          timestamps: timestamps as unknown as object,
          auditTrail: auditTrail as unknown as object[],
        },
        include: {
          table: true,
        },
      });

      // Dual-write: also create relational OrderItem rows
      if (orderItems.length > 0) {
        await tx.orderItem.createMany({
          data: orderItems.map((item: any) => ({
            orderId: created.id,
            restaurantId: businessId,
            menuItemId: item.menuItemId || null,
            name: item.name,
            quantity: item.quantity || 1,
            unitPrice: item.basePrice || item.price || 0,
            totalPrice:
              item.totalPrice ||
              (item.basePrice || item.price || 0) * (item.quantity || 1),
            categoryId: item.categoryId || null,
            modifiers: item.modifiers || null,
            notes: item.notes || null,
            status: item.status || 'pending',
          })),
        });
      }

      // Create audit log
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: staffId || null,
          action: 'order.create',
          resource: 'order',
          resourceId: created.id,
          details: {
            orderNumber,
            orderType: dto.orderType,
            itemCount: orderItems.length,
            total: pricing.total,
          } as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });

      // Write to outbox for guaranteed event delivery
      await tx.outboxEvent.create({
        data: {
          type: 'order.created',
          payload: {
            businessId,
            orderId: created.id,
            orderNumber,
            total: pricing.total,
            customerId: dto.customerId || null,
          },
        },
      });

      // Commission, inside the transaction with the order it was earned on.
      // A rolled-back order must not leave a payout line behind, and the
      // reverse — an order that commits without its commission — would be
      // discovered on payday rather than here.
      if (earnings.length > 0) {
        await tx.staffCommission.createMany({
          data: earnings.map((earning) => ({
            restaurantId: businessId,
            businessUserId: earning.businessUserId,
            orderId: created.id,
            appointmentId: options?.appointmentId ?? null,
            menuItemId: earning.menuItemId,
            itemName: earning.itemName,
            basisAmount: earning.basisAmount,
            rateType: earning.rateType,
            rateValue: earning.rateValue,
            amount: earning.amount,
            currency,
            source: earning.source,
            // The order's own placed time, so a pay period buckets on when the
            // work happened rather than on when a row got written.
            earnedAt: created.createdAt,
          })),
        });
      }

      // Claim the appointment, last, inside the same transaction. `orderId:
      // null` in the WHERE is the lock: a second checkout of the same
      // appointment blocks on this row until the first commits, then matches
      // nothing and unwinds everything above it. `restaurantId` is in there
      // too because an id from another service is still an id from outside
      // this tenant until a query says otherwise.
      if (options?.appointmentId) {
        const claimed = await tx.appointment.updateMany({
          where: {
            id: options.appointmentId,
            restaurantId: businessId,
            orderId: null,
          },
          data: { orderId: created.id },
        });
        if (claimed.count !== 1) {
          throw new ConflictException(
            'This appointment has already been checked out.',
          );
        }
      }

      return created;
    });

    // Emit event — listeners handle WebSocket, usage tracking, notifications asynchronously
    this.eventEmitter.emit(
      'order.created',
      new OrderCreatedEvent(
        businessId,
        order.id,
        order.orderNumber,
        dto.orderType,
        orderItems.length,
        pricing.total,
        staffId,
        order,
      ),
    );

    return { message: 'Order created successfully', order };
  }

  async getOrders(
    businessId: string,
    options?: {
      status?: string;
      paymentStatus?: string;
      orderType?: string;
      fromDate?: Date;
      toDate?: Date;
      limit?: number;
      offset?: number;
    },
  ) {
    const where: Record<string, unknown> = {
      restaurantId: businessId,
      deletedAt: null,
    };

    if (options?.status) {
      where.status = options.status;
    }
    if (options?.paymentStatus) {
      where.paymentStatus = options.paymentStatus;
    }
    if (options?.orderType) {
      where.orderType = options.orderType;
    }
    if (options?.fromDate || options?.toDate) {
      where.createdAt = {};
      if (options?.fromDate) {
        (where.createdAt as Record<string, Date>).gte = options.fromDate;
      }
      if (options?.toDate) {
        (where.createdAt as Record<string, Date>).lte = options.toDate;
      }
    }

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: options?.limit || 50,
        skip: options?.offset || 0,
        include: {
          table: {
            select: {
              id: true,
              tableNumber: true,
              displayName: true,
              capacity: true,
              status: true,
            },
          },
          staff: {
            select: { id: true, name: true, email: true },
          },
        },
      }),
      this.prisma.order.count({ where }),
    ]);

    return { orders, total };
  }

  async getOrderById(businessId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      include: {
        table: true,
        staff: {
          select: { id: true, name: true, email: true },
        },
        payments: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return { order };
  }

  async getOrderByNumber(businessId: string, orderNumber: string) {
    const order = await this.prisma.order.findFirst({
      where: { orderNumber, restaurantId: businessId, deletedAt: null },
      include: {
        table: true,
        staff: {
          select: { id: true, name: true, email: true },
        },
        payments: true,
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    return { order };
  }

  async getActiveOrders(businessId: string, stationId?: string) {
    const orders = await this.prisma.order.findMany({
      where: {
        restaurantId: businessId,
        status: {
          in: ['active', 'preparing', 'ready', 'serving', 'pending_approval'],
        },
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      include: {
        table: true,
        staff: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    if (stationId) {
      const station = await this.prisma.kitchenStation.findFirst({
        where: { id: stationId, restaurantId: businessId, isActive: true },
      });

      if (!station) {
        return { orders: [] };
      }

      const filteredOrders = orders
        .map((order) => {
          const items = order.items as unknown as OrderItem[];
          const stationItems = items.filter(
            (item) =>
              item.categoryId &&
              station.categoryIds.includes(item.categoryId) &&
              item.status !== 'ready',
          );
          if (stationItems.length === 0) return null;

          const otherPendingItems = items.filter(
            (item) =>
              item.status !== 'cancelled' &&
              item.status !== 'served' &&
              (!item.categoryId ||
                !station.categoryIds.includes(item.categoryId)),
          ).length;

          return {
            ...order,
            items: stationItems as unknown as typeof order.items,
            _stationMeta: {
              stationName: station.name,
              stationColor: station.displayColor,
              stationItemCount: stationItems.length,
              otherPendingItems,
            },
          };
        })
        .filter(Boolean);

      return { orders: filteredOrders };
    }

    return { orders };
  }

  async updateOrderStatus(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: UpdateOrderStatusDto,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    if (existing.status === dto.status) {
      throw new BadRequestException(`Order is already ${dto.status}`);
    }

    // Validate status transitions with full state machine
    const validTransitions: Record<string, string[]> = {
      pending_approval: ['active', 'cancelled'],
      active: ['preparing', 'completed', 'cancelled'],
      preparing: ['ready', 'cancelled'],
      ready: ['serving', 'completed', 'cancelled'],
      serving: ['completed', 'cancelled'],
      completed: [],
      cancelled: [],
      refunded: [],
    };

    const allowed = validTransitions[existing.status];
    if (allowed && !allowed.includes(dto.status)) {
      throw new BadRequestException(
        `Cannot transition order from '${existing.status}' to '${dto.status}'`,
      );
    }

    const now = new Date().toISOString();
    const timestamps = existing.timestamps as unknown as OrderTimestamps;
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    // Update timestamps based on status
    if (dto.status === 'active' && existing.status === 'pending_approval') {
      timestamps.confirmedAt = now;
    } else if (dto.status === 'preparing') {
      timestamps.preparingAt = now;
    } else if (dto.status === 'ready') {
      timestamps.readyAt = now;
    } else if (dto.status === 'serving') {
      timestamps.servingAt = now;
    } else if (dto.status === 'completed') {
      timestamps.completedAt = now;
    } else if (dto.status === 'cancelled') {
      timestamps.cancelledAt = now;
    }

    // Add audit entry
    auditTrail.push({
      action: `order.status_${dto.status}`,
      performedBy: staffId,
      performedAt: now,
      details: { reason: dto.reason, previousStatus: existing.status },
    });

    // Auto-advance item statuses when order is completed or cancelled
    const items = existing.items as unknown as OrderItem[];
    if (dto.status === 'completed') {
      for (const item of items) {
        if (item.status !== 'cancelled') {
          item.status = 'served';
        }
      }
    } else if (dto.status === 'cancelled') {
      for (const item of items) {
        if (item.status !== 'cancelled' && item.status !== 'served') {
          item.status = 'cancelled';
        }
      }
    }

    // Wrap order update, audit log, table session, and inventory deduction
    // in a single transaction to ensure atomicity
    const order = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: orderId },
        data: {
          status: dto.status,
          items: items as unknown as object[],
          timestamps: timestamps as unknown as object,
          auditTrail: auditTrail as unknown as object[],
          actualCompletionTime:
            dto.status === 'completed' ? new Date() : undefined,
        },
        include: {
          table: true,
        },
      });

      // Create audit log
      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: staffId,
          action: `order.${dto.status}`,
          resource: 'order',
          resourceId: updated.id,
          details: {
            orderNumber: updated.orderNumber,
            reason: dto.reason,
          } as object,
        },
      });

      // Auto-end table session when order is completed or cancelled (inside transaction)
      if (
        (dto.status === 'completed' || dto.status === 'cancelled') &&
        existing.tableId
      ) {
        try {
          await tx.table.update({
            where: { id: existing.tableId },
            data: {
              status: 'available',
              currentSession: null,
            },
          });
          this.logger.log(
            `Table session ended for table ${existing.tableId} (order ${dto.status})`,
          );
        } catch (err) {
          this.logger.warn(
            `Failed to end table session for table ${existing.tableId}: ${err}`,
          );
        }
      }

      // Deduct inventory when order is completed (inside transaction for atomicity)
      if (dto.status === 'completed') {
        const menu = await this.menuService.getMenu(businessId);
        const orderItems = existing.items as unknown as OrderItem[];
        const deductions: {
          inventoryItemId: string;
          quantity: number;
          unit: string;
        }[] = [];

        for (const orderItem of orderItems) {
          if (orderItem.status === 'cancelled') continue;
          const menuItem = menu.items.find(
            (mi) => mi.id === orderItem.menuItemId,
          );
          if (!menuItem?.ingredients?.length) continue;

          for (const ingredient of menuItem.ingredients) {
            deductions.push({
              inventoryItemId: ingredient.inventoryItemId,
              quantity: ingredient.quantityUsed * orderItem.quantity,
              unit: ingredient.unit,
            });
          }
        }

        if (deductions.length > 0) {
          await this.inventoryService.deductForOrder(
            businessId,
            orderId,
            existing.orderNumber,
            deductions,
            staffId,
            'System',
            tx,
          );
        }
      }

      return updated;
    });

    // Emit events — listeners handle WebSocket, loyalty, notifications asynchronously
    this.eventEmitter.emit(
      'order.status_changed',
      new OrderStatusChangedEvent(
        businessId,
        orderId,
        existing.status,
        dto.status,
        order,
      ),
    );

    if (dto.status === 'completed') {
      this.eventEmitter.emit(
        'order.completed',
        new OrderCompletedEvent(
          businessId,
          orderId,
          existing.orderNumber,
          existing.customerId,
          Number((existing.pricing as any)?.total || 0),
        ),
      );

      // Loyalty points — still try inline since it's quick, but don't block response
      if (existing.customerId) {
        this.loyaltyService
          .awardPointsForOrder(businessId, existing.customerId, orderId)
          .catch((err) =>
            this.logger.warn(`Failed to award loyalty points: ${err}`),
          );
      }
    }

    return { message: `Order ${dto.status}`, order };
  }

  async addItemsToOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: AddItemsToOrderDto,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    if (existing.status !== 'active') {
      throw new BadRequestException('Cannot modify a non-active order');
    }

    // Validate prices and availability against menu database
    await this.validateItemPrices(businessId, dto.items);

    // Build category lookup for station routing (getMenu is cached, no extra DB hit)
    const menuForCategories = await this.menuService.getMenu(businessId);
    const itemCategoryMap = new Map<string, string>();
    for (const mi of menuForCategories.items) {
      itemCategoryMap.set(mi.id, mi.categoryId);
    }

    const now = new Date().toISOString();
    const existingItems = existing.items as unknown as OrderItem[];
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    // Create new items
    const newItems: OrderItem[] = dto.items.map((item) => ({
      id: uuidv4(),
      menuItemId: item.menuItemId,
      name: item.name,
      quantity: item.quantity,
      basePrice: item.basePrice,
      totalPrice: this.calculateItemTotal(item),
      modifiers: item.modifiers,
      status: 'pending' as const,
      categoryId: itemCategoryMap.get(item.menuItemId),
    }));

    const allItems = [...existingItems, ...newItems];

    // Recalculate pricing
    const existingPricing = existing.pricing as unknown as OrderPricing;
    const pricing = this.calculatePricing(
      allItems,
      existingPricing.taxRate,
      existingPricing.discountType
        ? {
            type: existingPricing.discountType,
            value: existingPricing.discountValue,
          }
        : undefined,
      existingPricing.serviceCharge,
    );

    // Add audit entry
    auditTrail.push({
      action: 'order.items_added',
      performedBy: staffId,
      performedAt: now,
      details: {
        itemsAdded: newItems.length,
        newItemNames: newItems.map((i) => i.name),
      },
    });

    // Calculate new balance: new total minus what's already been paid.
    // amountPaid = old total - old balance (works correctly with partial payments and refunds)
    const amountPaid =
      Number(existingPricing.total) - Number(existing.balanceDue);
    const newBalanceDue = Math.max(0, pricing.total - amountPaid);

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        items: allItems as unknown as object[],
        pricing: pricing as unknown as object,
        balanceDue: newBalanceDue,
        auditTrail: auditTrail as unknown as object[],
      },
      include: {
        table: true,
      },
    });

    this.orderGateway.emitOrderUpdated(businessId, order);

    return { message: 'Items added to order', order };
  }

  async updateItemQuantity(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: UpdateItemQuantityDto,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    if (existing.status !== 'active') {
      throw new BadRequestException('Cannot modify a non-active order');
    }

    const items = existing.items as unknown as OrderItem[];
    const itemIndex = items.findIndex((i) => i.id === dto.itemId);

    if (itemIndex === -1) {
      throw new NotFoundException('Item not found in order');
    }

    const now = new Date().toISOString();
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    // Update quantity and recalculate total
    const item = items[itemIndex];
    const oldQuantity = item.quantity;
    item.quantity = dto.quantity;
    item.totalPrice = (item.totalPrice / oldQuantity) * dto.quantity;

    // Recalculate pricing
    const existingPricing = existing.pricing as unknown as OrderPricing;
    const pricing = this.calculatePricing(
      items,
      existingPricing.taxRate,
      existingPricing.discountType
        ? {
            type: existingPricing.discountType,
            value: existingPricing.discountValue,
          }
        : undefined,
      existingPricing.serviceCharge,
    );

    // Add audit entry
    auditTrail.push({
      action: 'order.item_quantity_updated',
      performedBy: staffId,
      performedAt: now,
      details: { itemId: dto.itemId, oldQuantity, newQuantity: dto.quantity },
    });

    const amountPaid =
      Number(existingPricing.total) - Number(existing.balanceDue);
    const newBalanceDue = Math.max(0, pricing.total - amountPaid);

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        items: items as unknown as object[],
        pricing: pricing as unknown as object,
        balanceDue: newBalanceDue,
        auditTrail: auditTrail as unknown as object[],
      },
      include: {
        table: true,
      },
    });

    this.orderGateway.emitOrderUpdated(businessId, order);

    return { message: 'Item quantity updated', order };
  }

  async updateItemStatus(
    businessId: string,
    orderId: string,
    staffId: string,
    itemId: string,
    status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled',
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    const modifiableStatuses = ['active', 'preparing', 'ready'];
    if (!modifiableStatuses.includes(existing.status)) {
      throw new BadRequestException(
        `Cannot modify items on an order with status '${existing.status}'`,
      );
    }

    const items = existing.items as unknown as OrderItem[];
    const itemIndex = items.findIndex((i) => i.id === itemId);

    if (itemIndex === -1) {
      throw new NotFoundException('Item not found in order');
    }

    const now = new Date().toISOString();
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    // Update item status
    const oldStatus = items[itemIndex].status;
    items[itemIndex].status = status;

    // Add audit entry
    auditTrail.push({
      action: 'order.item_status_updated',
      performedBy: staffId,
      performedAt: now,
      details: { itemId, oldStatus, newStatus: status },
    });

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        items: items as unknown as object[],
        auditTrail: auditTrail as unknown as object[],
      },
      include: {
        table: true,
      },
    });

    // Emit WebSocket event for real-time updates
    this.orderGateway.emitItemStatusChanged(businessId, {
      orderId,
      itemId,
      status,
      order,
    });

    // Auto-advance order status based on item statuses
    const derivedStatus = this.deriveOrderStatus(items, existing.status);
    if (derivedStatus) {
      const timestamps = existing.timestamps as unknown as OrderTimestamps;
      const statusNow = new Date().toISOString();

      if (derivedStatus === 'preparing') timestamps.preparingAt = statusNow;
      else if (derivedStatus === 'ready') timestamps.readyAt = statusNow;
      else if (derivedStatus === 'serving') timestamps.servingAt = statusNow;

      const orderAudit = existing.auditTrail as unknown as OrderAuditEntry[];
      orderAudit.push({
        action: `order.auto_status_${derivedStatus}`,
        performedBy: 'system',
        performedAt: statusNow,
        details: {
          trigger: 'item_status_change',
          previousStatus: existing.status,
        },
      });

      await this.prisma.order.update({
        where: { id: orderId },
        data: {
          status: derivedStatus,
          timestamps: timestamps as unknown as object,
          auditTrail: orderAudit as unknown as object[],
        },
      });

      this.eventEmitter.emit(
        'order.status_changed',
        new OrderStatusChangedEvent(
          businessId,
          orderId,
          existing.status,
          derivedStatus,
          order,
        ),
      );

      this.orderGateway.emitOrderUpdated(businessId, {
        ...order,
        status: derivedStatus,
      });
    }

    return { message: 'Item status updated', order };
  }

  async bulkUpdateItemStatuses(
    businessId: string,
    orderId: string,
    staffId: string,
    itemIds: string[],
    status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled',
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    const modifiableStatuses = ['active', 'preparing', 'ready'];
    if (!modifiableStatuses.includes(existing.status)) {
      throw new BadRequestException(
        `Cannot modify items on an order with status '${existing.status}'`,
      );
    }

    const items = existing.items as unknown as OrderItem[];
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];
    const now = new Date().toISOString();
    const updatedItemIds: string[] = [];

    for (const itemId of itemIds) {
      const itemIndex = items.findIndex((i) => i.id === itemId);
      if (itemIndex === -1) continue;

      const oldStatus = items[itemIndex].status;
      items[itemIndex].status = status;
      updatedItemIds.push(itemId);

      auditTrail.push({
        action: 'order.item_status_updated',
        performedBy: staffId,
        performedAt: now,
        details: { itemId, oldStatus, newStatus: status },
      });
    }

    if (updatedItemIds.length === 0) {
      throw new NotFoundException('No matching items found in order');
    }

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        items: items as unknown as object[],
        auditTrail: auditTrail as unknown as object[],
      },
      include: {
        table: true,
      },
    });

    // Emit a single WebSocket event for the bulk update
    this.orderGateway.emitItemStatusChanged(businessId, {
      orderId,
      itemId: updatedItemIds.join(','),
      status,
      order,
    });

    // Auto-advance order status based on item statuses
    const derivedStatus = this.deriveOrderStatus(items, existing.status);
    if (derivedStatus) {
      const timestamps = existing.timestamps as unknown as OrderTimestamps;
      const statusNow = new Date().toISOString();

      if (derivedStatus === 'preparing') timestamps.preparingAt = statusNow;
      else if (derivedStatus === 'ready') timestamps.readyAt = statusNow;
      else if (derivedStatus === 'serving') timestamps.servingAt = statusNow;

      const orderAudit = existing.auditTrail as unknown as OrderAuditEntry[];
      orderAudit.push({
        action: `order.auto_status_${derivedStatus}`,
        performedBy: 'system',
        performedAt: statusNow,
        details: {
          trigger: 'item_status_change',
          previousStatus: existing.status,
        },
      });

      await this.prisma.order.update({
        where: { id: orderId },
        data: {
          status: derivedStatus,
          timestamps: timestamps as unknown as object,
          auditTrail: orderAudit as unknown as object[],
        },
      });

      this.eventEmitter.emit(
        'order.status_changed',
        new OrderStatusChangedEvent(
          businessId,
          orderId,
          existing.status,
          derivedStatus,
          order,
        ),
      );

      this.orderGateway.emitOrderUpdated(businessId, {
        ...order,
        status: derivedStatus,
      });
    }

    return {
      message: `${updatedItemIds.length} item(s) status updated`,
      order,
    };
  }

  async removeItemFromOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    itemId: string,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    if (existing.status !== 'active') {
      throw new BadRequestException('Cannot modify a non-active order');
    }

    const items = existing.items as unknown as OrderItem[];
    const itemToRemove = items.find((i) => i.id === itemId);

    if (!itemToRemove) {
      throw new NotFoundException('Item not found in order');
    }

    const now = new Date().toISOString();
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    const filteredItems = items.filter((i) => i.id !== itemId);

    if (filteredItems.length === 0) {
      throw new BadRequestException(
        'Cannot remove the last item. Cancel the order instead.',
      );
    }

    // Recalculate pricing
    const existingPricing = existing.pricing as unknown as OrderPricing;
    const pricing = this.calculatePricing(
      filteredItems,
      existingPricing.taxRate,
      existingPricing.discountType
        ? {
            type: existingPricing.discountType,
            value: existingPricing.discountValue,
          }
        : undefined,
      existingPricing.serviceCharge,
    );

    // Add audit entry
    auditTrail.push({
      action: 'order.item_removed',
      performedBy: staffId,
      performedAt: now,
      details: { itemId, itemName: itemToRemove.name },
    });

    const amountPaid =
      Number(existingPricing.total) - Number(existing.balanceDue);
    const newBalanceDue = Math.max(0, pricing.total - amountPaid);

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        items: filteredItems as unknown as object[],
        pricing: pricing as unknown as object,
        balanceDue: newBalanceDue,
        auditTrail: auditTrail as unknown as object[],
      },
      include: {
        table: true,
      },
    });

    this.orderGateway.emitOrderUpdated(businessId, order);

    return { message: 'Item removed from order', order };
  }

  async cancelItem(
    businessId: string,
    orderId: string,
    staffId: string,
    itemId: string,
    dto: CancelItemDto,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    const modifiableStatuses = ['active', 'preparing', 'ready'];
    if (!modifiableStatuses.includes(existing.status)) {
      throw new BadRequestException(
        `Cannot cancel items on an order with status '${existing.status}'`,
      );
    }

    const items = existing.items as unknown as OrderItem[];
    const itemIndex = items.findIndex((i) => i.id === itemId);

    if (itemIndex === -1) {
      throw new NotFoundException('Item not found in order');
    }

    if (items[itemIndex].status === 'cancelled') {
      throw new BadRequestException('Item is already cancelled');
    }

    if (items[itemIndex].status === 'served') {
      throw new BadRequestException('Cannot cancel a served item');
    }

    const now = new Date().toISOString();
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    // Mark item as cancelled with reason
    items[itemIndex].status = 'cancelled';
    items[itemIndex].cancellationReason = dto.reason;
    items[itemIndex].cancellationNote = dto.note;
    items[itemIndex].cancelledBy = staffId;
    items[itemIndex].cancelledAt = now;

    // Recalculate pricing excluding cancelled items
    const activeItems = items.filter((i) => i.status !== 'cancelled');
    const existingPricing = existing.pricing as unknown as OrderPricing;

    let newPricing: OrderPricing;
    if (activeItems.length === 0) {
      newPricing = {
        subtotal: 0,
        taxRate: 0,
        taxAmount: 0,
        discountAmount: 0,
        total: 0,
      };
    } else {
      const discount =
        existingPricing.discountType && existingPricing.discountValue
          ? {
              type: existingPricing.discountType,
              value: existingPricing.discountValue,
            }
          : undefined;
      newPricing = this.calculatePricing(
        activeItems,
        existingPricing.taxRate,
        discount,
        existingPricing.serviceCharge,
      );
    }

    auditTrail.push({
      action: 'order.item_cancelled',
      performedBy: staffId,
      performedAt: now,
      details: {
        itemId,
        itemName: items[itemIndex].name,
        reason: dto.reason,
        note: dto.note,
      },
    });

    const amountPaid =
      Number(existingPricing.total) - Number(existing.balanceDue);
    const newBalanceDue =
      activeItems.length === 0 ? 0 : Math.max(0, newPricing.total - amountPaid);

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        items: items as unknown as object[],
        pricing: newPricing as unknown as object,
        balanceDue: newBalanceDue,
        auditTrail: auditTrail as unknown as object[],
      },
      include: { table: true },
    });

    this.orderGateway.emitItemStatusChanged(businessId, {
      orderId,
      itemId,
      status: 'cancelled',
      order,
    });

    // Auto-cancel order when all items are cancelled
    if (activeItems.length === 0 && existing.status !== 'cancelled') {
      const cancelTimestamps =
        existing.timestamps as unknown as OrderTimestamps;
      cancelTimestamps.cancelledAt = new Date().toISOString();

      await this.prisma.order.update({
        where: { id: orderId },
        data: {
          status: 'cancelled',
          balanceDue: 0,
          timestamps: cancelTimestamps as unknown as object,
        },
      });

      if (existing.tableId) {
        try {
          await this.tableService.endSession(
            businessId,
            existing.tableId,
            staffId,
          );
        } catch (err) {
          this.logger.warn(`Failed to end table session: ${err}`);
        }
      }

      this.orderGateway.emitOrderUpdated(businessId, {
        ...order,
        status: 'cancelled',
      });

      return {
        message: 'Item cancelled',
        order: { ...order, status: 'cancelled' },
      };
    }

    // Auto-advance order status after cancellation
    const derivedStatus = this.deriveOrderStatus(items, existing.status);
    if (derivedStatus) {
      const timestamps = existing.timestamps as unknown as OrderTimestamps;
      const statusNow = new Date().toISOString();
      if (derivedStatus === 'preparing') timestamps.preparingAt = statusNow;
      else if (derivedStatus === 'ready') timestamps.readyAt = statusNow;
      else if (derivedStatus === 'serving') timestamps.servingAt = statusNow;

      await this.prisma.order.update({
        where: { id: orderId },
        data: {
          status: derivedStatus,
          timestamps: timestamps as unknown as object,
        },
      });
    }

    return { message: 'Item cancelled', order };
  }

  async transferOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: TransferOrderDto,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      include: { table: true },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.status === 'completed' || order.status === 'cancelled') {
      throw new BadRequestException(`Cannot transfer a ${order.status} order`);
    }

    if (!order.tableId) {
      throw new BadRequestException('Order is not assigned to a table');
    }

    if (order.tableId === dto.targetTableId) {
      throw new BadRequestException('Order is already on this table');
    }

    const targetTable = await this.tableService.findByIdOrFail(
      businessId,
      dto.targetTableId,
    );

    if (
      targetTable.status !== 'available' &&
      targetTable.status !== 'reserved'
    ) {
      throw new BadRequestException(
        `Target table is ${targetTable.status}, must be available or reserved`,
      );
    }

    const sourceTableId = order.tableId;
    const now = new Date().toISOString();
    const auditTrail = order.auditTrail as unknown as OrderAuditEntry[];

    auditTrail.push({
      action: 'order.transferred',
      performedBy: staffId,
      performedAt: now,
      details: {
        fromTableId: sourceTableId,
        fromTableNumber: order.tableNumber,
        toTableId: dto.targetTableId,
        toTableNumber: targetTable.tableNumber,
      },
    });

    const updated = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        tableId: dto.targetTableId,
        tableNumber: targetTable.tableNumber,
        auditTrail: auditTrail as unknown as object[],
      },
      include: { table: true },
    });

    // End source table session, start target table session
    await this.tableService.endSession(businessId, sourceTableId, staffId);
    await this.tableService.startSession(
      businessId,
      dto.targetTableId,
      {
        orderId: order.id,
        orderNumber: order.orderNumber,
        customerCount: (order.customerInfo as any)?.guestCount || 1,
      },
      staffId,
      order.staffName || 'Staff',
    );

    this.orderGateway.emitOrderUpdated(businessId, updated);

    return { message: 'Order transferred', order: updated };
  }

  async mergeOrders(
    businessId: string,
    targetOrderId: string,
    staffId: string,
    dto: MergeOrderDto,
  ) {
    const targetOrder = await this.prisma.order.findFirst({
      where: { id: targetOrderId, restaurantId: businessId, deletedAt: null },
      include: { table: true },
    });

    if (!targetOrder) {
      throw new NotFoundException('Target order not found');
    }

    const sourceOrder = await this.prisma.order.findFirst({
      where: {
        id: dto.sourceOrderId,
        restaurantId: businessId,
        deletedAt: null,
      },
      include: { table: true },
    });

    if (!sourceOrder) {
      throw new NotFoundException('Source order not found');
    }

    if (targetOrderId === dto.sourceOrderId) {
      throw new BadRequestException('Cannot merge an order with itself');
    }

    for (const o of [targetOrder, sourceOrder]) {
      if (o.status === 'completed' || o.status === 'cancelled') {
        throw new BadRequestException(
          `Order ${o.orderNumber} is ${o.status} and cannot be merged`,
        );
      }
    }

    const now = new Date().toISOString();
    const sourceItems = sourceOrder.items as unknown as OrderItem[];
    const targetItems = targetOrder.items as unknown as OrderItem[];
    const mergedItems = [...targetItems, ...sourceItems];

    // Recalculate pricing for merged order
    const activeItems = mergedItems.filter((i) => i.status !== 'cancelled');
    const existingPricing = targetOrder.pricing as unknown as OrderPricing;
    const discount =
      existingPricing.discountType && existingPricing.discountValue
        ? {
            type: existingPricing.discountType,
            value: existingPricing.discountValue,
          }
        : undefined;

    const newPricing = this.calculatePricing(
      activeItems,
      existingPricing.taxRate,
      discount,
      existingPricing.serviceCharge,
    );

    const targetAudit = targetOrder.auditTrail as unknown as OrderAuditEntry[];
    const sourceAudit = sourceOrder.auditTrail as unknown as OrderAuditEntry[];

    targetAudit.push({
      action: 'order.merged_in',
      performedBy: staffId,
      performedAt: now,
      details: {
        sourceOrderId: sourceOrder.id,
        sourceOrderNumber: sourceOrder.orderNumber,
        itemsMerged: sourceItems.length,
      },
    });

    sourceAudit.push({
      action: 'order.merged_out',
      performedBy: staffId,
      performedAt: now,
      details: {
        targetOrderId: targetOrder.id,
        targetOrderNumber: targetOrder.orderNumber,
      },
    });

    const sourcePricing = sourceOrder.pricing as unknown as OrderPricing;
    const amountPaidTarget =
      Number(existingPricing.total) - Number(targetOrder.balanceDue);
    const amountPaidSource =
      Number(sourcePricing.total) - Number(sourceOrder.balanceDue);
    const mergedBalanceDue = Math.max(
      0,
      newPricing.total - amountPaidTarget - amountPaidSource,
    );

    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.order.update({
        where: { id: targetOrderId },
        data: {
          items: mergedItems as unknown as object[],
          pricing: newPricing as unknown as object,
          balanceDue: mergedBalanceDue,
          auditTrail: targetAudit as unknown as object[],
        },
        include: { table: true },
      });

      const sourceTimestamps =
        sourceOrder.timestamps as unknown as OrderTimestamps;
      sourceTimestamps.cancelledAt = now;

      await tx.order.update({
        where: { id: dto.sourceOrderId },
        data: {
          status: 'cancelled',
          timestamps: sourceTimestamps as unknown as object,
          auditTrail: sourceAudit as unknown as object[],
        },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: staffId,
          action: 'order.merge',
          resource: 'order',
          resourceId: targetOrderId,
          details: {
            sourceOrderId: sourceOrder.id,
            sourceOrderNumber: sourceOrder.orderNumber,
            targetOrderNumber: targetOrder.orderNumber,
          } as object,
        },
      });

      return updated;
    });

    // End source table session
    if (sourceOrder.tableId) {
      try {
        await this.tableService.endSession(
          businessId,
          sourceOrder.tableId,
          staffId,
        );
      } catch (err) {
        this.logger.warn(`Failed to end source table session: ${err}`);
      }
    }

    this.orderGateway.emitOrderUpdated(businessId, result);

    return { message: 'Orders merged', order: result };
  }

  async splitOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    staffName: string,
    dto: SplitOrderDto,
  ) {
    const sourceOrder = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      include: { table: true },
    });

    if (!sourceOrder) {
      throw new NotFoundException('Order not found');
    }

    const modifiableStatuses = ['active', 'preparing', 'ready'];
    if (!modifiableStatuses.includes(sourceOrder.status)) {
      throw new BadRequestException(
        `Cannot split a ${sourceOrder.status} order`,
      );
    }

    const targetTable = await this.tableService.findByIdOrFail(
      businessId,
      dto.targetTableId,
    );

    if (
      targetTable.status !== 'available' &&
      targetTable.status !== 'reserved'
    ) {
      throw new BadRequestException(
        `Target table is ${targetTable.status}, must be available or reserved`,
      );
    }

    const allItems = sourceOrder.items as unknown as OrderItem[];
    const itemsToMove = allItems.filter((i) => dto.itemIds.includes(i.id));
    const itemsToKeep = allItems.filter((i) => !dto.itemIds.includes(i.id));

    if (itemsToMove.length === 0) {
      throw new BadRequestException('No matching items found to split');
    }

    // If all items are being moved, treat as transfer instead
    if (itemsToKeep.length === 0) {
      return this.transferOrder(businessId, orderId, staffId, {
        targetTableId: dto.targetTableId,
      });
    }

    const now = new Date().toISOString();
    const existingPricing = sourceOrder.pricing as unknown as OrderPricing;
    const discountConfig =
      existingPricing.discountType && existingPricing.discountValue
        ? {
            type: existingPricing.discountType,
            value: existingPricing.discountValue,
          }
        : undefined;

    // Recalculate pricing for both orders
    const keepActive = itemsToKeep.filter((i) => i.status !== 'cancelled');
    const moveActive = itemsToMove.filter((i) => i.status !== 'cancelled');

    const sourcePricing = this.calculatePricing(
      keepActive,
      existingPricing.taxRate,
      discountConfig,
      existingPricing.serviceCharge,
    );

    const newPricing = this.calculatePricing(
      moveActive,
      existingPricing.taxRate,
      undefined,
      0,
    );

    const sourceAudit = sourceOrder.auditTrail as unknown as OrderAuditEntry[];

    const result = await this.prisma.$transaction(async (tx) => {
      sourceAudit.push({
        action: 'order.split_out',
        performedBy: staffId,
        performedAt: now,
        details: {
          itemIds: dto.itemIds,
          targetTableId: dto.targetTableId,
          targetTableNumber: targetTable.tableNumber,
        },
      });

      const updatedSource = await tx.order.update({
        where: { id: orderId },
        data: {
          items: itemsToKeep as unknown as object[],
          pricing: sourcePricing as unknown as object,
          balanceDue: sourcePricing.total,
          auditTrail: sourceAudit as unknown as object[],
        },
        include: { table: true },
      });

      const newOrderNumber = generateOrderNumber();
      const newOrder = await tx.order.create({
        data: {
          orderNumber: newOrderNumber,
          restaurantId: businessId,
          // Inherit from the order being split, not the outlet's current
          // setting -- a split must never reinterpret the money it carries.
          currency: sourceOrder.currency,
          customerId: sourceOrder.customerId,
          tableId: dto.targetTableId,
          tableNumber: targetTable.tableNumber,
          staffId,
          staffName,
          orderType: sourceOrder.orderType,
          customerInfo: sourceOrder.customerInfo as object,
          items: itemsToMove as unknown as object[],
          pricing: newPricing as unknown as object,
          discountsApplied: [],
          paymentStatus: 'pending',
          balanceDue: newPricing.total,
          status: sourceOrder.status,
          priority: sourceOrder.priority,
          timestamps: { placedAt: now } as object,
          auditTrail: [
            {
              action: 'order.split_in',
              performedBy: staffId,
              performedAt: now,
              details: {
                sourceOrderId: sourceOrder.id,
                sourceOrderNumber: sourceOrder.orderNumber,
              },
            },
          ] as object[],
        },
        include: { table: true },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: staffId,
          action: 'order.split',
          resource: 'order',
          resourceId: orderId,
          details: {
            sourceOrderNumber: sourceOrder.orderNumber,
            newOrderNumber,
            itemCount: itemsToMove.length,
            targetTableNumber: targetTable.tableNumber,
          } as object,
        },
      });

      return { updatedSource, newOrder };
    });

    // Start session on target table
    await this.tableService.startSession(
      businessId,
      dto.targetTableId,
      {
        orderId: result.newOrder.id,
        orderNumber: result.newOrder.orderNumber,
        customerCount: 1,
      },
      staffId,
      staffName,
    );

    this.orderGateway.emitOrderUpdated(businessId, result.updatedSource);
    this.orderGateway.emitOrderCreated(businessId, result.newOrder);

    return {
      message: 'Order split',
      sourceOrder: result.updatedSource,
      newOrder: result.newOrder,
    };
  }

  async applyDiscount(
    businessId: string,
    orderId: string,
    staffId: string,
    dto: ApplyDiscountDto,
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    if (existing.status !== 'active') {
      throw new BadRequestException('Cannot modify a non-active order');
    }

    const now = new Date().toISOString();
    const items = existing.items as unknown as OrderItem[];
    const existingPricing = existing.pricing as unknown as OrderPricing;
    const discountsApplied =
      existing.discountsApplied as unknown as OrderDiscount[];
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    // Calculate new pricing with discount
    const pricing = this.calculatePricing(
      items,
      existingPricing.taxRate,
      { type: dto.type, value: dto.value },
      existingPricing.serviceCharge,
    );

    // Add to discounts array
    discountsApplied.push({
      id: uuidv4(),
      code: dto.code,
      type: dto.type,
      value: dto.value,
      amount: pricing.discountAmount,
      reason: dto.reason,
    });

    // Add audit entry
    auditTrail.push({
      action: 'order.discount_applied',
      performedBy: staffId,
      performedAt: now,
      details: {
        type: dto.type,
        value: dto.value,
        amount: pricing.discountAmount,
      },
    });

    const amountPaid =
      Number(existingPricing.total) - Number(existing.balanceDue);
    const newBalanceDue = Math.max(0, pricing.total - amountPaid);

    const order = await this.prisma.order.update({
      where: { id: orderId },
      data: {
        pricing: pricing as unknown as object,
        discountsApplied: discountsApplied as unknown as object[],
        balanceDue: newBalanceDue,
        auditTrail: auditTrail as unknown as object[],
      },
      include: {
        table: true,
      },
    });

    this.orderGateway.emitOrderUpdated(businessId, order);

    return { message: 'Discount applied', order };
  }

  async getOrdersByTable(businessId: string, tableId: string) {
    const orders = await this.prisma.order.findMany({
      where: {
        restaurantId: businessId,
        tableId,
        status: 'active',
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      include: {
        staff: {
          select: { id: true, name: true, email: true },
        },
      },
    });

    return { orders };
  }

  async getOrderStats(businessId: string, date?: Date, period?: string) {
    let startOfDay: Date;
    let endOfDay: Date;

    if (period && !date) {
      const now = new Date();
      endOfDay = new Date(now);
      endOfDay.setHours(23, 59, 59, 999);
      startOfDay = new Date(now);
      startOfDay.setHours(0, 0, 0, 0);

      switch (period) {
        case 'yesterday':
          startOfDay.setDate(startOfDay.getDate() - 1);
          endOfDay.setDate(endOfDay.getDate() - 1);
          break;
        case 'week':
          startOfDay.setDate(startOfDay.getDate() - 7);
          break;
        case 'month':
          startOfDay.setMonth(startOfDay.getMonth() - 1);
          break;
        case 'quarter':
          startOfDay.setMonth(startOfDay.getMonth() - 3);
          break;
        case 'year':
          startOfDay.setFullYear(startOfDay.getFullYear() - 1);
          break;
        // 'today' or default: keep as-is (today only)
      }
    } else {
      startOfDay = date
        ? new Date(new Date(date).setHours(0, 0, 0, 0))
        : new Date(new Date().setHours(0, 0, 0, 0));
      endOfDay = new Date(startOfDay);
      endOfDay.setDate(endOfDay.getDate() + 1);
    }

    const result = await this.prisma.$queryRaw<
      [
        {
          total: bigint;
          completed_paid: bigint;
          completed: bigint;
          cancelled: bigint;
          active: bigint;
          total_revenue: Prisma.Decimal;
        },
      ]
    >`
      SELECT
        COUNT(*) as total,
        COUNT(*) FILTER (WHERE status = 'completed' AND payment_status = 'paid') as completed_paid,
        COUNT(*) FILTER (WHERE status = 'completed') as completed,
        COUNT(*) FILTER (WHERE status = 'cancelled') as cancelled,
        COUNT(*) FILTER (WHERE status = 'active') as active,
        COALESCE(SUM((pricing->>'total')::numeric) FILTER (WHERE status = 'completed' AND payment_status = 'paid'), 0) as total_revenue
      FROM orders
      WHERE restaurant_id = ${businessId}
        AND deleted_at IS NULL
        AND created_at >= ${startOfDay} AND created_at < ${endOfDay}
    `;

    const row = result[0];
    const totalRevenue = Number(row?.total_revenue ?? 0);
    const completedOrders = Number(row?.completed ?? 0);

    return {
      stats: {
        totalOrders: Number(row?.total ?? 0),
        activeOrders: Number(row?.active ?? 0),
        completedOrders,
        cancelledOrders: Number(row?.cancelled ?? 0),
        totalRevenue,
        averageOrderValue:
          completedOrders > 0 ? totalRevenue / completedOrders : 0,
      },
    };
  }

  async getTopSellingItems(
    businessId: string,
    limit: number = 5,
    days: number = 7,
  ) {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    startDate.setHours(0, 0, 0, 0);

    const rows = await this.prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        category: string;
        quantity_sold: Prisma.Decimal;
        revenue: Prisma.Decimal;
      }>
    >`
      SELECT
        COALESCE(item->>'menuItemId', item->>'id', 'unknown') as id,
        COALESCE(item->>'name', 'Unknown') as name,
        COALESCE(item->>'category', 'Menu Item') as category,
        SUM(COALESCE((item->>'quantity')::int, 1)) as quantity_sold,
        SUM(COALESCE((item->>'totalPrice')::numeric, 0)) as revenue
      FROM orders, jsonb_array_elements(items) as item
      WHERE restaurant_id = ${businessId}
        AND status = 'completed'
        AND deleted_at IS NULL
        AND created_at >= ${startDate}
      GROUP BY item->>'menuItemId', item->>'id', item->>'name', item->>'category'
      ORDER BY quantity_sold DESC
      LIMIT ${limit}
    `;

    return {
      items: rows.map((row) => ({
        id: row.id,
        name: row.name,
        category: row.category,
        quantitySold: Number(row.quantity_sold),
        revenue: Number(row.revenue),
      })),
    };
  }

  async getPeakHours(businessId: string, days: number = 7) {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    startDate.setHours(0, 0, 0, 0);

    const rows = await this.prisma.$queryRaw<
      Array<{
        hour_value: number;
        order_count: bigint;
        revenue: Prisma.Decimal;
      }>
    >`
      SELECT
        EXTRACT(HOUR FROM created_at)::int as hour_value,
        COUNT(*) as order_count,
        COALESCE(SUM((pricing->>'total')::numeric), 0) as revenue
      FROM orders
      WHERE restaurant_id = ${businessId}
        AND status = 'completed'
        AND deleted_at IS NULL
        AND created_at >= ${startDate}
      GROUP BY EXTRACT(HOUR FROM created_at)
      ORDER BY order_count DESC
      LIMIT 6
    `;

    const formatHour = (hour: number): string => {
      const period = hour >= 12 ? 'PM' : 'AM';
      const displayHour = hour % 12 || 12;
      return `${displayHour}:00 ${period}`;
    };

    return {
      hours: rows.map((row) => ({
        hour: formatHour(row.hour_value),
        hourValue: row.hour_value,
        orderCount: Number(row.order_count),
        revenue: Number(row.revenue),
      })),
    };
  }

  async getRevenueTrends(businessId: string, days: number = 30) {
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);
    startDate.setHours(0, 0, 0, 0);

    const rows = await this.prisma.$queryRaw<
      Array<{ date: string; revenue: Prisma.Decimal; orders: bigint }>
    >`
      SELECT
        DATE(created_at)::text as date,
        COALESCE(SUM((pricing->>'total')::numeric), 0) as revenue,
        COUNT(*) as orders
      FROM orders
      WHERE restaurant_id = ${businessId}
        AND status = 'completed'
        AND payment_status = 'paid'
        AND deleted_at IS NULL
        AND created_at >= ${startDate}
      GROUP BY DATE(created_at)
      ORDER BY date
    `;

    return {
      trends: rows.map((row) => ({
        date: row.date,
        revenue: Number(row.revenue),
        orders: Number(row.orders),
      })),
    };
  }

  async softDelete(
    businessId: string,
    orderId: string,
    staffId: string,
    context?: { ipAddress?: string; userAgent?: string },
  ) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    if (existing.status === 'active') {
      throw new BadRequestException(
        'Cannot delete an active order. Cancel it first.',
      );
    }

    const order = await this.prisma.$transaction(async (tx) => {
      const deleted = await tx.order.update({
        where: { id: orderId },
        data: { deletedAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          restaurantId: businessId,
          userId: staffId,
          action: 'order.delete',
          resource: 'order',
          resourceId: orderId,
          details: { orderNumber: existing.orderNumber } as object,
          ipAddress: context?.ipAddress,
          userAgent: context?.userAgent,
        },
      });

      return deleted;
    });

    return { message: 'Order deleted successfully', order };
  }

  async reprintKot(businessId: string, orderId: string, staffId: string) {
    const existing = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      include: {
        table: true,
        staff: { select: { id: true, name: true, email: true } },
      },
    });

    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    const now = new Date().toISOString();
    const auditTrail = existing.auditTrail as unknown as OrderAuditEntry[];

    auditTrail.push({
      action: 'order.kot_reprinted',
      performedBy: staffId,
      performedAt: now,
      details: {},
    });

    await this.prisma.order.update({
      where: { id: orderId },
      data: {
        auditTrail: auditTrail as unknown as object[],
      },
    });

    // Return the order data formatted for KOT printing
    return {
      message: 'KOT reprint logged',
      kot: {
        orderNumber: existing.orderNumber,
        tableNumber: existing.tableNumber,
        staffName: existing.staffName,
        orderType: existing.orderType,
        items: (existing.items as unknown as any[]).filter(
          (item: any) => item.status !== 'cancelled',
        ),
        createdAt: existing.createdAt,
        reprintedAt: now,
        isReprint: true,
      },
    };
  }

  async acceptQrOrder(businessId: string, orderId: string, staffId: string) {
    return this.updateOrderStatus(businessId, orderId, staffId, {
      status: 'active',
      reason: 'QR order accepted',
    });
  }

  async rejectQrOrder(
    businessId: string,
    orderId: string,
    staffId: string,
    reason?: string,
  ) {
    return this.updateOrderStatus(businessId, orderId, staffId, {
      status: 'cancelled',
      reason: reason || 'QR order rejected',
    });
  }

  async getThermalReceiptData(
    businessId: string,
    orderId: string,
  ): Promise<Buffer> {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, restaurantId: businessId, deletedAt: null },
      include: {
        table: true,
        staff: { select: { id: true, name: true } },
        payments: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
        restaurant: {
          select: {
            name: true,
            address: true,
            contact: true,
            businessInfo: true,
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const items = order.items as unknown as OrderItem[];
    const pricing = order.pricing as unknown as OrderPricing;
    const address = order.restaurant.address as {
      street?: string;
      city?: string;
      state?: string;
      zip?: string;
    } | null;
    const contact = order.restaurant.contact as { phone?: string } | null;
    const businessInfo = order.restaurant.businessInfo as {
      gstin?: string;
      taxId?: string;
    } | null;

    const latestPayment = order.payments[0];
    const paymentMethod = latestPayment?.method || 'cash';
    const amountPaid = latestPayment
      ? Number(latestPayment.amount)
      : pricing.total;
    const paymentReceipt = latestPayment?.receipt as { change?: number } | null;

    const receiptData: ReceiptData = {
      businessName: order.restaurant.name,
      businessAddress: address
        ? [address.street, address.city, address.state, address.zip]
            .filter(Boolean)
            .join(', ')
        : undefined,
      businessPhone: contact?.phone,
      gstin: businessInfo?.gstin || businessInfo?.taxId,
      receiptNumber: order.invoiceNumber || order.orderNumber,
      tableName: order.tableNumber || order.table?.displayName,
      captainName: order.staffName || order.staff?.name,
      items: items
        .filter((item) => item.status !== 'cancelled')
        .map((item) => ({
          name: item.name,
          quantity: item.quantity,
          price: item.basePrice,
          modifiers: item.modifiers
            ? [
                item.modifiers.size?.name,
                item.modifiers.spiceLevel?.name,
                ...(item.modifiers.addOns?.map((a) => a.name) || []),
              ]
                .filter(Boolean)
                .join(', ') || undefined
            : undefined,
        })),
      subtotal: pricing.subtotal,
      taxBreakdown: pricing.taxBreakdown?.componentTotals
        ? Object.entries(pricing.taxBreakdown.componentTotals).map(
            ([name, amount]: [string, number]) => ({ name, amount }),
          )
        : undefined,
      discount:
        pricing.discountAmount > 0
          ? { label: 'Discount', amount: pricing.discountAmount }
          : undefined,
      total: pricing.total,
      paymentMethod,
      amountPaid,
      change: paymentReceipt?.change,
      timestamp: order.createdAt,
    };

    const encoded = this.printService.generateReceipt(receiptData);
    return Buffer.from(encoded);
  }
}

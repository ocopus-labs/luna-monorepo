import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const MAX_ORDER_LIMIT = 50;
const DEFAULT_ORDER_LIMIT = 20;

@Injectable()
export class CustomerMeService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(endCustomerId: string) {
    const ec = await this.prisma.endCustomer.findUnique({
      where: { id: endCustomerId },
      select: {
        id: true,
        email: true,
        name: true,
        image: true,
        phoneNumber: true,
        phoneNumberVerified: true,
        createdAt: true,
      },
    });
    if (!ec) throw new NotFoundException('End-customer not found');
    return ec;
  }

  async getLoyalty(endCustomerId: string) {
    const customers = await this.prisma.customer.findMany({
      where: { endCustomerId },
      select: {
        id: true,
        restaurantId: true,
        restaurant: { select: { name: true, slug: true } },
        loyaltyAccount: { select: { points: true, tier: true } },
      },
    });
    return customers
      .filter((c) => c.loyaltyAccount !== null)
      .map((c) => ({
        customerId: c.id,
        restaurantId: c.restaurantId,
        restaurantName: c.restaurant.name,
        restaurantSlug: c.restaurant.slug,
        points: c.loyaltyAccount.points,
        tier: c.loyaltyAccount.tier,
      }));
  }

  async getOrders(
    endCustomerId: string,
    opts: { slug?: string; cursor?: string; limit?: number },
  ) {
    const limit = Math.min(opts.limit ?? DEFAULT_ORDER_LIMIT, MAX_ORDER_LIMIT);

    const customers = await this.prisma.customer.findMany({
      where: {
        endCustomerId,
        ...(opts.slug ? { restaurant: { slug: opts.slug } } : {}),
      },
      select: { id: true, restaurant: { select: { slug: true, name: true } } },
    });

    const customerIds = customers.map((c) => c.id);
    if (customerIds.length === 0) return { orders: [], nextCursor: null };

    // Build a map from customerId -> restaurant for O(1) enrichment per order
    const restaurantByCustomerId = new Map(
      customers.map((c) => [c.id, c.restaurant]),
    );

    const orders = await this.prisma.order.findMany({
      where: { customerId: { in: customerIds } },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
      select: {
        id: true,
        orderNumber: true,
        status: true,
        paymentStatus: true,
        orderChannel: true,
        items: true,
        pricing: true,
        createdAt: true,
        restaurantId: true,
        customerId: true,
      },
    });

    const hasMore = orders.length > limit;
    const page = hasMore ? orders.slice(0, limit) : orders;

    return {
      orders: page.map((o) => ({
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        paymentStatus: o.paymentStatus,
        orderChannel: o.orderChannel,
        items: o.items,
        pricing: o.pricing,
        createdAt: o.createdAt,
        restaurantId: o.restaurantId,
        restaurant: o.customerId
          ? (restaurantByCustomerId.get(o.customerId) ?? null)
          : null,
      })),
      nextCursor: hasMore ? page[page.length - 1].id : null,
    };
  }

  async listSessions(endCustomerId: string, currentSessionId?: string) {
    const sessions = await this.prisma.endCustomerSession.findMany({
      where: { endCustomerId, expiresAt: { gt: new Date() } },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        expiresAt: true,
        ipAddress: true,
        userAgent: true,
      },
    });
    return sessions.map((s) => ({ ...s, current: s.id === currentSessionId }));
  }

  async revokeSession(endCustomerId: string, sessionId: string) {
    const result = await this.prisma.endCustomerSession.deleteMany({
      where: { id: sessionId, endCustomerId },
    });
    if (result.count === 0) throw new NotFoundException('Session not found');
    return { revoked: true };
  }

  // ==================== Saved addresses ====================

  async listAddresses(endCustomerId: string) {
    const addresses = await this.prisma.endCustomerAddress.findMany({
      where: { endCustomerId },
      orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
      select: ADDRESS_SELECT,
    });
    return { addresses };
  }

  async createAddress(endCustomerId: string, dto: AddressInput) {
    // First address is default automatically; explicit isDefault clears others.
    const count = await this.prisma.endCustomerAddress.count({
      where: { endCustomerId },
    });
    const makeDefault = dto.isDefault === true || count === 0;

    const address = await this.prisma.$transaction(async (tx) => {
      if (makeDefault) {
        await tx.endCustomerAddress.updateMany({
          where: { endCustomerId, isDefault: true },
          data: { isDefault: false },
        });
      }
      return tx.endCustomerAddress.create({
        data: { ...dto, isDefault: makeDefault, endCustomerId },
        select: ADDRESS_SELECT,
      });
    });
    return { address };
  }

  async updateAddress(
    endCustomerId: string,
    addressId: string,
    dto: Partial<AddressInput>,
  ) {
    await this.assertOwnedAddress(endCustomerId, addressId);

    const address = await this.prisma.$transaction(async (tx) => {
      if (dto.isDefault === true) {
        await tx.endCustomerAddress.updateMany({
          where: { endCustomerId, isDefault: true, id: { not: addressId } },
          data: { isDefault: false },
        });
      }
      return tx.endCustomerAddress.update({
        where: { id: addressId },
        data: dto,
        select: ADDRESS_SELECT,
      });
    });
    return { address };
  }

  async setDefaultAddress(endCustomerId: string, addressId: string) {
    await this.assertOwnedAddress(endCustomerId, addressId);
    await this.prisma.$transaction([
      this.prisma.endCustomerAddress.updateMany({
        where: { endCustomerId, isDefault: true, id: { not: addressId } },
        data: { isDefault: false },
      }),
      this.prisma.endCustomerAddress.update({
        where: { id: addressId },
        data: { isDefault: true },
      }),
    ]);
    return { updated: true };
  }

  async deleteAddress(endCustomerId: string, addressId: string) {
    const existing = await this.assertOwnedAddress(endCustomerId, addressId);
    await this.prisma.endCustomerAddress.delete({ where: { id: addressId } });

    // If the removed address was the default, promote the newest remaining one.
    if (existing.isDefault) {
      const next = await this.prisma.endCustomerAddress.findFirst({
        where: { endCustomerId },
        orderBy: { updatedAt: 'desc' },
        select: { id: true },
      });
      if (next) {
        await this.prisma.endCustomerAddress.update({
          where: { id: next.id },
          data: { isDefault: true },
        });
      }
    }
    return { deleted: true };
  }

  private async assertOwnedAddress(endCustomerId: string, addressId: string) {
    const address = await this.prisma.endCustomerAddress.findFirst({
      where: { id: addressId, endCustomerId },
      select: { id: true, isDefault: true },
    });
    if (!address) throw new NotFoundException('Address not found');
    return address;
  }

  // ==================== Reorder ====================

  /**
   * Reconcile a past order's items against the restaurant's current menu so the
   * client can rehydrate its cart. Uses live prices/availability; items that no
   * longer exist or are unavailable are returned separately as `unavailable`.
   * Modifiers are intentionally dropped — their prices/availability may have
   * drifted, so the customer re-customizes in the cart.
   */
  async reorder(endCustomerId: string, orderId: string) {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, items: true, customerId: true, restaurantId: true },
    });
    if (!order?.customerId) throw new NotFoundException('Order not found');

    // Authz: the order's customer profile must belong to this end customer.
    const customer = await this.prisma.customer.findFirst({
      where: { id: order.customerId, endCustomerId },
      select: { restaurant: { select: { slug: true, name: true } } },
    });
    if (!customer) throw new NotFoundException('Order not found');

    const menuData = await this.prisma.menuItem.findFirst({
      where: { restaurantId: order.restaurantId },
      orderBy: { createdAt: 'asc' },
      select: { categories: true },
    });
    const menuJson = menuData?.categories as { items?: MenuJsonItem[] } | null;
    const menuMap = new Map<string, MenuJsonItem>();
    for (const mi of menuJson?.items ?? []) menuMap.set(mi.id, mi);

    const orderItems = (
      Array.isArray(order.items) ? order.items : []
    ) as OrderItemJson[];

    const items: ReorderCartItem[] = [];
    const unavailable: { name: string }[] = [];

    for (const it of orderItems) {
      const mi = it.menuItemId ? menuMap.get(it.menuItemId) : undefined;
      if (!mi || mi.isAvailable === false) {
        unavailable.push({ name: it.name || mi?.name || 'Item' });
        continue;
      }
      items.push({
        menuItemId: mi.id,
        name: mi.name,
        image: mi.image ?? undefined,
        quantity: Math.max(1, Math.min(50, Math.floor(it.quantity || 1))),
        basePrice: mi.price,
        unitPrice: mi.price,
      });
    }

    return {
      slug: customer.restaurant.slug,
      restaurantName: customer.restaurant.name,
      items,
      unavailable,
    };
  }
}

const ADDRESS_SELECT = {
  id: true,
  label: true,
  contactName: true,
  contactPhone: true,
  line1: true,
  line2: true,
  landmark: true,
  city: true,
  state: true,
  pincode: true,
  latitude: true,
  longitude: true,
  isDefault: true,
  createdAt: true,
  updatedAt: true,
} as const;

type AddressInput = {
  label?: string;
  contactName?: string;
  contactPhone?: string;
  line1: string;
  line2?: string;
  landmark?: string;
  city: string;
  state?: string;
  pincode: string;
  latitude?: number;
  longitude?: number;
  isDefault?: boolean;
};

type MenuJsonItem = {
  id: string;
  name: string;
  price: number;
  image?: string | null;
  isAvailable?: boolean;
};

type OrderItemJson = {
  menuItemId?: string;
  name?: string;
  quantity?: number;
};

type ReorderCartItem = {
  menuItemId: string;
  name: string;
  image?: string;
  quantity: number;
  basePrice: number;
  unitPrice: number;
};

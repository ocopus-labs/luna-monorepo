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
}

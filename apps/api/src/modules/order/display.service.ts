import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { assertBusinessPubliclyUsable } from 'src/lib/common';

/**
 * BE-ORD-07: how long a collected order stays on the hall board's
 * "Picked up" column, by its `actualCompletionTime`.
 */
export const DISPLAY_RECENT_MINUTES = 30;

@Injectable()
export class DisplayService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The public display queue: order numbers and status only (no customer
   * data, ORD-FR-63). Preparing = `active` and `preparing`; Ready = `ready`
   * (and `serving`); Picked up = `completed` within the last
   * {@link DISPLAY_RECENT_MINUTES} minutes, newest first (BE-ORD-07).
   * `pending_approval` orders never show: the kitchen hasn't accepted them.
   */
  async getDisplayQueue(slug: string, now: Date = new Date()) {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: {
        id: true,
        name: true,
        logo: true,
        status: true,
      },
    });

    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(restaurant?.status);

    const since = new Date(now.getTime() - DISPLAY_RECENT_MINUTES * 60_000);
    const select = {
      id: true,
      orderNumber: true,
      dailyNumber: true,
      status: true,
      orderType: true,
      updatedAt: true,
      actualCompletionTime: true,
    } as const;
    const [open, done] = await Promise.all([
      this.prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          status: { in: ['active', 'preparing', 'ready', 'serving'] },
          deletedAt: null,
        },
        select,
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.order.findMany({
        where: {
          restaurantId: restaurant.id,
          status: 'completed',
          deletedAt: null,
          actualCompletionTime: { gte: since },
        },
        select,
        orderBy: { actualCompletionTime: 'desc' },
        take: 50,
      }),
    ]);

    return {
      businessName: restaurant.name,
      businessLogo: restaurant.logo,
      businessId: restaurant.id,
      orders: [...open, ...done].map((order) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        dailyNumber: order.dailyNumber ?? null,
        status: order.status,
        orderType: order.orderType,
        updatedAt: order.updatedAt.toISOString(),
        completedAt: order.actualCompletionTime
          ? order.actualCompletionTime.toISOString()
          : null,
      })),
    };
  }
}

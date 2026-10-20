import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { Prisma } from '@prisma/client';
import { assertBusinessPubliclyUsable } from 'src/lib/common';
import { SubmitReviewDto } from './dto/review.dto';

export interface RatingAggregate {
  avgRating: number | null;
  reviewCount: number;
}

@Injectable()
export class ReviewService {
  constructor(private readonly prisma: PrismaService) {}

  /** Resolve a public slug to a restaurant id (customer/public routes). */
  async getRestaurantIdBySlug(slug: string): Promise<string> {
    const r = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true, status: true },
    });
    // Suspended / deleted businesses are closed to the public (M4).
    assertBusinessPubliclyUsable(r?.status);
    return r.id;
  }

  // ==================== Customer (verified purchase) ====================

  /**
   * Create or update the signed-in customer's review for a menu item. The
   * customer may only review an item they actually ordered in a completed
   * order — verified here, never trusted from the client. One review per
   * (restaurant, item, customer); a repeat submit edits the existing one.
   */
  async submitReview(
    restaurantId: string,
    endCustomerId: string,
    dto: SubmitReviewDto,
  ) {
    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, restaurantId, status: 'completed' },
      select: {
        id: true,
        items: true,
        customer: { select: { endCustomerId: true } },
      },
    });
    if (!order) {
      throw new NotFoundException('Order not found or not yet completed');
    }
    if (order.customer?.endCustomerId !== endCustomerId) {
      throw new ForbiddenException('You can only review your own orders');
    }
    const items = (order.items as unknown as { menuItemId?: string }[]) || [];
    if (!items.some((i) => i.menuItemId === dto.menuItemId)) {
      throw new BadRequestException('That item is not part of this order');
    }

    return this.prisma.menuItemReview.upsert({
      where: {
        restaurantId_menuItemId_endCustomerId: {
          restaurantId,
          menuItemId: dto.menuItemId,
          endCustomerId,
        },
      },
      create: {
        restaurantId,
        menuItemId: dto.menuItemId,
        endCustomerId,
        orderId: dto.orderId,
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
      },
      update: {
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
        orderId: dto.orderId,
      },
    });
  }

  /** The signed-in customer's own reviews for a restaurant. */
  myReviews(restaurantId: string, endCustomerId: string) {
    return this.prisma.menuItemReview.findMany({
      where: { restaurantId, endCustomerId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  // ==================== Public ====================

  /** Reviews + aggregate for a single item (item detail page). */
  async listItemReviews(restaurantId: string, menuItemId: string, limit = 20) {
    const [rows, aggregate] = await Promise.all([
      this.prisma.menuItemReview.findMany({
        where: { restaurantId, menuItemId, comment: { not: null } },
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 50),
        select: {
          id: true,
          rating: true,
          comment: true,
          createdAt: true,
          endCustomer: { select: { name: true } },
        },
      }),
      this.getAggregate(restaurantId, menuItemId),
    ]);

    return {
      ...aggregate,
      reviews: rows.map((r) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
        authorName: displayName(r.endCustomer?.name),
      })),
    };
  }

  /** avg + count for one item. */
  async getAggregate(
    restaurantId: string,
    menuItemId: string,
  ): Promise<RatingAggregate> {
    const g = await this.prisma.menuItemReview.aggregate({
      where: { restaurantId, menuItemId },
      _avg: { rating: true },
      _count: { rating: true },
    });
    return {
      avgRating: g._avg.rating != null ? round1(g._avg.rating) : null,
      reviewCount: g._count.rating,
    };
  }

  /** avg + count for every rated item in a restaurant, keyed by menuItemId. */
  async getAggregates(
    restaurantId: string,
  ): Promise<Record<string, RatingAggregate>> {
    const rows = await this.prisma.menuItemReview.groupBy({
      by: ['menuItemId'],
      where: { restaurantId },
      _avg: { rating: true },
      _count: { rating: true },
    });
    const out: Record<string, RatingAggregate> = {};
    for (const r of rows) {
      out[r.menuItemId] = {
        avgRating: r._avg.rating != null ? round1(r._avg.rating) : null,
        reviewCount: r._count.rating,
      };
    }
    return out;
  }

  // ==================== Admin ====================

  async adminList(
    restaurantId: string,
    opts: { skip?: number; take?: number; rating?: number },
  ) {
    const skip = Math.max(opts.skip ?? 0, 0);
    const take = Math.min(Math.max(opts.take ?? 50, 1), 100);
    const where = {
      restaurantId,
      ...(opts.rating ? { rating: opts.rating } : {}),
    };
    const [rows, total, names] = await Promise.all([
      this.prisma.menuItemReview.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          menuItemId: true,
          rating: true,
          comment: true,
          createdAt: true,
          endCustomer: { select: { name: true } },
        },
      }),
      this.prisma.menuItemReview.count({ where }),
      this.menuItemNames(restaurantId),
    ]);

    return {
      total,
      reviews: rows.map((r) => ({
        id: r.id,
        menuItemId: r.menuItemId,
        menuItemName: names[r.menuItemId] ?? 'Unknown item',
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
        authorName: displayName(r.endCustomer?.name),
      })),
    };
  }

  /**
   * Visit feedback (`orders.feedback`, from the order tracker), newest first,
   * optionally one star rating; the average is over every rated visit. No
   * guest name or contact: the order's number, type and table only.
   */
  async visitFeedback(
    restaurantId: string,
    opts: { skip?: number; take?: number; rating?: number },
  ) {
    const skip = Math.max(opts.skip ?? 0, 0);
    const take = Math.min(Math.max(opts.take ?? 25, 1), 100);
    const rated: Prisma.OrderWhereInput = {
      restaurantId,
      deletedAt: null,
      feedback: { path: ['rating'], gte: 1 },
    };
    const where: Prisma.OrderWhereInput = opts.rating
      ? {
          restaurantId,
          deletedAt: null,
          feedback: { path: ['rating'], equals: opts.rating },
        }
      : rated;
    const [rows, total, all] = await Promise.all([
      this.prisma.order.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          orderNumber: true,
          dailyNumber: true,
          orderType: true,
          tableNumber: true,
          feedback: true,
          updatedAt: true,
          table: { select: { displayName: true, tableNumber: true } },
        },
      }),
      this.prisma.order.count({ where }),
      // The average over every rated visit, in the database (tenant-scoped).
      this.prisma.$queryRaw<{ avg: number | null }[]>`
        SELECT AVG((feedback->>'rating')::numeric)::float8 AS avg
        FROM orders
        WHERE restaurant_id = ${restaurantId}
          AND deleted_at IS NULL
          AND jsonb_typeof(feedback->'rating') = 'number'
          AND (feedback->>'rating')::numeric BETWEEN 1 AND 5`,
    ]);
    const ratingOf = (f: unknown) => {
      const n = Number((f as { rating?: unknown } | null)?.rating);
      return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
    };
    const avg = all[0]?.avg;
    return {
      total,
      average: avg === null || avg === undefined ? null : round1(Number(avg)),
      items: rows.map((o) => {
        const f = (o.feedback ?? {}) as {
          comment?: unknown;
          submittedAt?: unknown;
        };
        return {
          orderId: o.id,
          orderNumber: o.orderNumber,
          dailyNumber: o.dailyNumber ?? null,
          orderType: o.orderType,
          tableNumber:
            o.tableNumber ??
            o.table?.displayName ??
            o.table?.tableNumber ??
            null,
          rating: ratingOf(o.feedback) ?? 0,
          comment:
            typeof f.comment === 'string' && f.comment.trim()
              ? f.comment
              : null,
          submittedAt:
            typeof f.submittedAt === 'string'
              ? f.submittedAt
              : o.updatedAt.toISOString(),
        };
      }),
    };
  }

  async adminDelete(restaurantId: string, id: string) {
    const found = await this.prisma.menuItemReview.findFirst({
      where: { id, restaurantId },
      select: { id: true },
    });
    if (!found) throw new NotFoundException('Review not found');
    await this.prisma.menuItemReview.delete({ where: { id } });
    return { deleted: true };
  }

  private async menuItemNames(
    restaurantId: string,
  ): Promise<Record<string, string>> {
    const menu = await this.prisma.menuItem.findFirst({
      where: { restaurantId },
      orderBy: { createdAt: 'asc' },
      select: { categories: true },
    });
    const items =
      (
        menu?.categories as unknown as {
          items?: { id: string; name: string }[];
        }
      )?.items || [];
    const map: Record<string, string> = {};
    for (const i of items) map[i.id] = i.name;
    return map;
  }
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Show only the first name (+ last initial) to keep reviews semi-anonymous. */
function displayName(name?: string | null): string {
  if (!name) return 'Customer';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

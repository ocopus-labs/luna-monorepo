import {
  Inject,
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  assertBusinessFeatureGranted,
  businessFeatureGranted,
  loadGuestFeatureState,
  type GuestFeatureState,
} from 'src/lib/billing';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type { Prisma } from '@prisma/client';
import {
  resolveStorefrontSettings,
  type ReviewHideReason,
} from '@ocopus/domain';
import { assertBusinessPubliclyUsable } from 'src/lib/common';
import { SubmitReviewDto } from './dto/review.dto';

export interface RatingAggregate {
  avgRating: number | null;
  reviewCount: number;
}

@Injectable()
export class ReviewService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /** The business's cached access state for the `reviews` plan gate (pricing v3 §3.4). */
  protected featureAccess(restaurantId: string): Promise<GuestFeatureState> {
    return loadGuestFeatureState(this.cache, this.prisma, restaurantId);
  }

  /** Resolve a public slug to a restaurant id (customer/public routes). */
  /**
   * CX9: written dish reviews are public only while the owner shows reviews
   * and dish ratings (`storefront.reviews`), like the visit list and the
   * menu's "liked %".
   */
  async dishReviewsPublic(restaurantId: string): Promise<boolean> {
    // Pricing v3 §3.4: no public reviews without `reviews` (plan + toggle).
    if (
      !businessFeatureGranted(await this.featureAccess(restaurantId), 'reviews')
    )
      return false;
    const r = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { settings: true },
    });
    const settings = (r?.settings ?? {}) as { storefront?: unknown };
    const reviews = resolveStorefrontSettings(settings.storefront).reviews;
    return reviews.public && reviews.dishReviews;
  }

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
    // Pricing v3 §3.4: a new review needs `reviews`; guest-safe 404.
    assertBusinessFeatureGranted(
      await this.featureAccess(restaurantId),
      'reviews',
    );
    const order = await this.prisma.order.findFirst({
      where: { id: dto.orderId, restaurantId, status: 'completed' },
      select: {
        id: true,
        items: true,
        endCustomerId: true,
        customer: { select: { endCustomerId: true } },
      },
    });
    if (!order) {
      throw new NotFoundException('Order not found or not yet completed');
    }
    // The account that placed it (QA-6 P1-3), or the owner of its profile.
    if (
      order.endCustomerId !== endCustomerId &&
      order.customer?.endCustomerId !== endCustomerId
    ) {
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
        kind: 'stars',
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
      },
      update: {
        rating: dto.rating,
        comment: dto.comment?.trim() || null,
        orderId: dto.orderId,
        kind: 'stars',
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
        where: {
          restaurantId,
          menuItemId,
          comment: { not: null },
          hiddenAt: null,
        },
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(limit, 1), 50),
        select: {
          id: true,
          rating: true,
          comment: true,
          createdAt: true,
        },
      }),
      this.getAggregate(restaurantId, menuItemId),
    ]);

    return {
      ...aggregate,
      // CX9 (PII follow-up L4): a public dish rating carries no name. The
      // account's name is never read for a public page (guest notice 1.2:
      // "Dish ratings are counted on the menu without your name"); the web
      // shows "Verified guest". `null` keeps the field for older clients.
      reviews: rows.map((r) => ({
        id: r.id,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
        authorName: null,
      })),
    };
  }

  /** avg + count for one item. */
  async getAggregate(
    restaurantId: string,
    menuItemId: string,
  ): Promise<RatingAggregate> {
    const g = await this.prisma.menuItemReview.aggregate({
      where: { restaurantId, menuItemId, hiddenAt: null },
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
      where: { restaurantId, hiddenAt: null },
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
    opts: {
      skip?: number;
      take?: number;
      rating?: number;
      hidden?: 'all' | 'only' | 'exclude';
    },
  ) {
    const skip = Math.max(opts.skip ?? 0, 0);
    const take = Math.min(Math.max(opts.take ?? 50, 1), 100);
    const where: Prisma.MenuItemReviewWhereInput = {
      restaurantId,
      ...(opts.rating ? { rating: opts.rating } : {}),
      ...(opts.hidden === 'only' && { hiddenAt: { not: null } }),
      ...(opts.hidden === 'exclude' && { hiddenAt: null }),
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
          kind: true,
          rating: true,
          comment: true,
          createdAt: true,
          hiddenAt: true,
          hiddenReason: true,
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
        kind: r.kind,
        rating: r.rating,
        comment: r.comment,
        createdAt: r.createdAt,
        authorName: displayName(r.endCustomer?.name),
        hiddenAt: r.hiddenAt,
        hiddenReason: (r.hiddenReason as ReviewHideReason | null) ?? null,
      })),
    };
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

/**
 * Staff lists only (MANAGER+, private): first name + last initial. Never
 * used on a public page (CX9, L4).
 */
function displayName(name?: string | null): string {
  if (!name) return 'Customer';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0]}.`;
}

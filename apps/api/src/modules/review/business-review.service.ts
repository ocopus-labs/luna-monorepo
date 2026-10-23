import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { emitGuestReviewReplied } from 'src/lib/events/guest.events';
import {
  DEFAULT_REVIEW_VISIBILITY,
  DELIVERY_FEEDBACK_REASONS,
  bookingReviewEligibility,
  bookingReviewWindowEndsAt,
  averageStars,
  cleanDeliveryReasons,
  cleanGuestText,
  isReviewHideReason,
  likedPercent,
  menuNameTranslations,
  publicReviewerName,
  ratingToThumbs,
  resolveStorefrontSettings,
  reviewEligibility,
  reviewNameImpersonates,
  reviewTextHasContactDetails,
  reviewWindowEndsAt,
  thumbsToRating,
  type DeliveryFeedbackReason,
  type ReviewEligibility,
  type ReviewHideReason,
  type ReviewVisibility,
  type Thumbs,
} from '@ocopus/domain';
import { assertBusinessPubliclyUsable } from 'src/lib/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import {
  assertBusinessFeatureGranted,
  businessFeatureGranted,
  loadGuestFeatureState,
  type GuestFeatureState,
} from 'src/lib/billing';
import { orderTrackingExpired } from 'src/lib/common/utils/order-tracking-retention.util';
import { dbFanoutLimit, limitConcurrency } from 'src/lib/db';
import {
  forgetPublicReviewSummary,
  rememberPublicReviewSummary,
} from 'src/lib/reviews';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type {
  AdminHiddenReviewQueryDto,
  AdminRestoredReviewQueryDto,
  BookingReviewResultDto,
  BookingReviewSheetDto,
  DeliveryFeedbackQueryDto,
  PublicReviewListQueryDto,
  TrackerReviewDto,
  UpdateMyReviewDto,
  VisitReviewListQueryDto,
} from './dto/review.dto';

/**
 * Visit reviews, dish thumbs and private delivery ratings (CX8,
 * consumer-pages-plan v2 §7). The rules (`@ocopus/domain` `reviews.ts`):
 *
 * - **No gating.** Nothing here reads a rating to decide whether to store,
 *   publish or forward a review: the guest's visibility choice is stored as
 *   given and the Google link is the same for every rating.
 * - Verified visits only (the tracker token is the proof), one per order,
 *   30 days to write, edit or delete.
 * - Hide only with a listed reason, audited; a platform admin restores.
 * - Delivery ratings are private: no public or guest payload carries one.
 *
 * Tenant safety: every staff read and write is keyed on the route's
 * `businessId`; every tracker read and write on the token's order id + its
 * `restaurantId`; every account read on the caller's `endCustomerId`.
 */

const TRACKER_ORDER_SELECT = {
  id: true,
  restaurantId: true,
  status: true,
  orderType: true,
  orderNumber: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
  actualCompletionTime: true,
  timestamps: true,
  items: true,
  // QA-6 P1-3: the account that placed it (a signed-in checkout).
  endCustomerId: true,
  customer: { select: { endCustomerId: true } },
  // QA-5 P1-4: a delivered delivery makes the order reviewable.
  delivery: { select: { status: true } },
} as const;

type TrackerOrder = Prisma.OrderGetPayload<{
  select: typeof TRACKER_ORDER_SELECT;
}>;

const OWN_REVIEW_SELECT = {
  id: true,
  rating: true,
  text: true,
  visibility: true,
  displayName: true,
  createdAt: true,
  editedAt: true,
  reply: true,
  repliedAt: true,
  hiddenAt: true,
  hiddenBy: true,
  hiddenReason: true,
} as const;

type OwnReviewRow = Prisma.BusinessReviewGetPayload<{
  select: typeof OWN_REVIEW_SELECT;
}>;

/** Staff and platform actions write an audit row with ids and codes only. */
export interface ReviewActor {
  userId: string;
  ip?: string | null;
  userAgent?: string | null;
}

const HIDDEN_FILTER = {
  only: { hiddenAt: { not: null } },
  exclude: { hiddenAt: null },
  all: {},
} as const;

function iso(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

function guestText(v: unknown, max: number, multiline = false): string | null {
  const t = cleanGuestText(v, { multiline }).slice(0, max).trim();
  return t ? t : null;
}

function ownReview(r: OwnReviewRow) {
  return {
    id: r.id,
    rating: r.rating,
    text: r.text,
    visibility: r.visibility as ReviewVisibility,
    displayName: r.displayName,
    createdAt: r.createdAt.toISOString(),
    editedAt: iso(r.editedAt),
    reply: r.reply,
    repliedAt: iso(r.repliedAt),
    hidden: !!r.hiddenAt,
    held: isContactHold(r),
  };
}

/**
 * QA-8 P2-3: a public review whose text carries a phone number or an email
 * is **held**, not edited: stored as written, hidden from the public page
 * with the reason `personal_data` and no `hiddenBy` (nobody hid it; the
 * system did). It sits in the owner's Reviews list as hidden and in the
 * platform's hidden queue, where either may restore it. When the author
 * edits the details out (or makes it private) the hold lifts by itself; a
 * hide by a person is never lifted by an edit.
 */
const CONTACT_HOLD_REASON: ReviewHideReason = 'personal_data';

interface HoldState {
  hiddenAt: Date | null;
  hiddenBy: string | null;
  hiddenReason: string | null;
}

function isContactHold(r: HoldState): boolean {
  return (
    !!r.hiddenAt &&
    r.hiddenBy === null &&
    r.hiddenReason === CONTACT_HOLD_REASON
  );
}

/** The hide columns a guest write sets ({} leaves them as they are). */
export function contactHoldFor(
  text: string | null,
  visibility: ReviewVisibility,
  existing: HoldState | null,
  now: Date,
): Partial<HoldState> {
  const hold = visibility === 'public' && reviewTextHasContactDetails(text);
  if (hold && !existing?.hiddenAt) {
    return { hiddenAt: now, hiddenReason: CONTACT_HOLD_REASON, hiddenBy: null };
  }
  if (!hold && existing && isContactHold(existing)) {
    return { hiddenAt: null, hiddenReason: null, hiddenBy: null };
  }
  return {};
}

/**
 * The public name a guest write keeps: only with a public review (CX9), and
 * never one that reads as the business (QA-8 P2-3: 400
 * `REVIEW_NAME_NOT_ALLOWED`, not silently dropped, so the guest knows).
 */
function publicDisplayName(
  raw: unknown,
  visibility: ReviewVisibility,
  businessName: string | null | undefined,
): string | null {
  if (visibility !== 'public') return null;
  const name = guestText(raw, 40);
  if (name && reviewNameImpersonates(name, businessName)) {
    throw new BadRequestException({
      code: 'REVIEW_NAME_NOT_ALLOWED',
      message:
        'That name reads as the business. Use your own name, or leave it empty.',
    });
  }
  return name;
}

/** How far back the platform's "Restored by the business" list looks. */
const RESTORED_WINDOW_DAYS = 90;

const HOLD_STATE_SELECT = {
  id: true,
  hiddenAt: true,
  hiddenBy: true,
  hiddenReason: true,
} as const;

function emptyDistribution() {
  return { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
}

function emptyReasonCounts(): Record<DeliveryFeedbackReason, number> {
  return Object.fromEntries(
    DELIVERY_FEEDBACK_REASONS.map((r) => [r, 0]),
  ) as Record<DeliveryFeedbackReason, number>;
}

/** The dishes on an order, once each, with their names (the sheet's list). */
export function orderDishes(items: unknown): {
  menuItemId: string;
  name: string;
  translations?: ReturnType<typeof menuNameTranslations>;
}[] {
  if (!Array.isArray(items)) return [];
  const seen = new Map<
    string,
    {
      menuItemId: string;
      name: string;
      translations?: ReturnType<typeof menuNameTranslations>;
    }
  >();
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const line = raw as Record<string, unknown>;
    const id = typeof line.menuItemId === 'string' ? line.menuItemId : null;
    if (!id || seen.has(id)) continue;
    if (line.status === 'cancelled' || line.status === 'voided') continue;
    const translations = menuNameTranslations(line.translations);
    seen.set(id, {
      menuItemId: id,
      name: typeof line.name === 'string' ? line.name : '',
      ...(translations && { translations }),
    });
  }
  return [...seen.values()];
}

@Injectable()
export class BusinessReviewService {
  private readonly logger = new Logger(BusinessReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /**
   * The business's cached access state for the `reviews` plan gate (pricing
   * v3 §3.4). Guest writes refuse with the guest-safe `REVIEWS_UNAVAILABLE`;
   * guest reads answer as if the owner kept reviews private. Deleting one's
   * own review always works.
   */
  protected featureAccess(restaurantId: string): Promise<GuestFeatureState> {
    return loadGuestFeatureState(this.cache, this.prisma, restaurantId);
  }

  private async reviewsOn(restaurantId: string): Promise<boolean> {
    return businessFeatureGranted(
      await this.featureAccess(restaurantId),
      'reviews',
    );
  }

  private async assertReviewsOn(restaurantId: string): Promise<void> {
    assertBusinessFeatureGranted(
      await this.featureAccess(restaurantId),
      'reviews',
    );
  }

  // ==================== Tracker (token holder = author) ====================

  /**
   * The order a tracking token belongs to, refused like every token route:
   * unknown or deleted → 404, a suspended / deleted business → its blocked
   * code, past the tracker's retention → 410 `TRACKING_EXPIRED`. Looked up
   * on the unique token; everything after is keyed on the order id + its
   * `restaurantId`.
   */
  private async trackerOrder(
    token: string,
    now: Date,
  ): Promise<{
    order: TrackerOrder;
    business: { settings: unknown; name: string; slug: string };
  }> {
    if (typeof token !== 'string' || !token || token.length > 200) {
      throw new NotFoundException('Order not found');
    }
    const order = await this.prisma.order.findUnique({
      where: { trackingToken: token },
      select: TRACKER_ORDER_SELECT,
    });
    if (!order || order.deletedAt) {
      throw new NotFoundException('Order not found');
    }
    const business = await this.prisma.restaurant.findUnique({
      where: { id: order.restaurantId },
      select: { status: true, settings: true, name: true, slug: true },
    });
    assertBusinessPubliclyUsable(business?.status);
    if (orderTrackingExpired(order, now)) {
      throw new GoneException({
        code: 'TRACKING_EXPIRED',
        message: 'This order is closed.',
        details: { business: { name: business.name, slug: business.slug } },
      });
    }
    return { order, business };
  }

  /**
   * Clear the order's earlier tracker feedback JSON (`orders.feedback`), the
   * pre-CX8 copy of a review, when the author deletes theirs. Raw SQL so the
   * order's `updated_at` is not bumped. Returns the rows changed.
   */
  private static clearLegacyFeedback(
    tx: Prisma.TransactionClient,
    scope: { restaurantId: string; orderId: string },
  ): Promise<number> {
    return tx.$executeRaw`UPDATE "orders" SET "feedback" = NULL
      WHERE "id" = ${scope.orderId} AND "restaurant_id" = ${scope.restaurantId}
        AND "feedback" IS NOT NULL`;
  }

  private static googleReviewUrl(settings: unknown): string | null {
    const sf = resolveStorefrontSettings(
      (settings as { storefront?: unknown } | null)?.storefront,
    );
    return sf.social.googleReviews ?? null;
  }

  private static eligibilityError(e: ReviewEligibility): never {
    if (e === 'window_closed') {
      throw new ConflictException({
        code: 'REVIEW_WINDOW_CLOSED',
        message: 'Reviews of this order are closed (30 days).',
      });
    }
    throw new BadRequestException({
      code: 'REVIEW_NOT_ELIGIBLE',
      message: 'You can review this order once it has reached you.',
    });
  }

  /**
   * Insiders can't review their own business (plan §7.3,
   * `REVIEW_CONFLICT_OF_INTEREST`): the reviewing account's email belongs to
   * an active member of the business's team.
   */
  private async assertNotInsider(
    restaurantId: string,
    endCustomerIds: (string | null | undefined)[],
  ): Promise<void> {
    const ids = [...new Set(endCustomerIds.filter((v): v is string => !!v))];
    if (!ids.length) return;
    const accounts = await this.prisma.endCustomer.findMany({
      where: { id: { in: ids } },
      select: { email: true },
    });
    const emails = accounts
      .map((a) => a.email?.trim())
      .filter((e): e is string => !!e);
    if (!emails.length) return;
    const insiders = await this.prisma.businessUser.count({
      where: {
        restaurantId,
        status: 'active',
        user: {
          OR: emails.map((email) => ({
            email: { equals: email, mode: 'insensitive' as const },
          })),
        },
      },
    });
    if (insiders > 0) {
      throw new ForbiddenException({
        code: 'REVIEW_CONFLICT_OF_INTEREST',
        message: 'Team members can’t review their own business.',
      });
    }
  }

  /** `GET public/order/track/:token/review`: what the post-order sheet needs. */
  async trackerState(token: string, now: Date = new Date()) {
    const { order, business } = await this.trackerOrder(token, now);
    const scope = { restaurantId: order.restaurantId, orderId: order.id };
    const [review, thumbs, delivered] = await Promise.all([
      this.prisma.businessReview.findFirst({
        where: scope,
        select: OWN_REVIEW_SELECT,
      }),
      this.prisma.menuItemReview.findMany({
        where: { ...scope, kind: 'thumbs' },
        select: { menuItemId: true, rating: true },
      }),
      order.orderType === 'delivery'
        ? this.prisma.deliveryFeedback.count({ where: scope })
        : Promise.resolve(0),
    ]);
    const mine = new Map(
      thumbs.map((t) => [t.menuItemId, ratingToThumbs(t.rating)]),
    );
    const eligibility = reviewEligibility(
      { ...order, deliveryStatus: order.delivery?.status ?? null },
      now,
    );
    const reviewsOn = await this.reviewsOn(order.restaurantId);
    return {
      // Pricing v3 §3.4: no review sheet without `reviews`.
      canReview: eligibility === 'ok' && reviewsOn,
      eligibility,
      windowEndsAt: reviewWindowEndsAt(order.createdAt).toISOString(),
      review: review ? ownReview(review) : null,
      dishes: orderDishes(order.items).map((d) => ({
        ...d,
        thumbs: mine.get(d.menuItemId) ?? null,
      })),
      delivery: {
        asked: order.orderType === 'delivery',
        submitted: delivered > 0,
      },
      googleReviewUrl: BusinessReviewService.googleReviewUrl(business.settings),
    };
  }

  /**
   * `POST public/order/track/:token/review` (and the legacy `/feedback`):
   * write or edit the guest's review of this order in one transaction: the
   * visit stars, dish thumbs and, on a delivery order, the private delivery
   * rating. The rating is stored as given with the guest's visibility
   * choice; nothing depends on it (no gating).
   */
  async submitTrackerReview(
    token: string,
    dto: TrackerReviewDto,
    viewer: { endCustomerId?: string | null } = {},
    now: Date = new Date(),
  ) {
    const { order, business } = await this.trackerOrder(token, now);
    const eligibility = reviewEligibility(
      { ...order, deliveryStatus: order.delivery?.status ?? null },
      now,
    );
    if (eligibility !== 'ok')
      BusinessReviewService.eligibilityError(eligibility);
    await this.assertReviewsOn(order.restaurantId);
    if (!Number.isInteger(dto.rating) || dto.rating < 1 || dto.rating > 5) {
      throw new BadRequestException(
        'Rating must be a whole number from 1 to 5',
      );
    }
    const restaurantId = order.restaurantId;
    // The account that placed the order (QA-6 P1-3); else its profile's
    // account; else the signed-in guest holding the link, so the review is
    // in their account (export, erase, edit) (pii audit M2).
    const endCustomerId =
      order.endCustomerId ??
      order.customer?.endCustomerId ??
      viewer.endCustomerId ??
      null;
    await this.assertNotInsider(restaurantId, [
      endCustomerId,
      viewer.endCustomerId,
    ]);

    // Dish thumbs: only dishes on this order, once each (last one wins).
    // `null` clears a dish's thumb (an edit that un-taps it, CX10).
    const onOrder = new Set(orderDishes(order.items).map((d) => d.menuItemId));
    const dishes = new Map<string, Thumbs | null>();
    for (const d of dto.dishes ?? []) {
      if (!onOrder.has(d.menuItemId)) {
        throw new BadRequestException({
          code: 'REVIEW_DISH_NOT_IN_ORDER',
          message: 'That dish is not on this order.',
          details: { menuItemId: d.menuItemId },
        });
      }
      dishes.set(d.menuItemId, d.thumbs);
    }

    // The delivery rating needs a delivery on this order (else dropped).
    const delivery =
      dto.delivery && order.orderType === 'delivery'
        ? await this.prisma.delivery.findFirst({
            where: { orderId: order.id, restaurantId },
            select: { id: true, driverId: true },
          })
        : null;

    const text = guestText(dto.text, 1000, true);
    const visibility = dto.visibility ?? DEFAULT_REVIEW_VISIBILITY;
    // A name is kept only with a public review (CX9): a private one never
    // holds a name that a later switch to public could show unasked.
    const displayName = publicDisplayName(
      dto.displayName,
      visibility,
      business.name,
    );

    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.businessReview.findFirst({
        where: { restaurantId, orderId: order.id },
        select: HOLD_STATE_SELECT,
      });
      const hold = contactHoldFor(text, visibility, existing, now);
      const review = existing
        ? await tx.businessReview.update({
            where: { id: existing.id },
            data: {
              rating: dto.rating,
              text,
              visibility,
              displayName,
              editedAt: now,
              ...hold,
            },
            select: OWN_REVIEW_SELECT,
          })
        : await tx.businessReview.create({
            data: {
              restaurantId,
              orderId: order.id,
              endCustomerId,
              rating: dto.rating,
              text,
              visibility,
              displayName,
              source: 'tracker',
              ...hold,
            },
            select: OWN_REVIEW_SELECT,
          });

      for (const [menuItemId, thumbs] of dishes) {
        if (thumbs === null) {
          // The row goes, so the dish's "liked %" (computed from the rows,
          // hidden ones excluded) no longer counts it.
          await tx.menuItemReview.deleteMany({
            where: {
              restaurantId,
              orderId: order.id,
              menuItemId,
              kind: 'thumbs',
            },
          });
          continue;
        }
        const found = await tx.menuItemReview.findFirst({
          where: {
            restaurantId,
            orderId: order.id,
            menuItemId,
            kind: 'thumbs',
          },
          select: { id: true },
        });
        if (found) {
          await tx.menuItemReview.update({
            where: { id: found.id },
            data: { rating: thumbsToRating(thumbs) },
          });
        } else {
          await tx.menuItemReview.create({
            data: {
              restaurantId,
              orderId: order.id,
              menuItemId,
              endCustomerId,
              kind: 'thumbs',
              rating: thumbsToRating(thumbs),
            },
          });
        }
      }

      if (delivery && dto.delivery) {
        const reasons = cleanDeliveryReasons(
          dto.delivery.thumbs,
          dto.delivery.reasons,
        );
        await tx.deliveryFeedback.upsert({
          where: { orderId: order.id, restaurantId },
          create: {
            restaurantId,
            orderId: order.id,
            deliveryId: delivery.id,
            driverId: delivery.driverId,
            thumbs: dto.delivery.thumbs,
            reasons,
          },
          update: { thumbs: dto.delivery.thumbs, reasons },
        });
      }
      return review;
    });
    forgetPublicReviewSummary(restaurantId);

    return {
      review: ownReview(saved),
      dishes: [...dishes.values()].filter((t) => t !== null).length,
      delivery: !!delivery && !!dto.delivery,
      // The same link after every rating: never chosen by the stars.
      googleReviewUrl: BusinessReviewService.googleReviewUrl(business.settings),
    };
  }

  /**
   * The legacy tracker feedback (`POST …/feedback`, `{ rating, comment }`):
   * the same write, kept private (the guest made no public choice).
   */
  submitLegacyFeedback(
    token: string,
    body: { rating: number; comment?: string },
    now: Date = new Date(),
  ) {
    return this.submitTrackerReview(
      token,
      { rating: body.rating, text: body.comment, visibility: 'private' },
      {},
      now,
    ).then(() => ({ message: 'Thank you for your feedback!' }));
  }

  /** `DELETE public/order/track/:token/review`: the author removes everything they sent. */
  async deleteTrackerReview(token: string, now: Date = new Date()) {
    const { order } = await this.trackerOrder(token, now);
    if (now.getTime() >= reviewWindowEndsAt(order.createdAt).getTime()) {
      BusinessReviewService.eligibilityError('window_closed');
    }
    const scope = { restaurantId: order.restaurantId, orderId: order.id };
    const removed = await this.prisma.$transaction(async (tx) => {
      const a = await tx.businessReview.deleteMany({ where: scope });
      const b = await tx.menuItemReview.deleteMany({
        where: { ...scope, kind: 'thumbs' },
      });
      const c = await tx.deliveryFeedback.deleteMany({ where: scope });
      // The earlier JSON copy too, so nothing can bring the words back.
      const d = await BusinessReviewService.clearLegacyFeedback(tx, scope);
      return a.count + b.count + c.count + d;
    });
    if (!removed) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'There is no review of this order.',
      });
    }
    forgetPublicReviewSummary(order.restaurantId);
    return { deleted: true };
  }

  // ==================== Booking tracker (CX11) ====================

  /** The 30 days from an order (placed) or a booking (its slot). */
  private static windowEndOf(r: {
    order?: { createdAt: Date } | null;
    reservation?: { startsAt: Date | null; createdAt: Date } | null;
  }): Date {
    if (r.order) return reviewWindowEndsAt(r.order.createdAt);
    const at = r.reservation?.startsAt ?? r.reservation?.createdAt;
    return at ? bookingReviewWindowEndsAt(at) : new Date(0);
  }

  /**
   * The online booking behind a booking tracker token, refused like the
   * booking tracker: unknown → 404 `BOOKING_NOT_FOUND`, a blocked business
   * → its code. Everything after is keyed on the booking id + its
   * `restaurantId`.
   */
  private async trackerBooking(token: string) {
    if (typeof token !== 'string' || !/^[a-f0-9]{32}$/.test(token)) {
      throw new NotFoundException({
        code: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      });
    }
    const booking = await this.prisma.reservation.findUnique({
      where: { trackingToken: token },
      select: {
        id: true,
        restaurantId: true,
        status: true,
        source: true,
        startsAt: true,
        createdAt: true,
        endCustomerId: true,
      },
    });
    if (!booking || booking.source !== 'online') {
      throw new NotFoundException({
        code: 'BOOKING_NOT_FOUND',
        message: 'Booking not found.',
      });
    }
    const business = await this.prisma.restaurant.findUnique({
      where: { id: booking.restaurantId },
      select: { status: true, settings: true, name: true },
    });
    assertBusinessPubliclyUsable(business?.status);
    return {
      booking: { ...booking, startsAt: booking.startsAt ?? booking.createdAt },
      business,
    };
  }

  /** `GET public/booking/:token/review`: the booking review sheet's state. */
  async bookingReviewState(
    token: string,
    now: Date = new Date(),
  ): Promise<BookingReviewSheetDto> {
    const { booking, business } = await this.trackerBooking(token);
    const review = await this.prisma.businessReview.findFirst({
      where: { restaurantId: booking.restaurantId, reservationId: booking.id },
      select: OWN_REVIEW_SELECT,
    });
    const eligibility = bookingReviewEligibility(booking, now);
    const reviewsOn = await this.reviewsOn(booking.restaurantId);
    return {
      // Pricing v3 §3.4: no review sheet without `reviews`.
      canReview: eligibility === 'ok' && reviewsOn,
      eligibility,
      windowEndsAt: bookingReviewWindowEndsAt(booking.startsAt).toISOString(),
      review: review ? ownReview(review) : null,
      googleReviewUrl: BusinessReviewService.googleReviewUrl(business.settings),
    };
  }

  /**
   * `POST public/booking/:token/review`: write or edit the guest's review of
   * the visit they booked, under the same rules as an order review: once
   * seated, 30 days from the slot, one per booking, stored as given with the
   * guest's visibility choice (private by default; no gating), insiders
   * refused. Tied to the booking's account.
   */
  async submitBookingReview(
    token: string,
    dto: UpdateMyReviewDto,
    viewer: { endCustomerId?: string | null } = {},
    now: Date = new Date(),
  ): Promise<BookingReviewResultDto> {
    const { booking, business } = await this.trackerBooking(token);
    const eligibility = bookingReviewEligibility(booking, now);
    if (eligibility !== 'ok')
      BusinessReviewService.eligibilityError(eligibility);
    await this.assertReviewsOn(booking.restaurantId);
    if (!Number.isInteger(dto.rating) || dto.rating < 1 || dto.rating > 5) {
      throw new BadRequestException(
        'Rating must be a whole number from 1 to 5',
      );
    }
    const restaurantId = booking.restaurantId;
    const endCustomerId = booking.endCustomerId ?? viewer.endCustomerId ?? null;
    await this.assertNotInsider(restaurantId, [
      endCustomerId,
      viewer.endCustomerId,
    ]);
    const text = guestText(dto.text, 1000, true);
    const visibility = dto.visibility ?? DEFAULT_REVIEW_VISIBILITY;
    const displayName = publicDisplayName(
      dto.displayName,
      visibility,
      business.name,
    );
    const saved = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.businessReview.findFirst({
        where: { restaurantId, reservationId: booking.id },
        select: HOLD_STATE_SELECT,
      });
      const hold = contactHoldFor(text, visibility, existing, now);
      return existing
        ? tx.businessReview.update({
            where: { id: existing.id },
            data: {
              rating: dto.rating,
              text,
              visibility,
              displayName,
              editedAt: now,
              ...hold,
            },
            select: OWN_REVIEW_SELECT,
          })
        : tx.businessReview.create({
            data: {
              restaurantId,
              reservationId: booking.id,
              endCustomerId,
              rating: dto.rating,
              text,
              visibility,
              displayName,
              source: 'booking',
              ...hold,
            },
            select: OWN_REVIEW_SELECT,
          });
    });
    forgetPublicReviewSummary(restaurantId);
    return {
      review: ownReview(saved),
      // The same link after every rating: never chosen by the stars.
      googleReviewUrl: BusinessReviewService.googleReviewUrl(business.settings),
    };
  }

  /** `DELETE public/booking/:token/review`: the author removes it (inside the 30 days). */
  async deleteBookingReview(token: string, now: Date = new Date()) {
    const { booking } = await this.trackerBooking(token);
    if (
      now.getTime() >= bookingReviewWindowEndsAt(booking.startsAt).getTime()
    ) {
      BusinessReviewService.eligibilityError('window_closed');
    }
    const removed = await this.prisma.businessReview.deleteMany({
      where: { restaurantId: booking.restaurantId, reservationId: booking.id },
    });
    if (!removed.count) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'There is no review of this booking.',
      });
    }
    forgetPublicReviewSummary(booking.restaurantId);
    return { deleted: true };
  }

  // ==================== Account (signed-in guest) ====================

  /** `GET customer-auth/me/reviews`: the guest's own visit reviews, every business. */
  async myReviews(endCustomerId: string, now: Date = new Date()) {
    const rows = await this.prisma.businessReview.findMany({
      where: { endCustomerId },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        ...OWN_REVIEW_SELECT,
        order: { select: { orderNumber: true, createdAt: true } },
        reservation: { select: { startsAt: true, createdAt: true } },
        restaurant: {
          select: { id: true, name: true, slug: true, logo: true },
        },
      },
    });
    return {
      reviews: rows.map((r) => ({
        ...ownReview(r),
        business: {
          id: r.restaurant.id,
          name: r.restaurant.name,
          slug: r.restaurant.slug,
          logo: r.restaurant.logo ?? null,
        },
        orderNumber: r.order?.orderNumber ?? null,
        visit: r.order ? ('order' as const) : ('booking' as const),
        canEdit: now.getTime() < BusinessReviewService.windowEndOf(r).getTime(),
      })),
    };
  }

  private async myReview(endCustomerId: string, id: string, now: Date) {
    const row = await this.prisma.businessReview.findFirst({
      where: { id, endCustomerId },
      select: {
        ...HOLD_STATE_SELECT,
        restaurantId: true,
        orderId: true,
        order: { select: { createdAt: true } },
        reservation: { select: { startsAt: true, createdAt: true } },
        restaurant: { select: { name: true } },
      },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'Review not found',
      });
    }
    if (now.getTime() >= BusinessReviewService.windowEndOf(row).getTime()) {
      BusinessReviewService.eligibilityError('window_closed');
    }
    return row;
  }

  /** `PUT customer-auth/me/reviews/:id`: edit within the 30 days. */
  async updateMyReview(
    endCustomerId: string,
    id: string,
    dto: UpdateMyReviewDto,
    now: Date = new Date(),
  ) {
    const row = await this.myReview(endCustomerId, id, now);
    // Pricing v3 §3.4: editing is a review write; deleting stays open.
    await this.assertReviewsOn(row.restaurantId);
    await this.assertNotInsider(row.restaurantId, [endCustomerId]);
    const text = guestText(dto.text, 1000, true);
    const visibility = dto.visibility ?? DEFAULT_REVIEW_VISIBILITY;
    const saved = await this.prisma.businessReview.update({
      where: { id: row.id, endCustomerId },
      data: {
        rating: dto.rating,
        text,
        visibility,
        // Only with a public review (CX9), never as the business (QA-8).
        displayName: publicDisplayName(
          dto.displayName,
          visibility,
          row.restaurant.name,
        ),
        editedAt: now,
        ...contactHoldFor(text, visibility, row, now),
      },
      select: OWN_REVIEW_SELECT,
    });
    forgetPublicReviewSummary(row.restaurantId);
    return ownReview(saved);
  }

  /** `DELETE customer-auth/me/reviews/:id`: the review, its dish thumbs and delivery rating. */
  async deleteMyReview(
    endCustomerId: string,
    id: string,
    now: Date = new Date(),
  ) {
    const row = await this.myReview(endCustomerId, id, now);
    if (!row.orderId) {
      // CX11: a booking review has no dish thumbs, delivery rating or JSON copy.
      await this.prisma.businessReview.deleteMany({
        where: { id: row.id, restaurantId: row.restaurantId, endCustomerId },
      });
      forgetPublicReviewSummary(row.restaurantId);
      return { deleted: true };
    }
    const scope = { restaurantId: row.restaurantId, orderId: row.orderId };
    await this.prisma.$transaction(async (tx) => {
      await tx.businessReview.deleteMany({ where: { id: row.id, ...scope } });
      await tx.menuItemReview.deleteMany({
        where: { ...scope, kind: 'thumbs' },
      });
      await tx.deliveryFeedback.deleteMany({ where: scope });
      await BusinessReviewService.clearLegacyFeedback(tx, scope);
    });
    forgetPublicReviewSummary(row.restaurantId);
    return { deleted: true };
  }

  // ==================== Public ====================

  /**
   * `GET public/business/:slug/reviews`: public, not hidden visit reviews,
   * newest first, with the summary, only when the owner shows reviews
   * publicly. Every rating is listed (the star filter is the guest's).
   * Never an order, account, contact or delivery rating.
   */
  async publicList(slug: string, query: PublicReviewListQueryDto) {
    const business = await this.prisma.restaurant.findUnique({
      where: { slug },
      select: { id: true, status: true, settings: true, name: true },
    });
    assertBusinessPubliclyUsable(business?.status);
    const settings = (business.settings ?? {}) as { storefront?: unknown };
    // Pricing v3 §3.4: without `reviews` the page answers as if the owner
    // kept reviews private (the guest page shows no reviews; never a plan
    // message). The rows stay for an upgrade.
    if (
      !resolveStorefrontSettings(settings.storefront).reviews.public ||
      !(await this.reviewsOn(business.id))
    ) {
      return { public: false, summary: null, total: 0, reviews: [] };
    }
    const base = {
      restaurantId: business.id,
      visibility: 'public',
      hiddenAt: null,
    } as const;
    const where = query.rating ? { ...base, rating: query.rating } : base;
    const skip = Math.max(query.skip ?? 0, 0);
    const take = Math.min(Math.max(query.take ?? 20, 1), 50);
    const run = limitConcurrency(dbFanoutLimit());
    const [rows, total, groups] = await Promise.all([
      run(() =>
        this.prisma.businessReview.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
          select: {
            id: true,
            rating: true,
            text: true,
            displayName: true,
            createdAt: true,
            editedAt: true,
            reply: true,
            repliedAt: true,
          },
        }),
      ),
      run(() => this.prisma.businessReview.count({ where })),
      run(() =>
        this.prisma.businessReview.groupBy({
          by: ['rating'],
          where: base,
          _count: { _all: true },
        }),
      ),
    ]);
    const distribution = emptyDistribution();
    let count = 0;
    let sum = 0;
    for (const g of groups) {
      const k = String(g.rating) as keyof typeof distribution;
      if (k in distribution) distribution[k] = g._count._all;
      count += g._count._all;
      sum += g.rating * g._count._all;
    }
    // QA-8 P3-10: the summary is computed fresh from the same rows as the
    // distribution (no memo here), so a hide or unhide shows at once on
    // this page in every API process; the business home's memo is primed
    // with it.
    const summary = { average: averageStars(sum, count), count };
    rememberPublicReviewSummary(business.id, summary);
    return {
      public: true,
      summary: { ...summary, distribution },
      total,
      reviews: rows.map((r) => ({
        id: r.id,
        rating: r.rating,
        text: r.text,
        // Only the name the guest typed; nothing from the account (CX9).
        // Never one that reads as the business (QA-8 P2-3).
        displayName: publicReviewerName(r.displayName, business.name),
        createdAt: r.createdAt.toISOString(),
        edited: !!r.editedAt,
        reply:
          r.reply && r.repliedAt
            ? { text: r.reply, at: r.repliedAt.toISOString() }
            : null,
      })),
    };
  }

  // ==================== Staff (MANAGER+) ====================

  /** `GET business/:id/reviews/visits`: every visit review, newest first. */
  async staffVisits(restaurantId: string, q: VisitReviewListQueryDto) {
    const skip = Math.max(q.skip ?? 0, 0);
    const take = Math.min(Math.max(q.take ?? 25, 1), 100);
    const where: Prisma.BusinessReviewWhereInput = {
      restaurantId,
      ...(q.rating && { rating: q.rating }),
      ...(q.visibility && { visibility: q.visibility }),
      ...HIDDEN_FILTER[q.hidden ?? 'all'],
      ...(q.replied === 'yes' && { reply: { not: null } }),
      ...(q.replied === 'no' && { reply: null }),
    };
    const run = limitConcurrency(dbFanoutLimit());
    const [rows, total, all] = await Promise.all([
      run(() =>
        this.prisma.businessReview.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
          select: {
            id: true,
            orderId: true,
            rating: true,
            text: true,
            visibility: true,
            displayName: true,
            reply: true,
            repliedAt: true,
            hiddenAt: true,
            hiddenReason: true,
            editedAt: true,
            source: true,
            createdAt: true,
            order: {
              select: {
                orderNumber: true,
                dailyNumber: true,
                orderType: true,
                tableNumber: true,
                table: { select: { displayName: true, tableNumber: true } },
              },
            },
            reservation: {
              select: {
                id: true,
                reservationDate: true,
                reservationTime: true,
                partySize: true,
                table: { select: { displayName: true, tableNumber: true } },
              },
            },
          },
        }),
      ),
      run(() => this.prisma.businessReview.count({ where })),
      run(() =>
        this.prisma.businessReview.aggregate({
          where: { restaurantId },
          _sum: { rating: true },
          _count: { _all: true },
        }),
      ),
    ]);
    return {
      total,
      average: averageStars(all._sum.rating ?? 0, all._count._all),
      items: rows.map((r) => ({
        id: r.id,
        orderId: r.orderId ?? null,
        orderNumber: r.order?.orderNumber ?? null,
        dailyNumber: r.order?.dailyNumber ?? null,
        orderType: r.order?.orderType ?? null,
        tableNumber:
          r.order?.tableNumber ??
          r.order?.table?.displayName ??
          r.order?.table?.tableNumber ??
          r.reservation?.table?.displayName ??
          r.reservation?.table?.tableNumber ??
          null,
        booking: r.reservation
          ? {
              reservationId: r.reservation.id,
              date: r.reservation.reservationDate,
              time: r.reservation.reservationTime,
              partySize: r.reservation.partySize,
            }
          : null,
        rating: r.rating,
        comment: r.text,
        submittedAt: r.createdAt.toISOString(),
        visibility: r.visibility as ReviewVisibility,
        displayName: r.displayName,
        reply: r.reply,
        repliedAt: iso(r.repliedAt),
        hiddenAt: iso(r.hiddenAt),
        hiddenReason: (r.hiddenReason as ReviewHideReason | null) ?? null,
        editedAt: iso(r.editedAt),
        source: r.source,
      })),
    };
  }

  /** `GET business/:id/reviews/summary`: the Reviews page's strip. */
  async staffSummary(restaurantId: string, now: Date = new Date()) {
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const scope = { restaurantId };
    const run = limitConcurrency(dbFanoutLimit());
    const [byRating, last30, hidden, replied, dishes, liked, delivery] =
      await Promise.all([
        run(() =>
          this.prisma.businessReview.groupBy({
            by: ['rating', 'visibility'],
            where: scope,
            _count: { _all: true },
          }),
        ),
        run(() =>
          this.prisma.businessReview.aggregate({
            where: { ...scope, createdAt: { gte: since } },
            _sum: { rating: true },
            _count: { _all: true },
          }),
        ),
        run(() =>
          this.prisma.businessReview.count({
            where: { ...scope, hiddenAt: { not: null } },
          }),
        ),
        run(() =>
          this.prisma.businessReview.count({
            where: { ...scope, reply: { not: null } },
          }),
        ),
        run(() =>
          this.prisma.menuItemReview.count({
            where: { ...scope, hiddenAt: null },
          }),
        ),
        run(() =>
          this.prisma.menuItemReview.count({
            where: { ...scope, hiddenAt: null, rating: { gte: 4 } },
          }),
        ),
        run(() =>
          this.prisma.deliveryFeedback.groupBy({
            by: ['thumbs'],
            where: scope,
            _count: { _all: true },
          }),
        ),
      ]);
    const distribution = emptyDistribution();
    let count = 0;
    let sum = 0;
    let publicCount = 0;
    for (const g of byRating) {
      const n = g._count._all;
      count += n;
      sum += g.rating * n;
      if (g.visibility === 'public') publicCount += n;
      const k = String(g.rating) as keyof typeof distribution;
      if (k in distribution) distribution[k] += n;
    }
    const up = delivery.find((d) => d.thumbs === 'up')?._count._all ?? 0;
    const down = delivery.find((d) => d.thumbs === 'down')?._count._all ?? 0;
    return {
      visits: {
        count,
        average: averageStars(sum, count),
        last30Count: last30._count._all,
        last30Average: averageStars(
          last30._sum.rating ?? 0,
          last30._count._all,
        ),
        publicCount,
        privateCount: count - publicCount,
        hiddenCount: hidden,
        repliedCount: replied,
        distribution,
      },
      dishes: { count: dishes, likedPercent: likedPercent(liked, dishes) },
      delivery: { count: up + down, up, down },
    };
  }

  private async staffReview(restaurantId: string, id: string) {
    const row = await this.prisma.businessReview.findFirst({
      where: { id, restaurantId },
      select: { id: true, hiddenAt: true, hiddenReason: true },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'Review not found',
      });
    }
    return row;
  }

  private static audit(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    actor: ReviewActor,
    action: string,
    resource: 'business_review' | 'menu_item_review',
    resourceId: string,
    details: Record<string, unknown>,
  ) {
    return tx.auditLog.create({
      data: {
        restaurantId,
        userId: actor.userId,
        action,
        resource,
        resourceId,
        // Ids and codes only: never the review's text or the guest's name.
        details: details as object,
        ipAddress: actor.ip ?? null,
        userAgent: actor.userAgent ?? null,
      },
    });
  }

  /** `PUT business/:id/reviews/visits/:reviewId/reply`: the owner's public answer. */
  async reply(
    restaurantId: string,
    id: string,
    text: string,
    actor: ReviewActor,
    now: Date = new Date(),
  ) {
    await this.staffReview(restaurantId, id);
    const clean = cleanGuestText(text, { multiline: true }).slice(0, 1000);
    if (!clean.trim()) throw new BadRequestException('Write a reply first.');
    const saved = await this.prisma.$transaction(async (tx) => {
      const r = await tx.businessReview.update({
        where: { id, restaurantId },
        data: { reply: clean.trim(), repliedAt: now, repliedBy: actor.userId },
        select: { id: true, reply: true, repliedAt: true },
      });
      await BusinessReviewService.audit(
        tx,
        restaurantId,
        actor,
        'review.replied',
        'business_review',
        id,
        { length: r.reply?.length ?? 0 },
      );
      return r;
    });
    // CX10: the author hears it (email + push, their switches permitting);
    // after commit, never throws. One notice per review: an edited reply
    // doesn't send again.
    emitGuestReviewReplied(this.events, restaurantId, saved.id);
    return {
      id: saved.id,
      reply: saved.reply,
      repliedAt: iso(saved.repliedAt),
    };
  }

  /** `DELETE business/:id/reviews/visits/:reviewId/reply`. */
  async removeReply(restaurantId: string, id: string, actor: ReviewActor) {
    await this.staffReview(restaurantId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.businessReview.update({
        where: { id, restaurantId },
        data: { reply: null, repliedAt: null, repliedBy: null },
      });
      await BusinessReviewService.audit(
        tx,
        restaurantId,
        actor,
        'review.reply_removed',
        'business_review',
        id,
        {},
      );
    });
    return { id, reply: null, repliedAt: null };
  }

  /**
   * Hide a visit review (`POST …/visits/:reviewId/hide`) with a listed
   * reason, at once (no pre-approval: `CONSUMER_APP_POLICY`), audited.
   */
  async hideVisit(
    restaurantId: string,
    id: string,
    reason: ReviewHideReason,
    actor: ReviewActor,
    now: Date = new Date(),
  ) {
    if (!isReviewHideReason(reason)) {
      throw new BadRequestException('Pick a reason from the list.');
    }
    await this.staffReview(restaurantId, id);
    const saved = await this.prisma.$transaction(async (tx) => {
      const r = await tx.businessReview.update({
        where: { id, restaurantId },
        data: { hiddenAt: now, hiddenReason: reason, hiddenBy: actor.userId },
        select: { id: true, hiddenAt: true, hiddenReason: true },
      });
      await BusinessReviewService.audit(
        tx,
        restaurantId,
        actor,
        'review.hidden',
        'business_review',
        id,
        { reason },
      );
      return r;
    });
    forgetPublicReviewSummary(restaurantId);
    return {
      id: saved.id,
      hiddenAt: iso(saved.hiddenAt),
      hiddenReason: saved.hiddenReason as ReviewHideReason,
    };
  }

  /** `POST …/visits/:reviewId/unhide`: the owner changes their mind. */
  async unhideVisit(restaurantId: string, id: string, actor: ReviewActor) {
    const row = await this.staffReview(restaurantId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.businessReview.update({
        where: { id, restaurantId },
        data: { hiddenAt: null, hiddenReason: null, hiddenBy: null },
      });
      await BusinessReviewService.audit(
        tx,
        restaurantId,
        actor,
        'review.unhidden',
        'business_review',
        id,
        { previousReason: row.hiddenReason ?? null },
      );
    });
    forgetPublicReviewSummary(restaurantId);
    return { id, hiddenAt: null, hiddenReason: null };
  }

  private async staffDish(restaurantId: string, id: string) {
    const row = await this.prisma.menuItemReview.findFirst({
      where: { id, restaurantId },
      select: { id: true, hiddenReason: true },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'Review not found',
      });
    }
    return row;
  }

  /** Hide a dish rating with a listed reason (it leaves "% liked"), audited. */
  async hideDish(
    restaurantId: string,
    id: string,
    reason: ReviewHideReason,
    actor: ReviewActor,
    now: Date = new Date(),
  ) {
    if (!isReviewHideReason(reason)) {
      throw new BadRequestException('Pick a reason from the list.');
    }
    await this.staffDish(restaurantId, id);
    const saved = await this.prisma.$transaction(async (tx) => {
      const r = await tx.menuItemReview.update({
        where: { id, restaurantId },
        data: { hiddenAt: now, hiddenReason: reason, hiddenBy: actor.userId },
        select: { id: true, hiddenAt: true, hiddenReason: true },
      });
      await BusinessReviewService.audit(
        tx,
        restaurantId,
        actor,
        'review.hidden',
        'menu_item_review',
        id,
        { reason },
      );
      return r;
    });
    return {
      id: saved.id,
      hiddenAt: iso(saved.hiddenAt),
      hiddenReason: saved.hiddenReason as ReviewHideReason,
    };
  }

  async unhideDish(restaurantId: string, id: string, actor: ReviewActor) {
    const row = await this.staffDish(restaurantId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.menuItemReview.update({
        where: { id, restaurantId },
        data: { hiddenAt: null, hiddenReason: null, hiddenBy: null },
      });
      await BusinessReviewService.audit(
        tx,
        restaurantId,
        actor,
        'review.unhidden',
        'menu_item_review',
        id,
        { previousReason: row.hiddenReason ?? null },
      );
    });
    return { id, hiddenAt: null, hiddenReason: null };
  }

  /**
   * `GET business/:id/reviews/delivery` (MANAGER+): private delivery
   * ratings, newest first, and each driver's thumbs-down reasons listed by
   * name. No score, rank or leaderboard.
   */
  async deliveryFeedback(restaurantId: string, q: DeliveryFeedbackQueryDto) {
    const skip = Math.max(q.skip ?? 0, 0);
    const take = Math.min(Math.max(q.take ?? 25, 1), 100);
    const where: Prisma.DeliveryFeedbackWhereInput = {
      restaurantId,
      ...(q.driverId && { driverId: q.driverId }),
      ...(q.thumbs && { thumbs: q.thumbs }),
    };
    const run = limitConcurrency(dbFanoutLimit());
    const [rows, total, perDriver, drivers] = await Promise.all([
      run(() =>
        this.prisma.deliveryFeedback.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
          select: {
            id: true,
            orderId: true,
            driverId: true,
            thumbs: true,
            reasons: true,
            createdAt: true,
            order: { select: { orderNumber: true, dailyNumber: true } },
          },
        }),
      ),
      run(() => this.prisma.deliveryFeedback.count({ where })),
      run(() =>
        this.prisma.deliveryFeedback.findMany({
          where: { restaurantId, driverId: { not: null } },
          select: { driverId: true, thumbs: true, reasons: true },
          take: 10_000,
        }),
      ),
      run(() =>
        this.prisma.deliveryDriver.findMany({
          where: { restaurantId },
          select: { id: true, name: true },
        }),
      ),
    ]);
    const names = new Map(drivers.map((d) => [d.id, d.name]));
    const byDriver = new Map<
      string,
      {
        count: number;
        down: number;
        reasons: Record<DeliveryFeedbackReason, number>;
      }
    >();
    for (const f of perDriver) {
      if (!f.driverId) continue;
      const agg = byDriver.get(f.driverId) ?? {
        count: 0,
        down: 0,
        reasons: emptyReasonCounts(),
      };
      agg.count++;
      if (f.thumbs === 'down') {
        agg.down++;
        for (const r of f.reasons) {
          if (r in agg.reasons) agg.reasons[r as DeliveryFeedbackReason]++;
        }
      }
      byDriver.set(f.driverId, agg);
    }
    return {
      total,
      items: rows.map((f) => ({
        id: f.id,
        orderId: f.orderId,
        orderNumber: f.order.orderNumber,
        dailyNumber: f.order.dailyNumber ?? null,
        driverId: f.driverId,
        driverName: f.driverId ? (names.get(f.driverId) ?? null) : null,
        thumbs: f.thumbs as Thumbs,
        reasons: cleanDeliveryReasons('down', f.reasons),
        createdAt: f.createdAt.toISOString(),
      })),
      // By name: a list to read, never a ranking.
      drivers: [...byDriver.entries()]
        .map(([driverId, a]) => ({
          driverId,
          name: names.get(driverId) ?? '',
          ...a,
        }))
        .sort((x, y) => x.name.localeCompare(y.name)),
    };
  }

  // ==================== Platform admin ====================

  /**
   * `GET admin/reviews/hidden`: hidden visit reviews and dish ratings across
   * every business, newest hide first. Platform-wide by design (super admin
   * with two-step verification); filtered by business, reason and kind.
   */
  async adminHidden(q: AdminHiddenReviewQueryDto) {
    const skip = Math.max(q.skip ?? 0, 0);
    const take = Math.min(Math.max(q.take ?? 25, 1), 100);
    const filter = {
      hiddenAt: { not: null },
      ...(q.businessId && { restaurantId: q.businessId }),
      ...(q.reason && { hiddenReason: q.reason }),
    };
    const business = {
      select: { id: true, name: true, slug: true, logo: true },
    } as const;
    const want = (k: 'visit' | 'dish') => !q.kind || q.kind === k;
    // Enough of each kind to fill this page after merging by hide time.
    const window = skip + take;
    type HiddenRow = {
      id: string;
      kind: 'visit' | 'dish';
      rating: number;
      text: string | null;
      hiddenAt: Date;
      hiddenReason: string | null;
      hiddenBy: string | null;
      createdAt: Date;
      restaurant: {
        id: string;
        name: string;
        slug: string;
        logo: string | null;
      };
    };
    const select = {
      id: true,
      rating: true,
      hiddenAt: true,
      hiddenReason: true,
      hiddenBy: true,
      createdAt: true,
      restaurant: business,
    } as const;
    const run = limitConcurrency(dbFanoutLimit());
    const visits: HiddenRow[] = want('visit')
      ? (
          await run(() =>
            this.prisma.businessReview.findMany({
              where: filter,
              orderBy: { hiddenAt: 'desc' },
              take: window,
              select: { ...select, text: true },
            }),
          )
        ).map((r) => ({ ...r, kind: 'visit' }))
      : [];
    const dishes: HiddenRow[] = want('dish')
      ? (
          await run(() =>
            this.prisma.menuItemReview.findMany({
              where: filter,
              orderBy: { hiddenAt: 'desc' },
              take: window,
              select: { ...select, comment: true },
            }),
          )
        ).map(({ comment, ...r }) => ({
          ...r,
          kind: 'dish',
          text: comment,
        }))
      : [];
    const [visitCount, dishCount] = await Promise.all([
      want('visit')
        ? run(() => this.prisma.businessReview.count({ where: filter }))
        : 0,
      want('dish')
        ? run(() => this.prisma.menuItemReview.count({ where: filter }))
        : 0,
    ]);
    const items = [...visits, ...dishes]
      .sort((a, b) => b.hiddenAt.getTime() - a.hiddenAt.getTime())
      .slice(skip, skip + take)
      .map((r) => ({
        id: r.id,
        kind: r.kind,
        business: {
          id: r.restaurant.id,
          name: r.restaurant.name,
          slug: r.restaurant.slug,
          logo: r.restaurant.logo ?? null,
        },
        rating: r.rating,
        text: r.text ?? null,
        hiddenReason: r.hiddenReason as ReviewHideReason,
        hiddenAt: r.hiddenAt.toISOString(),
        hiddenBy: r.hiddenBy,
        createdAt: r.createdAt.toISOString(),
      }));
    return { total: visitCount + dishCount, items };
  }

  /**
   * `GET admin/reviews/restored` (QA-8 P3-10): reviews an owner or manager
   * un-hid in the last {@link RESTORED_WINDOW_DAYS} days, newest first, from
   * the business's own audit rows (`review.unhidden`), with the review as it
   * is now. The hidden queue only shows what is hidden, so without this a
   * hide-then-restore (or the summary swing it caused) left the platform
   * nothing to see. Platform-wide by design, like `adminHidden`.
   */
  async adminRestoredByBusiness(
    q: AdminRestoredReviewQueryDto,
    now: Date = new Date(),
  ) {
    const skip = Math.max(q.skip ?? 0, 0);
    const take = Math.min(Math.max(q.take ?? 25, 1), 100);
    const where = {
      action: 'review.unhidden',
      resource: { in: ['business_review', 'menu_item_review'] },
      createdAt: {
        gte: new Date(now.getTime() - RESTORED_WINDOW_DAYS * 86_400_000),
      },
      ...(q.businessId && { restaurantId: q.businessId }),
    };
    const [total, logs] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          restaurantId: true,
          userId: true,
          resource: true,
          resourceId: true,
          details: true,
          createdAt: true,
        },
      }),
    ]);
    const ids = (resource: string) =>
      logs
        .filter((l) => l.resource === resource && l.resourceId)
        .map((l) => l.resourceId as string);
    const reviewSelect = {
      id: true,
      restaurantId: true,
      rating: true,
      hiddenAt: true,
    } as const;
    const run = limitConcurrency(dbFanoutLimit());
    const [visits, dishes, businesses] = await Promise.all([
      run(() =>
        this.prisma.businessReview.findMany({
          where: { id: { in: ids('business_review') } },
          select: { ...reviewSelect, text: true },
        }),
      ),
      run(() =>
        this.prisma.menuItemReview.findMany({
          where: { id: { in: ids('menu_item_review') } },
          select: { ...reviewSelect, comment: true },
        }),
      ),
      run(() =>
        this.prisma.restaurant.findMany({
          where: { id: { in: [...new Set(logs.map((l) => l.restaurantId))] } },
          select: { id: true, name: true, slug: true, logo: true },
        }),
      ),
    ]);
    const visitById = new Map(visits.map((r) => [r.id, r]));
    const dishById = new Map(dishes.map((r) => [r.id, r]));
    const bizById = new Map(businesses.map((b) => [b.id, b]));
    return {
      total,
      items: logs.map((l) => {
        const kind: 'visit' | 'dish' =
          l.resource === 'menu_item_review' ? 'dish' : 'visit';
        const found =
          kind === 'visit'
            ? visitById.get(l.resourceId ?? '')
            : dishById.get(l.resourceId ?? '');
        // The review must still be this business's (ids are unique, but
        // never trust a join across tenants).
        const review = found?.restaurantId === l.restaurantId ? found : null;
        const b = bizById.get(l.restaurantId);
        const details = (l.details ?? {}) as { previousReason?: unknown };
        return {
          auditId: l.id,
          id: review?.id ?? null,
          kind,
          business: {
            id: l.restaurantId,
            name: b?.name ?? '',
            slug: b?.slug ?? '',
            logo: b?.logo ?? null,
          },
          rating: review?.rating ?? null,
          text: review
            ? (('text' in review ? review.text : review.comment) ?? null)
            : null,
          previousReason: isReviewHideReason(details.previousReason)
            ? details.previousReason
            : null,
          restoredAt: l.createdAt.toISOString(),
          restoredBy: l.userId,
          hiddenNow: !!review?.hiddenAt,
        };
      }),
    };
  }

  /**
   * `POST admin/reviews/:kind/:id/restore`: a platform admin restores a
   * hidden review. The business's audit trail gets a row too, so the owner
   * can see who restored it. The caller writes the platform audit row in
   * the same transaction (`platformAudit`).
   */
  async adminRestore(
    kind: 'visit' | 'dish',
    id: string,
    actor: ReviewActor,
    platformAudit: (
      tx: Prisma.TransactionClient,
      restaurantId: string,
      previousReason: string | null,
    ) => Promise<unknown>,
  ) {
    const row =
      kind === 'visit'
        ? await this.prisma.businessReview.findUnique({
            where: { id },
            select: {
              id: true,
              restaurantId: true,
              hiddenReason: true,
              hiddenAt: true,
            },
          })
        : await this.prisma.menuItemReview.findUnique({
            where: { id },
            select: {
              id: true,
              restaurantId: true,
              hiddenReason: true,
              hiddenAt: true,
            },
          });
    if (!row || !row.hiddenAt) {
      throw new NotFoundException({
        code: 'REVIEW_NOT_FOUND',
        message: 'No hidden review with this id.',
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const clear = { hiddenAt: null, hiddenReason: null, hiddenBy: null };
      if (kind === 'visit') {
        await tx.businessReview.updateMany({
          where: { id, restaurantId: row.restaurantId },
          data: clear,
        });
      } else {
        await tx.menuItemReview.updateMany({
          where: { id, restaurantId: row.restaurantId },
          data: clear,
        });
      }
      await BusinessReviewService.audit(
        tx,
        row.restaurantId,
        actor,
        'review.restored_by_platform',
        kind === 'visit' ? 'business_review' : 'menu_item_review',
        id,
        { previousReason: row.hiddenReason ?? null },
      );
      await platformAudit(tx, row.restaurantId, row.hiddenReason ?? null);
    });
    forgetPublicReviewSummary(row.restaurantId);
    this.logger.log(`Review restored by platform (${kind})`);
    return { id, hiddenAt: null, hiddenReason: null };
  }
}

import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
  HttpCode,
  HttpStatus,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOkResponse } from '@nestjs/swagger';
import { Session } from '@thallesp/nestjs-better-auth';
import type { Request } from 'express';
import {
  AllowAnonymous,
  BusinessRoles,
  RequireBusinessFeature,
  type UserSession,
} from 'src/lib/common';
import { LegacyBusinessIdInterceptor } from 'src/lib/common/interceptors/legacy-business-id.interceptor';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CustomerAuthGuard } from 'src/lib/common/guards/customer-auth.guard';
import { OptionalCustomerAuthGuard } from 'src/modules/customer-auth';
import {
  guestDeviceTracker,
  GUEST_READ_THROTTLE,
  ORDER_TRACKER_THROTTLE,
  TOKEN_TRACKER_THROTTLE,
} from 'src/lib/common/utils/qr-throttle.util';
import { ReviewService } from './review.service';
import {
  BusinessReviewService,
  type ReviewActor,
} from './business-review.service';
import {
  BookingReviewResultDto,
  BookingReviewSheetDto,
  DeliveryFeedbackListResponseDto,
  DeliveryFeedbackQueryDto,
  DishReviewListQueryDto,
  DishReviewListResponseDto,
  HideReviewDto,
  OrderFeedbackDto,
  MyReviewListResponseDto,
  OwnReviewDto,
  PublicReviewListQueryDto,
  PublicReviewListResponseDto,
  ReviewDeletedDto,
  ReviewModerationResultDto,
  ReviewReplyDto,
  ReviewReplyResultDto,
  ReviewSummaryResponseDto,
  SubmitReviewDto,
  TrackerReviewDto,
  TrackerReviewResultDto,
  TrackerReviewStateDto,
  UpdateMyReviewDto,
  VisitFeedbackListResponseDto,
  VisitReviewListQueryDto,
} from './dto/review.dto';

/**
 * Reviews are MANAGER+ on the staff side (CX8; CX9: STAFF has no nav entry
 * and the API denies them). ACCOUNTANT and STAFF are not listed.
 */
export const REVIEW_MANAGE_ROLES = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
] as const;

/**
 * Guest review writes (plan §12.2: 1 per 5 s, 3 a minute), counted per
 * review and guest device: the tracking token (or the review id on the
 * account routes) plus the `qr_did` cookie / `x-device-id`, with the IP in
 * the key (`guestDeviceTracker`). Guests on one restaurant Wi-Fi share only
 * the per-IP ceiling (60 a minute), never each other's budget (CX10, the
 * QA-3 #236 `GUEST_THROTTLE` pattern; CX8 counted these per IP).
 */
const perTrackerReview = guestDeviceTracker('trackingToken');
const perAccountReview = guestDeviceTracker('id');
const TRACKER_WRITE_THROTTLE = {
  short: { ttl: 5000, limit: 1, getTracker: perTrackerReview },
  medium: { ttl: 60000, limit: 3, getTracker: perTrackerReview },
  long: { ttl: 60000, limit: 60 },
};
const ACCOUNT_WRITE_THROTTLE = {
  short: { ttl: 5000, limit: 1, getTracker: perAccountReview },
  medium: { ttl: 60000, limit: 3, getTracker: perAccountReview },
  long: { ttl: 60000, limit: 60 },
};

const perBookingReview = guestDeviceTracker('token');
const BOOKING_WRITE_THROTTLE = {
  short: { ttl: 5000, limit: 1, getTracker: perBookingReview },
  medium: { ttl: 60000, limit: 3, getTracker: perBookingReview },
  long: { ttl: 60000, limit: 60 },
};

/** Public review lists: a guest read (QA-7; they were 60 / min per IP). */
const READ_THROTTLE = GUEST_READ_THROTTLE;
/** The tracker review sheets: per IP + token, then per IP (QA-7). */
const TRACKER_READ_THROTTLE = ORDER_TRACKER_THROTTLE;
const BOOKING_READ_THROTTLE = TOKEN_TRACKER_THROTTLE;

function actorOf(session: UserSession, req: Request): ReviewActor {
  const ua: unknown = req.headers['user-agent'];
  return {
    userId: session.user.id,
    ip: req.ip ?? null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 500) : null,
  };
}

@Controller()
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
// FND-1/FND-2: rows keep the deprecated `restaurantId` beside `businessId` until FND-3.
@UseInterceptors(LegacyBusinessIdInterceptor)
export class ReviewController {
  constructor(
    private readonly reviews: ReviewService,
    private readonly visits: BusinessReviewService,
  ) {}

  // ==================== Customer (signed in) ====================
  //
  // @AllowAnonymous only bypasses the global *staff* AuthGuard, which would
  // otherwise 401 every shopper. CustomerAuthGuard still requires a customer
  // session.

  @Post('order-online/:slug/reviews')
  @UseGuards(CustomerAuthGuard)
  @AllowAnonymous()
  @Throttle({
    short: { ttl: 2000, limit: 3 },
    medium: { ttl: 60000, limit: 15 },
  })
  async submit(
    @Param('slug') slug: string,
    @Body() dto: SubmitReviewDto,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    const businessId = await this.reviews.getBusinessIdBySlug(slug);
    return this.reviews.submitReview(businessId, req.endCustomer.id, dto);
  }

  @Get('order-online/:slug/me/reviews')
  @UseGuards(CustomerAuthGuard)
  @AllowAnonymous()
  async mine(
    @Param('slug') slug: string,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    const businessId = await this.reviews.getBusinessIdBySlug(slug);
    const reviews = await this.reviews.myReviews(
      businessId,
      req.endCustomer.id,
    );
    return { reviews };
  }

  /** The signed-in guest's visit reviews across every business (account). */
  @Get('customer-auth/me/reviews')
  @UseGuards(CustomerAuthGuard)
  @AllowAnonymous()
  @ApiOkResponse({ type: MyReviewListResponseDto })
  myVisitReviews(@Req() req: { endCustomer?: { id?: string } }) {
    return this.visits.myReviews(req.endCustomer.id);
  }

  @Put('customer-auth/me/reviews/:id')
  @UseGuards(CustomerAuthGuard)
  @AllowAnonymous()
  @Throttle(ACCOUNT_WRITE_THROTTLE)
  @ApiOkResponse({ type: OwnReviewDto })
  updateMyVisitReview(
    @Param('id') id: string,
    @Body() dto: UpdateMyReviewDto,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    return this.visits.updateMyReview(req.endCustomer.id, id, dto);
  }

  @Delete('customer-auth/me/reviews/:id')
  @UseGuards(CustomerAuthGuard)
  @AllowAnonymous()
  @Throttle(ACCOUNT_WRITE_THROTTLE)
  @ApiOkResponse({ type: ReviewDeletedDto })
  deleteMyVisitReview(
    @Param('id') id: string,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    return this.visits.deleteMyReview(req.endCustomer.id, id);
  }

  // ==================== Tracker (token holder) ====================

  /** What the post-order sheet needs: eligibility, the guest's review, the dishes. */
  @Get('public/order/track/:trackingToken/review')
  @AllowAnonymous()
  @Throttle(TRACKER_READ_THROTTLE)
  @ApiOkResponse({ type: TrackerReviewStateDto })
  trackerReview(@Param('trackingToken') token: string) {
    return this.visits.trackerState(token);
  }

  /** Stars + text + visibility, dish thumbs, delivery thumbs; a second send edits. */
  @Post('public/order/track/:trackingToken/review')
  @AllowAnonymous()
  @UseGuards(OptionalCustomerAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle(TRACKER_WRITE_THROTTLE)
  @ApiOkResponse({ type: TrackerReviewResultDto })
  submitTrackerReview(
    @Param('trackingToken') token: string,
    @Body() dto: TrackerReviewDto,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    return this.visits.submitTrackerReview(token, dto, {
      endCustomerId: req.endCustomer?.id ?? null,
    });
  }

  @Delete('public/order/track/:trackingToken/review')
  @AllowAnonymous()
  @Throttle(TRACKER_WRITE_THROTTLE)
  @ApiOkResponse({ type: ReviewDeletedDto })
  deleteTrackerReview(@Param('trackingToken') token: string) {
    return this.visits.deleteTrackerReview(token);
  }

  /** The earlier tracker feedback (`{ rating, comment }`): the same write, private. */
  @Post('public/order/track/:trackingToken/feedback')
  @AllowAnonymous()
  @Throttle(TRACKER_WRITE_THROTTLE)
  submitFeedback(
    @Param('trackingToken') token: string,
    @Body() body: OrderFeedbackDto,
  ) {
    return this.visits.submitLegacyFeedback(token, body);
  }

  // ==================== Booking tracker (CX11) ====================

  /** The review sheet of an online booking (seated or finished). */
  @Get('public/booking/:token/review')
  @AllowAnonymous()
  @Throttle(BOOKING_READ_THROTTLE)
  @ApiOkResponse({ type: BookingReviewSheetDto })
  bookingReview(@Param('token') token: string) {
    return this.visits.bookingReviewState(token);
  }

  /** Stars + text + visibility for the booked visit; a second send edits. */
  @Post('public/booking/:token/review')
  @AllowAnonymous()
  @UseGuards(OptionalCustomerAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Throttle(BOOKING_WRITE_THROTTLE)
  @ApiOkResponse({ type: BookingReviewResultDto })
  submitBookingReview(
    @Param('token') token: string,
    @Body() dto: UpdateMyReviewDto,
    @Req() req: { endCustomer?: { id?: string } },
  ) {
    return this.visits.submitBookingReview(token, dto, {
      endCustomerId: req.endCustomer?.id ?? null,
    });
  }

  @Delete('public/booking/:token/review')
  @AllowAnonymous()
  @Throttle(BOOKING_WRITE_THROTTLE)
  @ApiOkResponse({ type: ReviewDeletedDto })
  deleteBookingReview(@Param('token') token: string) {
    return this.visits.deleteBookingReview(token);
  }

  // ==================== Public ====================

  @Get('order-online/:slug/items/:menuItemId/reviews')
  @AllowAnonymous()
  @Throttle(READ_THROTTLE)
  async itemReviews(
    @Param('slug') slug: string,
    @Param('menuItemId') menuItemId: string,
  ) {
    const businessId = await this.reviews.getBusinessIdBySlug(slug);
    // Nothing while the owner keeps reviews (or dish ratings) private (CX9).
    if (!(await this.reviews.dishReviewsPublic(businessId))) {
      return { avgRating: null, reviewCount: 0, reviews: [] };
    }
    return this.reviews.listItemReviews(businessId, menuItemId);
  }

  /** The business's public visit reviews (only when the owner shows them). */
  @Get('public/business/:slug/reviews')
  @AllowAnonymous()
  @Throttle(READ_THROTTLE)
  @ApiOkResponse({ type: PublicReviewListResponseDto })
  publicReviews(
    @Param('slug') slug: string,
    @Query() query: PublicReviewListQueryDto,
  ) {
    return this.visits.publicList(slug, query);
  }

  // ==================== Staff (MANAGER+) ====================

  /** Dish ratings (stars and thumbs), newest first. */
  @Get('business/:businessId/reviews')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @ApiOkResponse({ type: DishReviewListResponseDto })
  adminList(
    @Param('businessId') businessId: string,
    @Query() query: DishReviewListQueryDto,
  ) {
    return this.reviews.adminList(businessId, query);
  }

  /** Visit reviews (public and private), newest first, with filters. */
  @Get('business/:businessId/reviews/visits')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @ApiOkResponse({ type: VisitFeedbackListResponseDto })
  visitFeedback(
    @Param('businessId') businessId: string,
    @Query() query: VisitReviewListQueryDto,
  ) {
    return this.visits.staffVisits(businessId, query);
  }

  @Get('business/:businessId/reviews/summary')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @ApiOkResponse({ type: ReviewSummaryResponseDto })
  summary(@Param('businessId') businessId: string) {
    return this.visits.staffSummary(businessId);
  }

  /** Private delivery ratings and each driver's reasons (no leaderboard). */
  @Get('business/:businessId/reviews/delivery')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  @ApiOkResponse({ type: DeliveryFeedbackListResponseDto })
  deliveryFeedback(
    @Param('businessId') businessId: string,
    @Query() query: DeliveryFeedbackQueryDto,
  ) {
    return this.visits.deliveryFeedback(businessId, query);
  }

  @Put('business/:businessId/reviews/visits/:reviewId/reply')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @ApiOkResponse({ type: ReviewReplyResultDto })
  reply(
    @Param('businessId') businessId: string,
    @Param('reviewId') reviewId: string,
    @Body() dto: ReviewReplyDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.visits.reply(
      businessId,
      reviewId,
      dto.text,
      actorOf(session, req),
    );
  }

  @Delete('business/:businessId/reviews/visits/:reviewId/reply')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @ApiOkResponse({ type: ReviewReplyResultDto })
  removeReply(
    @Param('businessId') businessId: string,
    @Param('reviewId') reviewId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.visits.removeReply(businessId, reviewId, actorOf(session, req));
  }

  @Post('business/:businessId/reviews/visits/:reviewId/hide')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReviewModerationResultDto })
  hideVisit(
    @Param('businessId') businessId: string,
    @Param('reviewId') reviewId: string,
    @Body() dto: HideReviewDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.visits.hideVisit(
      businessId,
      reviewId,
      dto.reason,
      actorOf(session, req),
    );
  }

  @Post('business/:businessId/reviews/visits/:reviewId/unhide')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReviewModerationResultDto })
  unhideVisit(
    @Param('businessId') businessId: string,
    @Param('reviewId') reviewId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.visits.unhideVisit(businessId, reviewId, actorOf(session, req));
  }

  @Post('business/:businessId/reviews/dishes/:reviewId/hide')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReviewModerationResultDto })
  hideDish(
    @Param('businessId') businessId: string,
    @Param('reviewId') reviewId: string,
    @Body() dto: HideReviewDto,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.visits.hideDish(
      businessId,
      reviewId,
      dto.reason,
      actorOf(session, req),
    );
  }

  @Post('business/:businessId/reviews/dishes/:reviewId/unhide')
  @BusinessRoles(...REVIEW_MANAGE_ROLES)
  // Pricing v3 §3.4: STARTER (plan + toggle); reads stay open in grace.
  @RequireBusinessFeature('reviews')
  @HttpCode(HttpStatus.OK)
  @ApiOkResponse({ type: ReviewModerationResultDto })
  unhideDish(
    @Param('businessId') businessId: string,
    @Param('reviewId') reviewId: string,
    @Session() session: UserSession,
    @Req() req: Request,
  ) {
    return this.visits.unhideDish(businessId, reviewId, actorOf(session, req));
  }
}

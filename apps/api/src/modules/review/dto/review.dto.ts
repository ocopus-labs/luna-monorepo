import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  MaxLength,
  ValidateNested,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  DELIVERY_FEEDBACK_REASONS,
  REVIEW_HIDE_REASONS,
  REVIEW_LIMITS,
  REVIEW_VISIBILITIES,
  THUMBS,
  type DeliveryFeedbackReason,
  type ReviewHideReason,
  type ReviewVisibility,
  type Thumbs,
} from '@ocopus/domain';

export class SubmitReviewDto {
  @IsString()
  @MaxLength(200)
  menuItemId: string;

  @IsString()
  @MaxLength(200)
  orderId: string;

  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

/**
 * The staff Reviews page's filters (QA: the nav entry 404'd): a page of the
 * newest first, optionally only one star rating.
 */
export class StaffReviewListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  skip?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  take?: number;

  /** Only reviews with this many stars (1–5). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;
}

export class DishReviewRowDto {
  id: string;
  menuItemId: string;
  menuItemName: string;
  /** `stars` (1–5) or `thumbs` (5 = up, 1 = down). */
  kind: string;
  rating: number;
  comment: string | null;
  createdAt: Date;
  /** First name and last initial ("Asha K."), or "Customer". */
  authorName: string;
  hiddenAt: Date | null;
  @ApiProperty({ enum: REVIEW_HIDE_REASONS, nullable: true })
  hiddenReason: ReviewHideReason | null;
}

export class DishReviewListResponseDto {
  total: number;
  reviews: DishReviewRowDto[];
}

/** A guest's review of their visit (`business_reviews`, CX8). */
export class VisitFeedbackRowDto {
  /** The review's id (reply / hide / unhide take it). */
  id: string;
  /** The order reviewed; null for a review of an online booking (CX11). */
  @ApiProperty({ nullable: true, type: String })
  orderId: string | null;
  @ApiProperty({ nullable: true, type: String })
  orderNumber: string | null;
  /** The call number the guest saw, when the order has one. */
  dailyNumber: number | null;
  @ApiProperty({ nullable: true, type: String })
  orderType: string | null;
  tableNumber: string | null;
  /** CX11: the online booking reviewed (else null). */
  @ApiProperty({ nullable: true, type: () => VisitBookingRefDto })
  booking: VisitBookingRefDto | null;
  rating: number;
  /** The guest's text (private reviews included: staff read them). */
  comment: string | null;
  /** When the guest sent it. */
  submittedAt: string;
  @ApiProperty({ enum: REVIEW_VISIBILITIES })
  visibility: ReviewVisibility;
  /** The name the guest chose to show on a public review; null = "Verified guest". */
  displayName: string | null;
  /** The owner's public reply. */
  reply: string | null;
  repliedAt: string | null;
  /** Set while hidden (with the listed reason). */
  hiddenAt: string | null;
  @ApiProperty({ enum: REVIEW_HIDE_REASONS, nullable: true })
  hiddenReason: ReviewHideReason | null;
  /** When the guest last edited it. */
  editedAt: string | null;
  /** `tracker` | `account` | `backfill` | `booking` (CX11). */
  source: string;
}

/** The online booking behind a visit review (CX11). */
export class VisitBookingRefDto {
  reservationId: string;
  /** `YYYY-MM-DD` and `HH:mm`, outlet time. */
  date: string;
  time: string;
  partySize: number;
}

export class VisitFeedbackListResponseDto {
  total: number;
  /** Average stars over every review of the business (not just this page); null when none. */
  average: number | null;
  items: VisitFeedbackRowDto[];
}

// ── CX8: staff list filters ───────────────────────────────────────────────

export class VisitReviewListQueryDto extends StaffReviewListQueryDto {
  @ApiProperty({ enum: REVIEW_VISIBILITIES, required: false })
  @IsOptional()
  @IsIn(REVIEW_VISIBILITIES)
  visibility?: ReviewVisibility;

  /** `all` (default: hidden ones too, flagged) · `only` · `exclude`. */
  @ApiProperty({ enum: ['all', 'only', 'exclude'], required: false })
  @IsOptional()
  @IsIn(['all', 'only', 'exclude'])
  hidden?: 'all' | 'only' | 'exclude';

  /** `yes` = replied, `no` = not yet. */
  @ApiProperty({ enum: ['yes', 'no'], required: false })
  @IsOptional()
  @IsIn(['yes', 'no'])
  replied?: 'yes' | 'no';
}

export class DishReviewListQueryDto extends StaffReviewListQueryDto {
  /** `all` (default) · `only` · `exclude`. */
  @ApiProperty({ enum: ['all', 'only', 'exclude'], required: false })
  @IsOptional()
  @IsIn(['all', 'only', 'exclude'])
  hidden?: 'all' | 'only' | 'exclude';
}

export class DeliveryFeedbackQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  skip?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  take?: number;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  driverId?: string;

  @ApiProperty({ enum: THUMBS, required: false })
  @IsOptional()
  @IsIn(THUMBS)
  thumbs?: Thumbs;
}

// ── CX8: staff actions ────────────────────────────────────────────────────

export class ReviewReplyDto {
  @IsString()
  @MaxLength(REVIEW_LIMITS.replyMax)
  text: string;
}

export class HideReviewDto {
  @ApiProperty({ enum: REVIEW_HIDE_REASONS })
  @IsIn(REVIEW_HIDE_REASONS)
  reason: ReviewHideReason;
}

export class RestoreReviewDto {
  /** Why the platform restored it (kept in the platform audit row). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  note?: string;
}

// ── CX8: the guest's tracker review ───────────────────────────────────────

/**
 * Tracker feedback (CUS-28): an integer rating and an optional comment. The
 * earlier `POST …/feedback` body, now an alias of the tracker review
 * (stored private).
 */
export class OrderFeedbackDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class TrackerDishThumbDto {
  @IsString()
  @MaxLength(200)
  menuItemId: string;

  /**
   * `up` / `down`; `null` clears this dish's thumb on an edit (CX10: an
   * un-tapped thumb is removed and leaves "liked %").
   */
  @ApiProperty({ enum: THUMBS, nullable: true })
  @ValidateIf((_, v) => v !== null)
  @IsIn(THUMBS)
  thumbs: Thumbs | null;
}

export class TrackerDeliveryFeedbackDto {
  @ApiProperty({ enum: THUMBS })
  @IsIn(THUMBS)
  thumbs: Thumbs;

  /** Quick reasons on a thumbs down (ignored on a thumbs up). */
  @ApiProperty({
    enum: DELIVERY_FEEDBACK_REASONS,
    isArray: true,
    required: false,
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REVIEW_LIMITS.deliveryReasonsMax)
  @IsIn(DELIVERY_FEEDBACK_REASONS, { each: true })
  reasons?: DeliveryFeedbackReason[];
}

/**
 * The post-order sheet in one request (plan §12.2): visit stars, optional
 * text, the guest's public/private choice and display name, thumbs per dish
 * and, on a delivery order, the private delivery rating. A second send edits.
 */
export class TrackerReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_LIMITS.textMax)
  text?: string;

  /** Default `private`: published only when the guest picks public. */
  @ApiProperty({ enum: REVIEW_VISIBILITIES, required: false })
  @IsOptional()
  @IsIn(REVIEW_VISIBILITIES)
  visibility?: ReviewVisibility;

  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_LIMITS.displayNameMax)
  displayName?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REVIEW_LIMITS.dishesMax)
  @ValidateNested({ each: true })
  @Type(() => TrackerDishThumbDto)
  dishes?: TrackerDishThumbDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => TrackerDeliveryFeedbackDto)
  delivery?: TrackerDeliveryFeedbackDto;
}

/** The visit review as its author sees it (never the delivery rating's content). */
export class OwnReviewDto {
  id: string;
  rating: number;
  text: string | null;
  @ApiProperty({ enum: REVIEW_VISIBILITIES })
  visibility: ReviewVisibility;
  displayName: string | null;
  createdAt: string;
  editedAt: string | null;
  /** The owner's public reply, if any. */
  reply: string | null;
  repliedAt: string | null;
  /** Hidden by the business (with a listed reason); the author still sees it. */
  hidden: boolean;
  /**
   * Held off the public page because its text has a phone number or an
   * email (QA-8 P2-3). Editing them out (or making it private) lifts it.
   */
  held: boolean;
}

export class ReviewDishNameDto {
  name: string;
}

export class ReviewDishTranslationsDto {
  hi?: ReviewDishNameDto;
  mr?: ReviewDishNameDto;
}

export class ReviewDishDto {
  menuItemId: string;
  name: string;
  /** The dish in Hindi / Marathi, when the menu has them. */
  translations?: ReviewDishTranslationsDto;
  @ApiProperty({ enum: THUMBS, nullable: true })
  thumbs: Thumbs | null;
}

export class TrackerReviewDeliveryDto {
  /** A delivery order: the sheet asks "How was the delivery?". */
  asked: boolean;
  /** The guest already rated it (its content is never sent back). */
  submitted: boolean;
}

export class TrackerReviewStateDto {
  /** The guest may write or edit now (served, inside the 30 days). */
  canReview: boolean;
  /** `ok` · `not_yet` (not served yet) · `window_closed`. */
  @ApiProperty({ enum: ['ok', 'not_yet', 'window_closed'] })
  eligibility: 'ok' | 'not_yet' | 'window_closed';
  windowEndsAt: string;
  review: OwnReviewDto | null;
  dishes: ReviewDishDto[];
  delivery: TrackerReviewDeliveryDto;
  /**
   * The business's Google reviews link, offered after sending exactly the
   * same way whatever the rating (no gating); null when the owner set none.
   */
  googleReviewUrl: string | null;
}

export class TrackerReviewResultDto {
  review: OwnReviewDto;
  /** Dish ratings saved in this send. */
  dishes: number;
  /** A delivery rating was saved. */
  delivery: boolean;
  /** Same for every rating (no gating). */
  googleReviewUrl: string | null;
}

export class ReviewDeletedDto {
  deleted: boolean;
}

// ── CX8: summary and delivery (staff) ─────────────────────────────────────

export class StarDistributionDto {
  @ApiProperty() '1': number;
  @ApiProperty() '2': number;
  @ApiProperty() '3': number;
  @ApiProperty() '4': number;
  @ApiProperty() '5': number;
}

export class VisitSummaryDto {
  count: number;
  average: number | null;
  last30Count: number;
  last30Average: number | null;
  publicCount: number;
  privateCount: number;
  hiddenCount: number;
  repliedCount: number;
  distribution: StarDistributionDto;
}

export class DishSummaryDto {
  count: number;
  likedPercent: number | null;
}

export class DeliverySummaryDto {
  count: number;
  up: number;
  down: number;
}

export class ReviewSummaryResponseDto {
  visits: VisitSummaryDto;
  dishes: DishSummaryDto;
  delivery: DeliverySummaryDto;
}

export class DeliveryFeedbackRowDto {
  id: string;
  orderId: string;
  orderNumber: string;
  dailyNumber: number | null;
  driverId: string | null;
  driverName: string | null;
  @ApiProperty({ enum: THUMBS })
  thumbs: Thumbs;
  @ApiProperty({ enum: DELIVERY_FEEDBACK_REASONS, isArray: true })
  reasons: DeliveryFeedbackReason[];
  createdAt: string;
}

export class DeliveryReasonCountsDto {
  @ApiProperty() late: number;
  @ApiProperty() cold: number;
  @ApiProperty() spilled: number;
  @ApiProperty() rude: number;
  @ApiProperty() couldnt_find: number;
}

/** One driver's thumbs-down reasons; listed by name (no ranking, no leaderboard). */
export class DriverFeedbackDto {
  driverId: string;
  name: string;
  count: number;
  down: number;
  reasons: DeliveryReasonCountsDto;
}

export class DeliveryFeedbackListResponseDto {
  total: number;
  items: DeliveryFeedbackRowDto[];
  drivers: DriverFeedbackDto[];
}

export class ReviewModerationResultDto {
  id: string;
  hiddenAt: string | null;
  @ApiProperty({ enum: REVIEW_HIDE_REASONS, nullable: true })
  hiddenReason: ReviewHideReason | null;
}

export class ReviewReplyResultDto {
  id: string;
  reply: string | null;
  repliedAt: string | null;
}

// ── CX8: public list ──────────────────────────────────────────────────────

export class PublicReviewListQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(10_000)
  skip?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  take?: number;
}

export class PublicReviewReplyDto {
  text: string;
  at: string;
}

export class PublicReviewRowDto {
  id: string;
  rating: number;
  text: string | null;
  /** The guest's chosen name; null = show "Verified guest". */
  displayName: string | null;
  createdAt: string;
  edited: boolean;
  reply: PublicReviewReplyDto | null;
}

export class PublicReviewSummaryDto {
  average: number | null;
  count: number;
  distribution: StarDistributionDto;
}

export class PublicReviewListResponseDto {
  /** The owner shows reviews publicly (`storefront.reviews.public`). */
  public: boolean;
  summary: PublicReviewSummaryDto | null;
  total: number;
  reviews: PublicReviewRowDto[];
}

// ── CX8: the signed-in guest's reviews (account) ──────────────────────────

export class MyReviewBusinessDto {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
}

export class MyReviewRowDto extends OwnReviewDto {
  business: MyReviewBusinessDto;
  /** The order reviewed; null for a booking review (CX11). */
  @ApiProperty({ nullable: true, type: String })
  orderNumber: string | null;
  /** `order` (a visit from an order) or `booking` (from an online booking, CX11). */
  @ApiProperty({ enum: ['order', 'booking'] })
  visit: 'order' | 'booking';
  /** Still inside the 30 days: edit and delete allowed. */
  canEdit: boolean;
}

export class MyReviewListResponseDto {
  reviews: MyReviewRowDto[];
}

export class UpdateMyReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating: number;

  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_LIMITS.textMax)
  text?: string;

  @ApiProperty({ enum: REVIEW_VISIBILITIES, required: false })
  @IsOptional()
  @IsIn(REVIEW_VISIBILITIES)
  visibility?: ReviewVisibility;

  @IsOptional()
  @IsString()
  @MaxLength(REVIEW_LIMITS.displayNameMax)
  displayName?: string;
}

// ── CX11: a review of an online booking (the booking tracker) ─────────────

/** `GET public/booking/:token/review`: what the booking's review sheet needs. */
export class BookingReviewSheetDto {
  /** Seated or finished, inside the 30 days from the booked slot. */
  canReview: boolean;
  @ApiProperty({ enum: ['ok', 'not_yet', 'window_closed'] })
  eligibility: 'ok' | 'not_yet' | 'window_closed';
  windowEndsAt: string;
  review: OwnReviewDto | null;
  /** Offered the same way whatever the rating (no gating). */
  @ApiProperty({ nullable: true, type: String })
  googleReviewUrl: string | null;
}

export class BookingReviewResultDto {
  review: OwnReviewDto;
  @ApiProperty({ nullable: true, type: String })
  googleReviewUrl: string | null;
}

// ── CX8: platform admin ───────────────────────────────────────────────────

export class AdminHiddenReviewQueryDto {
  @ApiProperty({ enum: ['visit', 'dish'], required: false })
  @IsOptional()
  @IsIn(['visit', 'dish'])
  kind?: 'visit' | 'dish';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  businessId?: string;

  @ApiProperty({ enum: REVIEW_HIDE_REASONS, required: false })
  @IsOptional()
  @IsIn(REVIEW_HIDE_REASONS)
  reason?: ReviewHideReason;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  skip?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  take?: number;
}

export class AdminHiddenReviewRowDto {
  id: string;
  @ApiProperty({ enum: ['visit', 'dish'] })
  kind: 'visit' | 'dish';
  business: MyReviewBusinessDto;
  rating: number;
  text: string | null;
  @ApiProperty({ enum: REVIEW_HIDE_REASONS })
  hiddenReason: ReviewHideReason;
  hiddenAt: string;
  /** The staff user id who hid it. */
  hiddenBy: string | null;
  createdAt: string;
}

export class AdminHiddenReviewListResponseDto {
  total: number;
  items: AdminHiddenReviewRowDto[];
}

// ── QA-8 P3-10: reviews a business restored ───────────────────────────────

export class AdminRestoredReviewQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  businessId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  skip?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  take?: number;
}

export class AdminRestoredReviewRowDto {
  /** The audit row of the un-hide. */
  auditId: string;
  /** The review (null once its author deleted it). */
  @ApiProperty({ nullable: true, type: String })
  id: string | null;
  @ApiProperty({ enum: ['visit', 'dish'] })
  kind: 'visit' | 'dish';
  business: MyReviewBusinessDto;
  @ApiProperty({ nullable: true, type: Number })
  rating: number | null;
  @ApiProperty({ nullable: true, type: String })
  text: string | null;
  /** Why it had been hidden. */
  @ApiProperty({ enum: REVIEW_HIDE_REASONS, nullable: true })
  previousReason: ReviewHideReason | null;
  restoredAt: string;
  /** The staff user id who restored it. */
  @ApiProperty({ nullable: true, type: String })
  restoredBy: string | null;
  /** Hidden again since (by anyone). */
  hiddenNow: boolean;
}

export class AdminRestoredReviewListResponseDto {
  total: number;
  items: AdminRestoredReviewRowDto[];
}

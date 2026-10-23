/**
 * Reviews (consumer-pages-plan v2 §4.16–§4.17, §7, CX8): the guest's
 * post-order sheet sends visit stars (`business_reviews`), optional thumbs per
 * dish (`menu_item_reviews`, kind `thumbs`) and, on a delivery order, private
 * delivery thumbs (`delivery_feedback`). Pure vocabulary and rules so the API
 * (which decides) and the web (which asks) agree.
 *
 * The rules, unchanged from v1 (§7.3):
 * - **No gating.** Every guest is asked the same way and every rating is
 *   accepted and stored with the visibility the guest chose. Nothing filters,
 *   delays or reroutes a low rating, and the Google hand-off is offered the
 *   same way after every rating (Google review policy; FTC 16 CFR 465).
 * - **No incentives.** Points are never given for a review.
 * - **Verified visits only**, one review per order, written within
 *   {@link REVIEW_WINDOW_DAYS} days; the author may edit or delete it.
 * - **Hide only with a listed reason** ({@link REVIEW_HIDE_REASONS}),
 *   audited, and a platform admin can restore it. A low rating is not a
 *   reason.
 * - **Delivery feedback is private** to the business's managers: never on a
 *   public page, never shown to the rider as a score, no leaderboard.
 */

/** The guest chose: shown on the business's public reviews page, or only to the business. */
export const REVIEW_VISIBILITIES = ['public', 'private'] as const;
export type ReviewVisibility = (typeof REVIEW_VISIBILITIES)[number];

/** A visit review starts private unless the guest picks public (consent to publish). */
export const DEFAULT_REVIEW_VISIBILITY: ReviewVisibility = 'private';

/** A guest may review an order this many days after it was placed (v1 decision). */
export const REVIEW_WINDOW_DAYS = 30;

export const REVIEW_LIMITS = {
  /** Visit review text. */
  textMax: 1000,
  /** The name the guest shows on a public review ("Asha K."). */
  displayNameMax: 40,
  /** The owner's public reply. */
  replyMax: 1000,
  /** Dish thumbs in one sheet. */
  dishesMax: 50,
  /** Quick reasons on one delivery rating. */
  deliveryReasonsMax: 5,
} as const;

/**
 * Why an owner, a manager or a platform admin may hide a review (IS
 * 19000:2022 moderation; FTC 16 CFR 465.7 allows removing these). A low or
 * unfair rating is deliberately not on the list.
 */
export const REVIEW_HIDE_REASONS = [
  'spam',
  'abusive',
  'personal_data',
  'off_topic',
  'conflict_of_interest',
  'illegal',
] as const;
export type ReviewHideReason = (typeof REVIEW_HIDE_REASONS)[number];

export function isReviewHideReason(v: unknown): v is ReviewHideReason {
  return typeof v === 'string' && (REVIEW_HIDE_REASONS as readonly string[]).includes(v);
}

// ── Dish thumbs ────────────────────────────────────────────────────────

/** `menu_item_reviews.kind`: 1–5 stars (signed-in dish reviews) or thumbs from the sheet. */
export const DISH_REVIEW_KINDS = ['stars', 'thumbs'] as const;
export type DishReviewKind = (typeof DISH_REVIEW_KINDS)[number];

export const THUMBS = ['up', 'down'] as const;
export type Thumbs = (typeof THUMBS)[number];

/** Thumbs are stored as 5 (up) or 1 (down) beside the older star rows (plan §4.16). */
export function thumbsToRating(t: Thumbs): 1 | 5 {
  return t === 'up' ? 5 : 1;
}

export function ratingToThumbs(rating: number): Thumbs {
  return rating >= 4 ? 'up' : 'down';
}

/** A dish rating counts as "liked" at 4 stars or more (thumbs up is stored as 5). */
export const DISH_LIKED_MIN_RATING = 4;

/** "92% liked": whole percent of liked ratings; null with no ratings. */
export function likedPercent(liked: number, total: number): number | null {
  if (!Number.isFinite(total) || total <= 0) return null;
  return Math.round((Math.max(0, Math.min(liked, total)) / total) * 100);
}

// ── Delivery feedback (private) ────────────────────────────────────────

/** Quick reasons on a thumbs-down delivery (plan §4.16). */
export const DELIVERY_FEEDBACK_REASONS = ['late', 'cold', 'spilled', 'rude', 'couldnt_find'] as const;
export type DeliveryFeedbackReason = (typeof DELIVERY_FEEDBACK_REASONS)[number];

/** Known reasons only, each once, in the list's order; none on a thumbs up. */
export function cleanDeliveryReasons(thumbs: Thumbs, reasons: readonly unknown[] | null | undefined): DeliveryFeedbackReason[] {
  if (thumbs === 'up' || !reasons) return [];
  const given = new Set(reasons.filter((r): r is string => typeof r === 'string'));
  return DELIVERY_FEEDBACK_REASONS.filter((r) => given.has(r));
}

// ── Eligibility ────────────────────────────────────────────────────────

/** Order statuses a guest may review from (the food reached them). */
export const REVIEWABLE_ORDER_STATUSES = ['ready', 'serving', 'completed'] as const;

/** When the review window of an order placed at `placedAt` closes. */
export function reviewWindowEndsAt(placedAt: Date): Date {
  return new Date(placedAt.getTime() + REVIEW_WINDOW_DAYS * 86_400_000);
}

export type ReviewEligibility = 'ok' | 'not_yet' | 'window_closed';

/**
 * May the token holder review (or edit their review of) this order now? A
 * delivery the rider marked `delivered` counts as the food reaching the
 * guest (QA-5 P1-4), even before the order itself is closed.
 */
export function reviewEligibility(
  order: { status: string; createdAt: Date; deliveryStatus?: string | null },
  now: Date,
): ReviewEligibility {
  const reached =
    (REVIEWABLE_ORDER_STATUSES as readonly string[]).includes(order.status) ||
    (order.deliveryStatus === 'delivered' && order.status !== 'cancelled');
  if (!reached) return 'not_yet';
  if (now.getTime() >= reviewWindowEndsAt(order.createdAt).getTime()) return 'window_closed';
  return 'ok';
}

/** Average stars to one decimal; null with none. */
export function averageStars(sum: number, count: number): number | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return Math.round((sum / count) * 10) / 10;
}

// ── Public names (CX9; PII follow-up L4 from CX8) ─────────────────────

/**
 * The name a public review shows is only ever the one the guest typed in
 * the sheet (`displayName`). Nothing is derived from their account on a
 * public page: a review without a chosen name reads "Verified guest" (the
 * web's words), and dish ratings carry no name at all (guest notice 1.2:
 * "Dish ratings are counted on the menu without your name").
 */
export function publicReviewerName(displayName: string | null | undefined): string | null {
  const t = typeof displayName === 'string' ? displayName.trim().slice(0, REVIEW_LIMITS.displayNameMax).trim() : '';
  return t ? t : null;
}

/**
 * What the sheet suggests as the public name when the guest is signed in:
 * first name + last initial ("Asha Kulkarni" → "Asha K."), the initials
 * rule. Only a suggestion in an editable field; the guest may clear it or
 * type anything (it is sent only when they choose public).
 */
export function suggestedReviewName(accountName: string | null | undefined): string {
  if (typeof accountName !== 'string') return '';
  const parts = accountName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  const first = parts[0]!;
  if (parts.length === 1) return first.slice(0, REVIEW_LIMITS.displayNameMax);
  const last = Array.from(parts[parts.length - 1]!)[0] ?? '';
  return `${first} ${last.toLocaleUpperCase()}.`.slice(0, REVIEW_LIMITS.displayNameMax);
}

/**
 * "92% liked" shows on a dish once this many guests rated it, so one
 * thumbs-down never brands a dish "0% liked" and one thumbs-up never
 * claims "100%".
 */
export const LIKED_PERCENT_MIN_RATINGS = 3;

/** Is a dish's liked share worth showing? */
export function showLikedPercent(likedPercentValue: number | null | undefined, ratings: number): boolean {
  return typeof likedPercentValue === 'number' && Number.isFinite(likedPercentValue) && ratings >= LIKED_PERCENT_MIN_RATINGS;
}

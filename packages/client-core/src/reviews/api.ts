import { unwrap, type Schema } from '@ocopus/contract';
import type { DeliveryFeedbackReason, ReviewHideReason, ReviewVisibility, Thumbs } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * Reviews (consumer-pages-plan v2 §7, CX8 API, CX9 web). Three audiences:
 *
 * - **Staff (MANAGER+):** visit reviews with filters, dish ratings, the
 *   private delivery ratings, a summary strip, reply, and hide with a listed
 *   reason / unhide. STAFF and ACCOUNTANT are refused by the API.
 * - **Guest:** the post-order sheet behind the tracking token, the public
 *   reviews page, and the account's own reviews.
 * - **Platform admin:** hidden reviews across businesses, restore.
 *
 * No gating anywhere: every rating is sent and stored the same way, and the
 * Google hand-off comes back identical for every rating.
 */

// ─────────────────────────────── Staff ───────────────────────────────

export type VisitFeedbackList = Schema<'VisitFeedbackListResponseDto'>;
export type VisitFeedbackRow = Schema<'VisitFeedbackRowDto'>;
export type DishReviewList = Schema<'DishReviewListResponseDto'>;
export type DishReviewRow = Schema<'DishReviewRowDto'>;
export type ReviewSummary = Schema<'ReviewSummaryResponseDto'>;
export type DeliveryFeedbackList = Schema<'DeliveryFeedbackListResponseDto'>;
export type DeliveryFeedbackRow = Schema<'DeliveryFeedbackRowDto'>;
export type DriverFeedback = Schema<'DriverFeedbackDto'>;
export type ReviewModerationResult = Schema<'ReviewModerationResultDto'>;
export type ReviewReplyResult = Schema<'ReviewReplyResultDto'>;

export type HiddenFilter = 'all' | 'only' | 'exclude';

export interface ReviewListFilter {
  /** Only this many stars (1–5); absent = all. */
  readonly rating?: number | null;
  readonly skip?: number;
  readonly take?: number;
  /** Hidden reviews: all (default), only hidden, or none hidden. */
  readonly hidden?: HiddenFilter | null;
}

export interface VisitReviewFilter extends ReviewListFilter {
  readonly visibility?: ReviewVisibility | null;
  readonly replied?: 'yes' | 'no' | null;
}

export interface DeliveryFeedbackFilter {
  readonly skip?: number;
  readonly take?: number;
  readonly thumbs?: Thumbs | null;
  readonly driverId?: string | null;
}

export const reviewKeys = {
  all: (businessId: string) => ['biz', businessId, 'reviews'] as const,
  visits: (businessId: string, f: VisitReviewFilter) =>
    [
      'biz',
      businessId,
      'reviews',
      'visits',
      f.rating ?? 'all',
      f.visibility ?? 'all',
      f.hidden ?? 'all',
      f.replied ?? 'all',
      f.skip ?? 0,
      f.take ?? 25,
    ] as const,
  dishes: (businessId: string, f: ReviewListFilter) =>
    ['biz', businessId, 'reviews', 'dishes', f.rating ?? 'all', f.hidden ?? 'all', f.skip ?? 0, f.take ?? 25] as const,
  delivery: (businessId: string, f: DeliveryFeedbackFilter) =>
    ['biz', businessId, 'reviews', 'delivery', f.thumbs ?? 'all', f.driverId ?? 'all', f.skip ?? 0, f.take ?? 25] as const,
  summary: (businessId: string) => ['biz', businessId, 'reviews', 'summary'] as const,
} as const;

const listQuery = (f: ReviewListFilter) => ({
  ...(f.rating ? { rating: f.rating } : {}),
  ...(f.skip ? { skip: f.skip } : {}),
  ...(f.hidden && f.hidden !== 'all' ? { hidden: f.hidden } : {}),
  take: f.take ?? 25,
});

export async function fetchVisitFeedback(
  client: PolicyClient,
  businessId: string,
  filter: VisitReviewFilter = {},
): Promise<VisitFeedbackList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/reviews/visits', {
      params: {
        path: { businessId },
        query: {
          ...listQuery(filter),
          ...(filter.visibility ? { visibility: filter.visibility } : {}),
          ...(filter.replied ? { replied: filter.replied } : {}),
        },
      },
    }),
  );
}

export async function fetchDishReviews(
  client: PolicyClient,
  businessId: string,
  filter: ReviewListFilter = {},
): Promise<DishReviewList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/reviews', {
      params: { path: { businessId }, query: listQuery(filter) },
    }),
  );
}

export async function fetchReviewSummary(client: PolicyClient, businessId: string): Promise<ReviewSummary> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/reviews/summary', { params: { path: { businessId } } }),
  );
}

export async function fetchDeliveryFeedback(
  client: PolicyClient,
  businessId: string,
  filter: DeliveryFeedbackFilter = {},
): Promise<DeliveryFeedbackList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/reviews/delivery', {
      params: {
        path: { businessId },
        query: {
          ...(filter.skip ? { skip: filter.skip } : {}),
          ...(filter.thumbs ? { thumbs: filter.thumbs } : {}),
          ...(filter.driverId ? { driverId: filter.driverId } : {}),
          take: filter.take ?? 25,
        },
      },
    }),
  );
}

export async function replyToReview(
  client: PolicyClient,
  businessId: string,
  reviewId: string,
  text: string,
): Promise<ReviewReplyResult> {
  return unwrap(
    client.api.PUT('/api/v1/business/{businessId}/reviews/visits/{reviewId}/reply', {
      params: { path: { businessId, reviewId } },
      body: { text },
    }),
  );
}

export async function removeReviewReply(
  client: PolicyClient,
  businessId: string,
  reviewId: string,
): Promise<ReviewReplyResult> {
  return unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/reviews/visits/{reviewId}/reply', {
      params: { path: { businessId, reviewId } },
    }),
  );
}

/** Hide a visit review or a dish rating, with a listed reason (never a low rating). */
export async function hideReview(
  client: PolicyClient,
  businessId: string,
  kind: 'visit' | 'dish',
  reviewId: string,
  reason: ReviewHideReason,
): Promise<ReviewModerationResult> {
  const params = { path: { businessId, reviewId } };
  return kind === 'visit'
    ? unwrap(
        client.api.POST('/api/v1/business/{businessId}/reviews/visits/{reviewId}/hide', {
          params,
          body: { reason },
        }),
      )
    : unwrap(
        client.api.POST('/api/v1/business/{businessId}/reviews/dishes/{reviewId}/hide', {
          params,
          body: { reason },
        }),
      );
}

export async function unhideReview(
  client: PolicyClient,
  businessId: string,
  kind: 'visit' | 'dish',
  reviewId: string,
): Promise<ReviewModerationResult> {
  const params = { path: { businessId, reviewId } };
  return kind === 'visit'
    ? unwrap(client.api.POST('/api/v1/business/{businessId}/reviews/visits/{reviewId}/unhide', { params }))
    : unwrap(client.api.POST('/api/v1/business/{businessId}/reviews/dishes/{reviewId}/unhide', { params }));
}

// ─────────────────────────────── Guest ───────────────────────────────

export type TrackerReviewState = Schema<'TrackerReviewStateDto'>;
export type TrackerReviewResult = Schema<'TrackerReviewResultDto'>;
export type OwnReview = Schema<'OwnReviewDto'>;
export type ReviewDish = Schema<'ReviewDishDto'>;
export type PublicReviewList = Schema<'PublicReviewListResponseDto'>;
export type PublicReviewRow = Schema<'PublicReviewRowDto'>;
export type MyReviewRow = Schema<'MyReviewRowDto'>;

/** What the post-order sheet sends (`POST public/order/track/:token/review`). */
export interface TrackerReviewInput {
  readonly rating: number;
  readonly text?: string;
  readonly visibility: ReviewVisibility;
  readonly displayName?: string;
  /** `thumbs: null` clears a dish's thumb on an edit (CX10). */
  readonly dishes?: readonly { readonly menuItemId: string; readonly thumbs: Thumbs | null }[];
  readonly delivery?: { readonly thumbs: Thumbs; readonly reasons?: readonly DeliveryFeedbackReason[] };
}

const tokenPath = (trackingToken: string) => ({ path: { trackingToken } });

export async function fetchTrackerReview(client: PolicyClient, token: string): Promise<TrackerReviewState> {
  return unwrap(client.api.GET('/api/v1/public/order/track/{trackingToken}/review', { params: tokenPath(token) }));
}

/** The sheet in one send; a second send edits. Text and name are sent trimmed, or not at all. */
export async function submitTrackerReview(
  client: PolicyClient,
  token: string,
  input: TrackerReviewInput,
): Promise<TrackerReviewResult> {
  return unwrap(
    client.api.POST('/api/v1/public/order/track/{trackingToken}/review', {
      params: tokenPath(token),
      body: trackerReviewBody(input) as Schema<'TrackerReviewDto'>,
    }),
  );
}

/** The request body: empty text and name left out; the name only goes with a public review. */
export function trackerReviewBody(input: TrackerReviewInput): Record<string, unknown> {
  const text = input.text?.trim();
  const name = input.displayName?.trim();
  return {
    rating: input.rating,
    visibility: input.visibility,
    ...(text && { text }),
    ...(name && input.visibility === 'public' && { displayName: name }),
    ...(input.dishes && input.dishes.length > 0 && { dishes: input.dishes.map((d) => ({ ...d })) }),
    ...(input.delivery && {
      delivery: {
        thumbs: input.delivery.thumbs,
        ...(input.delivery.thumbs === 'down' && input.delivery.reasons && input.delivery.reasons.length > 0
          ? { reasons: [...input.delivery.reasons] }
          : {}),
      },
    }),
  };
}

export async function deleteTrackerReview(client: PolicyClient, token: string): Promise<boolean> {
  const r = await unwrap(
    client.api.DELETE('/api/v1/public/order/track/{trackingToken}/review', { params: tokenPath(token) }),
  );
  return r.deleted;
}

export const publicReviewKeys = {
  list: (slug: string, rating: number | null, skip: number) => ['store', slug, 'reviews', rating ?? 'all', skip] as const,
} as const;

export const PUBLIC_REVIEWS_PAGE = 20;

export async function fetchPublicReviews(
  client: PolicyClient,
  slug: string,
  q: { rating?: number | null; skip?: number; take?: number } = {},
): Promise<PublicReviewList> {
  return unwrap(
    client.api.GET('/api/v1/public/business/{slug}/reviews', {
      params: {
        path: { slug },
        query: {
          ...(q.rating ? { rating: q.rating } : {}),
          ...(q.skip ? { skip: q.skip } : {}),
          take: q.take ?? PUBLIC_REVIEWS_PAGE,
        },
      },
    }),
  );
}

export async function fetchMyReviews(client: PolicyClient): Promise<MyReviewRow[]> {
  const r = await unwrap(client.api.GET('/api/v1/customer-auth/me/reviews'));
  return r.reviews;
}

export interface MyReviewInput {
  readonly rating: number;
  readonly text?: string;
  readonly visibility: ReviewVisibility;
  readonly displayName?: string;
}

export async function updateMyReview(client: PolicyClient, id: string, input: MyReviewInput): Promise<OwnReview> {
  const text = input.text?.trim();
  const name = input.displayName?.trim();
  return unwrap(
    client.api.PUT('/api/v1/customer-auth/me/reviews/{id}', {
      params: { path: { id } },
      body: {
        rating: input.rating,
        visibility: input.visibility,
        // An empty text clears it (the API stores null for blank text).
        text: text ?? '',
        ...(name && input.visibility === 'public' ? { displayName: name } : { displayName: '' }),
      } as Schema<'UpdateMyReviewDto'>,
    }),
  );
}

export async function deleteMyReview(client: PolicyClient, id: string): Promise<boolean> {
  const r = await unwrap(client.api.DELETE('/api/v1/customer-auth/me/reviews/{id}', { params: { path: { id } } }));
  return r.deleted;
}

// ─────────────────────────────── Platform admin ───────────────────────────────

export type AdminHiddenReviewList = Schema<'AdminHiddenReviewListResponseDto'>;
export type AdminHiddenReviewRow = Schema<'AdminHiddenReviewRowDto'>;

export interface AdminHiddenReviewFilter {
  readonly kind?: 'visit' | 'dish' | null;
  readonly businessId?: string | null;
  readonly reason?: ReviewHideReason | null;
  readonly skip?: number;
  readonly take?: number;
}

export const ADMIN_HIDDEN_REVIEWS_PAGE = 25;

export const adminReviewKeys = {
  all: ['admin', 'reviews'] as const,
  hidden: (f: AdminHiddenReviewFilter) =>
    ['admin', 'reviews', 'hidden', f.kind ?? 'all', f.businessId ?? 'all', f.reason ?? 'all', f.skip ?? 0] as const,
  restored: (f: AdminRestoredReviewFilter) =>
    ['admin', 'reviews', 'restored', f.businessId ?? 'all', f.skip ?? 0] as const,
} as const;

// QA-8 P3-10: reviews a business un-hid (the last 90 days).
export type AdminRestoredReviewList = Schema<'AdminRestoredReviewListResponseDto'>;
export type AdminRestoredReviewRow = Schema<'AdminRestoredReviewRowDto'>;

export interface AdminRestoredReviewFilter {
  readonly businessId?: string | null;
  readonly skip?: number;
  readonly take?: number;
}

export const ADMIN_RESTORED_REVIEWS_PAGE = 10;

export async function fetchRestoredReviews(
  client: PolicyClient,
  f: AdminRestoredReviewFilter = {},
): Promise<AdminRestoredReviewList> {
  return unwrap(
    client.api.GET('/api/v1/admin/reviews/restored', {
      params: {
        query: {
          ...(f.businessId ? { businessId: f.businessId } : {}),
          ...(f.skip ? { skip: f.skip } : {}),
          take: f.take ?? ADMIN_RESTORED_REVIEWS_PAGE,
        },
      },
    }),
  );
}

export async function fetchHiddenReviews(
  client: PolicyClient,
  f: AdminHiddenReviewFilter = {},
): Promise<AdminHiddenReviewList> {
  return unwrap(
    client.api.GET('/api/v1/admin/reviews/hidden', {
      params: {
        query: {
          ...(f.kind ? { kind: f.kind } : {}),
          ...(f.businessId ? { businessId: f.businessId } : {}),
          ...(f.reason ? { reason: f.reason } : {}),
          ...(f.skip ? { skip: f.skip } : {}),
          take: f.take ?? ADMIN_HIDDEN_REVIEWS_PAGE,
        },
      },
    }),
  );
}

export async function restoreReview(
  client: PolicyClient,
  kind: 'visit' | 'dish',
  id: string,
  note?: string,
): Promise<ReviewModerationResult> {
  const n = note?.trim();
  return unwrap(
    client.api.POST('/api/v1/admin/reviews/{kind}/{id}/restore', {
      params: { path: { kind, id } },
      body: n ? { note: n } : {},
    }),
  );
}

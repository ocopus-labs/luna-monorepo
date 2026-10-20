import { unwrap, type Schema } from '@ocopus/contract';
import type { PolicyClient } from '../http/clients';

/**
 * The staff Reviews page (QA: the nav entry 404'd), read-only: guests'
 * ratings of their visit from the order tracker and dish reviews from
 * signed-in guests, newest first, with a star filter. The full reviews
 * feature (replies, hiding, public reviews) is consumer-pages CP3/CP4.
 */

export type VisitFeedbackList = Schema<'VisitFeedbackListResponseDto'>;
export type VisitFeedbackRow = Schema<'VisitFeedbackRowDto'>;
export type DishReviewList = Schema<'DishReviewListResponseDto'>;
export type DishReviewRow = Schema<'DishReviewRowDto'>;

export interface ReviewListFilter {
  /** Only this many stars (1–5); absent = all. */
  readonly rating?: number | null;
  readonly skip?: number;
  readonly take?: number;
}

export const reviewKeys = {
  all: (businessId: string) => ['biz', businessId, 'reviews'] as const,
  visits: (businessId: string, f: ReviewListFilter) =>
    ['biz', businessId, 'reviews', 'visits', f.rating ?? 'all', f.skip ?? 0, f.take ?? 25] as const,
  dishes: (businessId: string, f: ReviewListFilter) =>
    ['biz', businessId, 'reviews', 'dishes', f.rating ?? 'all', f.skip ?? 0, f.take ?? 25] as const,
} as const;

const query = (f: ReviewListFilter) => ({
  ...(f.rating ? { rating: f.rating } : {}),
  ...(f.skip ? { skip: f.skip } : {}),
  take: f.take ?? 25,
});

export async function fetchVisitFeedback(
  client: PolicyClient,
  businessId: string,
  filter: ReviewListFilter = {},
): Promise<VisitFeedbackList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/reviews/visits', {
      params: { path: { businessId }, query: query(filter) },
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
      params: { path: { businessId }, query: query(filter) },
    }),
  );
}

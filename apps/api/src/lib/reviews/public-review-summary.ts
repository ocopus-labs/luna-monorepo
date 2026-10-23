import { averageStars } from '@ocopus/domain';
import type { PrismaService } from 'src/modules/prisma/prisma.service';

/**
 * The public rating line ("4.6 · 132 verified visits", CX8 / plan §7.1):
 * public, not hidden visit reviews of one business. Private reviews and
 * delivery ratings never count. Memoised 60 s per business (plan §16), so the
 * business home doesn't pay a query on every view.
 *
 * Tenant safety: keyed and filtered on the business id the caller resolved
 * from the slug.
 */
export interface PublicReviewSummary {
  average: number | null;
  count: number;
}

const TTL_MS = 60_000;
const MAX_ENTRIES = 5_000;
const memo = new Map<string, { at: number; value: PublicReviewSummary }>();

export async function publicReviewSummary(
  prisma: Pick<PrismaService, 'businessReview'>,
  restaurantId: string,
  now: number = Date.now(),
): Promise<PublicReviewSummary> {
  const hit = memo.get(restaurantId);
  if (hit && now - hit.at < TTL_MS) return hit.value;
  const g = await prisma.businessReview.aggregate({
    where: { restaurantId, visibility: 'public', hiddenAt: null },
    _sum: { rating: true },
    _count: { _all: true },
  });
  const count = g._count._all;
  const value = { average: averageStars(g._sum.rating ?? 0, count), count };
  if (memo.size >= MAX_ENTRIES) memo.clear();
  memo.set(restaurantId, { at: now, value });
  return value;
}

/** Prime the memo with a summary just computed elsewhere (the public reviews list). */
export function rememberPublicReviewSummary(
  restaurantId: string,
  value: PublicReviewSummary,
  now: number = Date.now(),
): void {
  if (memo.size >= MAX_ENTRIES) memo.clear();
  memo.set(restaurantId, { at: now, value });
}

/** Drop a business's memoised summary (a review was written, hidden or restored). */
export function forgetPublicReviewSummary(restaurantId: string): void {
  memo.delete(restaurantId);
}

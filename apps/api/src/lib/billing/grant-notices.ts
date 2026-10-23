import {
  featureGranted,
  grantSlugTier,
  tierRank,
  type FeatureTier,
} from '@ocopus/domain';
import type { GrantNoticeStage } from '../i18n/email-copy';
import { DAY_MS } from './billing-config';

/**
 * Pricing v3 P3: when a grandfather or comp grant's owner hears about it
 * (PLANS.md §8: day 0, 30 days and 7 days before the end), plus one notice
 * when it has ended. Plain functions (src/lib); `GrantNoticeService` sends.
 *
 * - `start`: the grant was created in the last `START_WINDOW_DAYS` and more
 *   than 30 days are left (a shorter grant starts at `t30` / `t7`);
 * - `t30`: 30 to 7 days left; `t7`: under 7 days left;
 * - `t0`: it ended by expiry in the last `ENDED_WINDOW_DAYS` (a revoked
 *   grant gets no notice: the admin who ended it says why).
 *
 * Each (business, source, end, stage) sends once: the key goes in
 * `notice_deliveries` (`BillingNoticeService.deliver`), so no migration.
 */
export const START_WINDOW_DAYS = 14;
export const ENDED_WINDOW_DAYS = 3;
export const NOTICE_SOURCES = ['grandfather', 'comp'] as const;

export interface NoticeGrant {
  slug: string;
  source: string;
  createdAt: Date;
  expiresAt: Date | null;
  endedAt: Date | null;
  endReason: string | null;
}

export function grantNoticeStage(
  g: NoticeGrant,
  now: Date,
): GrantNoticeStage | null {
  if (!g.expiresAt) return null;
  if (!(NOTICE_SOURCES as readonly string[]).includes(g.source)) return null;
  const left = g.expiresAt.getTime() - now.getTime();
  if (left <= 0) {
    if (g.endReason === 'revoked') return null;
    return -left <= ENDED_WINDOW_DAYS * DAY_MS ? 't0' : null;
  }
  if (g.endedAt) return null;
  if (left <= 7 * DAY_MS) return 't7';
  if (left <= 30 * DAY_MS) return 't30';
  if (now.getTime() - g.createdAt.getTime() <= START_WINDOW_DAYS * DAY_MS) {
    return 'start';
  }
  return null;
}

/** The notice key: once per business, source, end and stage. */
export function grantNoticeKey(
  stage: GrantNoticeStage,
  source: string,
  restaurantId: string,
  expiresAt: Date,
): string {
  return `grant_${stage}:${source}:${restaurantId}:${expiresAt.toISOString()}`;
}

/**
 * Whether the business's own plan (no grants) already gives every grant
 * slug: then "it ends, choose a plan" would be wrong, so no notice.
 */
export function coveredByPlan(
  baseTier: FeatureTier,
  enabledFeatures: readonly string[],
  slugs: readonly string[],
): boolean {
  return slugs.every((slug) => {
    const tier = grantSlugTier(slug);
    if (tier) return tierRank(baseTier) >= tierRank(tier);
    return featureGranted(baseTier, slug, enabledFeatures);
  });
}

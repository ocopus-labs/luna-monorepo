import { planSlugFamily } from '@ocopus/domain';

/**
 * Pure helpers for `scripts/migrate-plans-v2.ts` (plans v2), here so the
 * mapping is unit-tested. Plain functions, no `@Injectable` (src/lib).
 */

/** The v1 plan families the v2 ladder replaces. */
export const PLANS_V1_FAMILIES = ['free', 'pro', 'enterprise'] as const;

export interface PlanRow {
  id: string;
  slug: string;
  status: string;
}

/**
 * Retired plan id -> its family's v2 plan id. A retired row is any row of a
 * v1 family (`pro`, `pro-v1`, `pro-v2`, ...) that is not the canonical v2
 * row; only archived rows qualify, so a live custom version is never moved.
 */
export function retiredToV2(plans: PlanRow[]): Map<string, PlanRow> {
  const out = new Map<string, PlanRow>();
  for (const fam of PLANS_V1_FAMILIES) {
    const v2 = plans.find((p) => p.slug === fam && p.status === 'active');
    if (!v2) continue;
    for (const p of plans) {
      if (p.id === v2.id || p.status !== 'archived') continue;
      if (planSlugFamily(p.slug) === fam) out.set(p.id, v2);
    }
  }
  return out;
}

/** Gateway-billed rows keep their plan until the gateway moves (see header). */
export function isGatewayBilled(row: {
  source: string;
  dodoSubscriptionId: string | null;
}): boolean {
  return !!row.dodoSubscriptionId;
}

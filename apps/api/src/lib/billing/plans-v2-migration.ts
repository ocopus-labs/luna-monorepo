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
 * Retired plan id -> its family's v2 plan id. A retired row is any archived
 * row of a v1 family (`pro-v1`, `pro-v2`, ...) other than the canonical v2
 * row. The migration archives every version of the three families, so all
 * of them move; a version an admin creates after it (`pro-v3`, active) is
 * not a source.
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

/**
 * Gateway-billed rows keep their plan until the gateway moves (see header).
 * The one helper (`gateway-billed.ts`), re-exported for the script.
 */
export { hasGatewaySubscription as isGatewayBilled } from './gateway-billed';

import {
  BUSINESS_TYPE_CONFIGS,
  FEATURE_REGISTRY,
  LAUNCH_CONFIG,
  TIER_ORDER,
  planSlugToTier,
  type FeatureDefinition,
} from '@ocopus/domain';
import { CLAIMED_SLUGS } from '../content/claims';

/**
 * Pricing view model (marketing-brief §2.3). Amounts, limits and the GST flag
 * come only from the API; the per-plan rows only from the registry ∩ the
 * claims allowlist. Pure functions, shared by the static pages and the
 * browser revalidation (src/scripts/pricing-live.ts).
 */

export { limitLabel, priceLabel } from './price-format';

/** Slugs whose CTA is "Email us" instead of the trial (brief §2.3). */
export const SALES_PLANS: ReadonlySet<string> = new Set(['enterprise']);

export interface FeatureRow {
  readonly slug: string;
  readonly label: string;
  readonly minimumTier: FeatureDefinition['minimumTier'];
  /** A slot-limited extra on Free for the launch types (vs core, always on). */
  readonly extra: boolean;
}

export interface FeatureGroup {
  readonly id: string;
  readonly title: string;
  readonly rows: readonly FeatureRow[];
}

const GROUP_TITLES: Readonly<Record<string, string>> = {
  operations: 'Running service',
  management: 'Running the business',
};

/** Core for every launch type (pos, orders, customers, analytics). */
function launchCoreSlugs(): Set<string> {
  const sets = LAUNCH_CONFIG.launchBusinessTypes.map(
    (t) => new Set(BUSINESS_TYPE_CONFIGS[t]?.coreFeatures ?? []),
  );
  return new Set([...(sets[0] ?? [])].filter((s) => sets.every((set) => set.has(s))));
}

/** Registry ∩ allowlist, grouped by `sidebarGroup`, in registry order. */
export function featureGroups(): FeatureGroup[] {
  const core = launchCoreSlugs();
  const groups = new Map<string, FeatureRow[]>();
  for (const f of FEATURE_REGISTRY) {
    if (!CLAIMED_SLUGS.has(f.slug)) continue;
    const rows = groups.get(f.sidebarGroup) ?? [];
    rows.push({ slug: f.slug, label: f.labels.default, minimumTier: f.minimumTier, extra: !core.has(f.slug) });
    groups.set(f.sidebarGroup, rows);
  }
  return [...groups].map(([id, rows]) => ({ id, title: GROUP_TITLES[id] ?? id, rows }));
}

export type Availability = 'included' | 'extra' | 'no';

/**
 * Whether a plan has a row: the tier rule (`planSlugToTier`, unknown slugs
 * fail closed to FREE). On the Free tier, extras are slot-limited.
 */
export function availability(planSlug: string, row: FeatureRow): Availability {
  const tier = planSlugToTier(planSlug);
  if (TIER_ORDER[tier] < TIER_ORDER[row.minimumTier]) return 'no';
  return tier === 'FREE' && row.extra ? 'extra' : 'included';
}

/** "3 extras of your choice for a restaurant (2 for a café)", from `freeExtraSlots`. */
export function freeExtrasNote(): string {
  const names: Readonly<Record<string, string>> = {
    restaurant: 'a restaurant',
    cafe: 'a café',
    bar: 'a bar',
    food_truck: 'a food truck',
  };
  const bySlots = new Map<number, string[]>();
  for (const t of LAUNCH_CONFIG.launchBusinessTypes) {
    const n = BUSINESS_TYPE_CONFIGS[t]?.freeExtraSlots;
    if (typeof n !== 'number') continue;
    bySlots.set(n, [...(bySlots.get(n) ?? []), names[t] ?? t]);
  }
  const parts = [...bySlots].sort((a, b) => b[0] - a[0]);
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs.at(-1)}` : xs[0]);
  const [first, ...rest] = parts;
  if (!first) return '';
  const head = `Free includes ${first[0]} extras of your choice for ${list(first[1])}`;
  const tail = rest.map(([n, xs]) => `${n} for ${list(xs)}`).join('; ');
  return tail ? `${head} (${tail}).` : `${head}.`;
}

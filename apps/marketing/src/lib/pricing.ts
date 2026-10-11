import {
  FEATURE_REGISTRY,
  FREE_PICK_LIMIT,
  FREE_PICK_SLUGS,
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

export { limitLabel, priceLabel, priceView } from './price-format';

/** Slugs whose CTA is "Email us" instead of the trial (brief §2.3). */
export const SALES_PLANS: ReadonlySet<string> = new Set(['enterprise']);

export interface FeatureRow {
  readonly slug: string;
  readonly label: string;
  readonly minimumTier: FeatureDefinition['minimumTier'];
  /** One of the Free plan's module picks (`freePick`): Free switches on a few of them. */
  readonly freePick: boolean;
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

/**
 * Row labels in plain sentence case, the words the app's plan cards use
 * (apps/web plan-features.ts). Anything else falls back to the registry label.
 */
const ROW_LABELS: Readonly<Record<string, string>> = {
  pos: 'POS with GST bills',
  orders: 'Orders',
  tables: 'Tables and floor plan',
  menu: 'Menu',
  reservations: 'Reservations and waitlist',
  'qr-ordering': 'QR ordering at the table',
  kds: 'Kitchen display',
  inventory: 'Inventory and recipes',
  customers: 'Customers',
  loyalty: 'Loyalty points',
  coupons: 'Coupons',
  campaigns: 'Email campaigns',
  team: 'Team and roles',
  scheduling: 'Staff scheduling',
  expenses: 'Expenses, with the GST return',
  analytics: 'Home dashboard',
  'full-analytics': 'Full analytics, reports and exports',
  'ai-assistant': 'The assistant',
};

/** Registry ∩ allowlist, grouped by `sidebarGroup`, in registry order. */
export function featureGroups(): FeatureGroup[] {
  const groups = new Map<string, FeatureRow[]>();
  for (const f of FEATURE_REGISTRY) {
    if (!CLAIMED_SLUGS.has(f.slug)) continue;
    const rows = groups.get(f.sidebarGroup) ?? [];
    rows.push({ slug: f.slug, label: ROW_LABELS[f.slug] ?? f.labels.default, minimumTier: f.minimumTier, freePick: !!f.freePick });
    groups.set(f.sidebarGroup, rows);
  }
  return [...groups].map(([id, rows]) => ({ id, title: GROUP_TITLES[id] ?? id, rows }));
}

export type Availability = 'included' | 'pick' | 'no';

/**
 * Whether a plan has a row: the tier rule (`planSlugToTier`; unknown slugs
 * fail closed to FREE). On Free, a `freePick` module is "pick": the owner
 * switches on up to `FREE_PICK_LIMIT` of them (featureGranted in the domain).
 */
export function availability(planSlug: string, row: FeatureRow): Availability {
  const tier = planSlugToTier(planSlug);
  if (TIER_ORDER[tier] >= TIER_ORDER[row.minimumTier]) return 'included';
  return tier === 'FREE' && row.freePick ? 'pick' : 'no';
}

/** The Free picks in the order owners read them (as in the app's plan cards). */
const PICK_ORDER = ['coupons', 'reservations', 'expenses'];

/** "On Free, switch on any 2 of coupons, reservations and expenses." */
export function freePicksNote(): string {
  const slugs = [...PICK_ORDER.filter((s) => FREE_PICK_SLUGS.includes(s)), ...FREE_PICK_SLUGS.filter((s) => !PICK_ORDER.includes(s))];
  const names = slugs.map((s) => FEATURE_REGISTRY.find((f) => f.slug === s)?.labels.default.toLowerCase() ?? s);
  if (names.length === 0) return '';
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  return `On Free, switch on any ${FREE_PICK_LIMIT} of ${list}. Starter and above include all of them.`;
}

/** Short names for the one-line plan summaries. */
const SHORT: Readonly<Record<string, string>> = {
  reservations: 'reservations',
  'qr-ordering': 'QR table ordering',
  expenses: 'expenses',
  coupons: 'coupons',
  scheduling: 'staff rotas',
  kds: 'the kitchen display',
  inventory: 'inventory with recipes',
  loyalty: 'loyalty points',
  'full-analytics': 'full reports',
  campaigns: 'email campaigns',
  'ai-assistant': 'the assistant',
};

/**
 * The line under a plan's name, generated from the registry tiers ∩ the
 * allowlist so it can't claim what the tier doesn't grant: Free names what it
 * runs on; a paid tier names what it adds over the one below. The API's
 * `description` is admin-edited free text and isn't rendered (PRD 19 edge
 * case 9).
 */
export function planSummary(planSlug: string, contactSales = false): string {
  const tier = planSlugToTier(planSlug);
  if (contactSales || tier === 'ENTERPRISE') return 'For groups and chains with many outlets, priced with you.';
  if (tier === 'FREE') return 'For a small counter: POS with GST bills, KOT, tables and menu.';
  const adds = FEATURE_REGISTRY.filter((f) => f.minimumTier === tier && CLAIMED_SLUGS.has(f.slug)).map((f) => SHORT[f.slug] ?? f.labels.default.toLowerCase());
  if (adds.length === 0) return '';
  const list = adds.length > 1 ? `${adds.slice(0, -1).join(', ')} and ${adds.at(-1)}` : adds[0];
  return `Adds ${list}.`;
}

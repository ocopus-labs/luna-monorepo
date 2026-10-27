import {
  FEATURE_REGISTRY,
  FEATURE_TIERS,
  TIER_LABELS,
  FREE_PICK_LIMIT,
  FREE_PICK_SLUGS,
  TIER_ORDER,
  planSlugToTier,
  type FeatureDefinition,
  type FeatureTier,
} from '@ocopus/domain';
import { CLAIMED_SLUGS } from '../content/claims';
import { formatCount, type PlanLimit } from '@ocopus/client-core';
import { BRAND } from './config';
import type { PlansSnapshot } from './plans';

/**
 * Pricing view model (marketing-brief §2.3). Amounts, limits and the GST flag
 * come only from the API; the per-plan rows only from the registry ∩ the
 * claims allowlist. Pure functions, shared by the static pages and the
 * browser revalidation (src/scripts/pricing-live.ts).
 */

export { assistantCell, fromCustom, fromLabel, fromYearly, limitCell, limitLabel, planDevices, priceLabel, priceView } from './price-format';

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

/**
 * The table's groups, in order. A row's group is its registry `sidebarGroup`
 * unless ROW_GROUP moves it: the guest page and the integrations read better
 * as their own groups on a pricing table than they do in the app's sidebar.
 */
const GROUP_TITLES: Readonly<Record<string, string>> = {
  operations: 'Running service',
  guests: 'Your guest page',
  management: 'Running the business',
  support: 'Integrations and support',
};
const GROUP_ORDER = Object.keys(GROUP_TITLES);

const ROW_GROUP: Readonly<Record<string, string>> = {
  'online-ordering': 'guests',
  'online-bookings': 'guests',
  reviews: 'guests',
  'guest-page-themes': 'guests',
  'white-label': 'guests',
  'ai-assistant': 'management',
  'accounting-integrations': 'support',
  api: 'support',
  'priority-support': 'support',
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
  'online-ordering': 'Online ordering on your page, no commission',
  'online-bookings': 'Online table bookings',
  reviews: 'Guest reviews and dish ratings',
  'guest-page-themes': 'Page themes, banner and featured dishes',
  'white-label': `Remove “Powered by ${BRAND.name}”`,
  kds: 'Kitchen display',
  inventory: 'Inventory and recipes',
  delivery: 'Your own delivery',
  customers: 'Customers',
  loyalty: 'Loyalty points',
  coupons: 'Coupons',
  campaigns: 'Email campaigns',
  team: 'Team and roles',
  scheduling: 'Staff rota and leave',
  attendance: 'Attendance',
  expenses: 'Expenses, with the GST return',
  analytics: 'Home dashboard',
  'full-analytics': 'Full analytics, reports and exports',
  'daily-summary-email': 'Daily summary by email',
  'daily-summary': 'Daily summary on WhatsApp',
  'ai-assistant': 'The assistant',
  'accounting-integrations': 'Tally, Zoho Books, QuickBooks and Xero files',
  api: 'API keys',
  'priority-support': 'Priority support',
};

/** Registry ∩ allowlist, grouped (ROW_GROUP, else `sidebarGroup`), in registry order. */
export function featureGroups(): FeatureGroup[] {
  const groups = new Map<string, FeatureRow[]>();
  for (const f of FEATURE_REGISTRY) {
    if (!CLAIMED_SLUGS.has(f.slug)) continue;
    const id = ROW_GROUP[f.slug] ?? f.sidebarGroup;
    const rows = groups.get(id) ?? [];
    rows.push({ slug: f.slug, label: ROW_LABELS[f.slug] ?? f.labels.default, minimumTier: f.minimumTier, freePick: !!f.freePick });
    groups.set(id, rows);
  }
  const rank = (id: string) => (GROUP_ORDER.includes(id) ? GROUP_ORDER.indexOf(id) : GROUP_ORDER.length);
  return [...groups]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([id, rows]) => ({ id, title: GROUP_TITLES[id] ?? id, rows }));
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

/** Short names for the plan cards' "plus" lists. */
const SHORT: Readonly<Record<string, string>> = {
  reservations: 'Reservations and waitlist',
  'qr-ordering': 'QR ordering at the table',
  'online-ordering': 'Online ordering, no commission',
  'online-bookings': 'Online table bookings',
  reviews: 'Guest reviews',
  'guest-page-themes': 'Page themes and banner',
  expenses: 'Expenses',
  coupons: 'Coupons',
  scheduling: 'Staff rota and leave',
  'daily-summary': 'Daily summary on WhatsApp',
  kds: 'Kitchen display',
  inventory: 'Inventory with recipes',
  delivery: 'Your own delivery',
  loyalty: 'Loyalty points',
  'full-analytics': 'Full reports and exports',
  attendance: 'Attendance',
  'ai-assistant': 'The assistant',
  campaigns: 'Email campaigns',
  'white-label': `No “Powered by ${BRAND.name}”`,
  'accounting-integrations': 'Tally, Zoho Books, QuickBooks, Xero',
  'priority-support': 'Priority support',
  api: 'API keys',
};

/**
 * The line under a plan's name: what the tier is for (pricing v3's one theme
 * per tier). It names no feature a tier doesn't grant; the list under it
 * ({@link planAdds}) is generated from the registry. The API's `description`
 * is admin-edited free text and isn't rendered (PRD 19 edge case 9).
 */
const THEMES: Readonly<Record<FeatureTier, string>> = {
  FREE: 'For one counter: billing, KOT, tables and a menu page guests can read.',
  STARTER: 'Take orders from every table and online.',
  GROWTH: 'Run the kitchen, the stock and the regulars.',
  PRO: 'Your brand only, with priority support.',
  ENTERPRISE: 'For groups and chains with many outlets.',
};

export function planSummary(planSlug: string, contactSales = false): string {
  return THEMES[contactSales ? 'ENTERPRISE' : planSlugToTier(planSlug)];
}

/** What a plan card lists: "Everything in Starter, plus" and the rows its tier adds. */
export interface PlanAdds {
  /** The tier below, by name; null on Free. */
  readonly below: string | null;
  readonly items: readonly string[];
}

/**
 * The registry features a paid tier introduces, ∩ the claims allowlist, in
 * registry order, the Free picks last. Free lists nothing here: its theme
 * line says what it runs on.
 */
export function planAdds(planSlug: string): PlanAdds {
  const tier = planSlugToTier(planSlug);
  if (tier === 'FREE') return { below: null, items: [] };
  const own = FEATURE_REGISTRY.filter((f) => f.minimumTier === tier && CLAIMED_SLUGS.has(f.slug));
  const ordered = [...own.filter((f) => !f.freePick), ...own.filter((f) => f.freePick)];
  return {
    below: TIER_LABELS[FEATURE_TIERS[FEATURE_TIERS.indexOf(tier) - 1] ?? 'FREE'],
    items: ordered.map((f) => SHORT[f.slug] ?? ROW_LABELS[f.slug] ?? f.labels.default),
  };
}

/** One plan's limits as the FAQ quotes them, from the plans snapshot. */
export interface PlanFact {
  readonly name: string;
  readonly tier: FeatureTier;
  readonly orders: PlanLimit;
  readonly team: PlanLimit;
  /** Absent when the API didn't send `maxDevices` (before pricing v3). */
  readonly devices: PlanLimit | undefined;
  readonly assistant: PlanLimit;
  readonly assistantTrial: PlanLimit;
}

/** The snapshot's plans as facts, in sortOrder; null when the build had no prices. */
export function planFacts(snap: PlansSnapshot): PlanFact[] | null {
  if (snap.status !== 'ok') return null;
  return snap.catalog.plans.map((p) => ({
    name: p.name,
    tier: p.tier,
    orders: p.limits.maxOrdersPerMonth,
    team: p.limits.maxTeamMembers,
    devices: snap.devices[p.slug],
    assistant: p.assistantMessages,
    assistantTrial: p.aiTrialMessages,
  }));
}

/** "a, b and c". */
export const listJoin = (items: readonly string[]): string =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? '');

const count = (l: PlanLimit): string => (l.kind === 'limited' ? formatCount(l.max) : l.kind === 'unlimited' ? 'unlimited' : 'none');

/**
 * "Free includes 1 paired device, Starter 3, and Growth and above have no
 * limit." A run of unlimited plans at the top of the ladder collapses into
 * "X and above". Null when any plan's device limit is unknown.
 */
export function devicesSentence(facts: readonly PlanFact[] | null): string | null {
  if (!facts?.length || facts.some((f) => !f.devices)) return null;
  let top = facts.length;
  while (top > 0 && facts[top - 1]!.devices!.kind === 'unlimited') top--;
  if (top === 0) return 'Every plan has no limit on paired devices.';
  const noun = (l: PlanLimit) => (l.kind === 'limited' && l.max === 1 ? 'paired device' : 'paired devices');
  const limited = facts.slice(0, top).map((f, i) => (i === 0 ? `${f.name} includes ${count(f.devices!)} ${noun(f.devices!)}` : `${f.name} ${count(f.devices!)}`));
  if (top === facts.length) return `${listJoin(limited)}.`;
  const tail = top === facts.length - 1 ? `${facts[top]!.name} has no limit` : `${facts[top]!.name} and above have no limit`;
  return `${limited.join(', ')}, and ${tail}.`;
}

/**
 * "Growth includes 50 assistant messages a month, Pro 1,000 and Enterprise
 * 5,000. Free and Starter don't include it." plus the trial allowance.
 */
export function assistantSentences(facts: readonly PlanFact[] | null, trialPlanName: string | null): string[] | null {
  if (!facts?.length) return null;
  const withIt = facts.filter((f) => f.assistant.kind !== 'not-included');
  const without = facts.filter((f) => f.assistant.kind === 'not-included');
  if (withIt.length === 0) return null;
  const amount = (l: PlanLimit) => (l.kind === 'unlimited' ? 'unlimited' : count(l));
  const head = withIt.map((f, i) => (i === 0 ? `${f.name} includes ${amount(f.assistant)} assistant messages a month` : `${f.name} ${amount(f.assistant)}`));
  const out = [`${listJoin(head)}.${without.length ? ` ${listJoin(without.map((f) => f.name))} ${without.length > 1 ? 'don’t' : 'doesn’t'} include it.` : ''}`];
  const trialFact = trialPlanName ? facts.find((f) => f.name === trialPlanName) : undefined;
  if (trialFact && trialFact.assistantTrial.kind === 'limited') out.push(`The ${trialFact.name} trial includes ${count(trialFact.assistantTrial)}.`);
  return out;
}

/** "on Pro and above" / "on every plan" / "on Enterprise", from the registry. */
export function tierPhrase(slug: string): string {
  const f = FEATURE_REGISTRY.find((x) => x.slug === slug);
  if (!f) throw new Error(`tierPhrase: ${slug} is not in the feature registry`);
  if (f.minimumTier === 'FREE') return 'on every plan';
  if (f.minimumTier === 'ENTERPRISE') return 'on Enterprise';
  return `on ${TIER_LABELS[f.minimumTier]} and above`;
}

/** "Online ordering, online table bookings and guest reviews are on Starter and above", from the registry. */
export function tierSentence(slugs: readonly string[], names: Readonly<Record<string, string>>): string {
  const byTier = new Map<FeatureTier, string[]>();
  for (const slug of slugs) {
    const f = FEATURE_REGISTRY.find((x) => x.slug === slug);
    if (!f) throw new Error(`tierSentence: ${slug} is not in the feature registry`);
    byTier.set(f.minimumTier, [...(byTier.get(f.minimumTier) ?? []), names[slug] ?? f.labels.default]);
  }
  return [...byTier]
    .map(([tier, list]) => {
      const where = tier === 'FREE' ? 'on every plan' : tier === 'ENTERPRISE' ? 'on Enterprise' : `on ${TIER_LABELS[tier]} and above`;
      const s = `${listJoin(list)} ${list.length > 1 ? 'are' : 'is'} ${where}`;
      return s.charAt(0).toUpperCase() + s.slice(1);
    })
    .join('; ')
    .concat('.');
}

import {
  FEATURE_REGISTRY,
  FEATURE_TIERS,
  FREE_PICK_LIMIT,
  FREE_PICK_SLUGS,
  LAUNCH_CONFIG,
  TIER_ORDER,
  getFeatureTypeConfig,
  minimumTierFor,
  verticalOf,
  type FeatureTier,
} from '@ocopus/domain/browser';
import { m } from '@ocopus/i18n/messages';
import { featureLabel as getFeatureLabel, tierLabel } from '$lib/settings/feature-labels';

/**
 * What each plan tier adds, in words, generated from the domain feature
 * registry (`minimumTier`) so the cards can't drift from what the API grants
 * (pricing v3: franchise comes from the registry too). Launch-deferred and
 * unbuilt (`backed: false`, e.g. custom domain) features are never listed; a
 * feature the business type doesn't offer is left out, except plan-level ones
 * (full analytics, branding removal, API access) that every type gets with
 * the tier.
 */

/** Never on a card: deferred at launch. Delivery is listed again (D5 is over). */
const HIDDEN = new Set<string>(LAUNCH_CONFIG.deferredFeatures);

/** The Free picks in the order owners read them. */
const PICK_ORDER = ['coupons', 'reservations', 'expenses'];
export const PICK_SLUGS: readonly string[] = [
  ...PICK_ORDER.filter((s) => FREE_PICK_SLUGS.includes(s)),
  ...FREE_PICK_SLUGS.filter((s) => !PICK_ORDER.includes(s)),
];

/** A plan card line for a registry feature: plain words, sentence case. */
export function featureLine(slug: string, type: string): string {
  const label = getFeatureLabel(slug, type);
  switch (slug) {
    case 'qr-ordering':
      return m.billing_feature_qr();
    case 'online-ordering':
      return m.billing_feature_online_ordering();
    case 'online-bookings':
      return m.billing_feature_online_bookings();
    case 'reviews':
      return m.billing_feature_reviews();
    case 'guest-page-themes':
      return m.billing_feature_guest_themes();
    case 'delivery':
      return m.billing_feature_delivery();
    case 'attendance':
      return m.billing_feature_attendance();
    case 'lan-hub':
      return m.billing_feature_lan_hub();
    case 'accounting-integrations':
      return m.billing_feature_accounting();
    case 'inventory-automation':
      return m.billing_feature_inventory_automation();
    case 'priority-support':
      return m.billing_feature_priority_support();
    case 'franchise':
      return m.billing_feature_franchise();
    case 'reservations':
      return m.billing_feature_reservations({ label });
    case 'expenses':
      return m.billing_feature_expenses();
    case 'scheduling':
      return m.billing_feature_scheduling();
    case 'kds':
      return m.billing_feature_kds();
    case 'full-analytics':
      return m.billing_feature_analytics();
    case 'campaigns':
      return m.billing_feature_campaigns();
    case 'ai-assistant':
      return m.billing_feature_assistant();
    case 'api':
      return m.billing_feature_api();
    case 'white-label':
      return m.billing_feature_white_label();
    default:
      return label;
  }
}

/** Lower-case labels of the picks: "coupons, reservations, expenses". */
export function pickList(type: string): string {
  return PICK_SLUGS.map((s) => getFeatureLabel(s, type).toLowerCase()).join(', ');
}

/** The registry features a tier itself introduces, for this business type. */
export function tierOwnFeatures(tier: FeatureTier, type: string): string[] {
  const cfg = getFeatureTypeConfig(type);
  const offered = new Set([...cfg.coreFeatures, ...cfg.availableFeatures]);
  return FEATURE_REGISTRY.filter(
    (f) =>
      // Pricing v4: the type's own tier (simple stock is Free for retail).
      minimumTierFor(f, type) === tier &&
      !HIDDEN.has(f.slug) &&
      f.backed !== false &&
      (offered.has(f.slug) || f.planOnly || TIER_ORDER[f.minimumTier] >= TIER_ORDER.ENTERPRISE),
  ).map((f) => f.slug);
}

/**
 * The plan's one-line theme. The seeded descriptions are written for food
 * businesses ("billing, KOT, tables"), so other verticals don't get them
 * (UI-4f: a clothing chain read about KOT and tables); their cards lead with
 * the feature list instead.
 */
export function planBlurb(
  plan: { readonly description?: string | null },
  type: string,
): string | null {
  return plan.description && verticalOf(type) === 'restaurant' ? plan.description : null;
}

export interface TierFeatures {
  /** "Everything in Growth, plus"; null on Free. */
  readonly lead: string | null;
  readonly lines: readonly string[];
}

/**
 * The card's feature list for a tier. Free names what it runs on (POS, GST
 * bills, kitchen tickets and tables where the business type has them, the
 * menu or catalog, two picks); every paid tier says what it adds over the
 * tier below.
 */
export function tierFeatures(tier: FeatureTier, type: string): TierFeatures {
  if (tier === 'FREE') {
    const cfg = getFeatureTypeConfig(type);
    const offered = new Set([...cfg.coreFeatures, ...cfg.availableFeatures]);
    return {
      lead: null,
      lines: [
        m.billing_feature_pos(),
        ...(offered.has('kds') ? [m.billing_feature_kot()] : []),
        offered.has('tables')
          ? m.billing_feature_tables_menu({
              tables: getFeatureLabel('tables', type),
              menu: getFeatureLabel('menu', type).toLowerCase(),
            })
          : getFeatureLabel('menu', type),
        m.billing_feature_email_receipts(),
        m.billing_feature_picks({ count: FREE_PICK_LIMIT, picks: pickList(type) }),
      ],
    };
  }
  const below = FEATURE_TIERS[FEATURE_TIERS.indexOf(tier) - 1] ?? 'FREE';
  const own = tierOwnFeatures(tier, type);
  const picks = own.filter((s) => FREE_PICK_SLUGS.includes(s));
  const rest = own.filter((s) => !FREE_PICK_SLUGS.includes(s));
  const lines = rest.map((s) => featureLine(s, type));
  if (picks.length) {
    // Starter: the three Free picks, all at once.
    const names = PICK_SLUGS.filter((s) => picks.includes(s)).map((s) => featureLine(s, type));
    lines.splice(1, 0, ...names);
  }
  return { lead: m.billing_feature_lead({ tier: tierLabel(below) }), lines };
}

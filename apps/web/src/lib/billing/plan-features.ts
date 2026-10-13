import {
  FEATURE_REGISTRY,
  FEATURE_TIERS,
  FREE_PICK_LIMIT,
  FREE_PICK_SLUGS,
  LAUNCH_CONFIG,
  TIER_LABELS,
  TIER_ORDER,
  getFeatureLabel,
  getFeatureTypeConfig,
  type FeatureTier,
} from '@ocopus/domain/browser';

/**
 * What each plan tier adds, in words, generated from the domain feature
 * registry (`minimumTier`) so the cards can't drift from what the API grants.
 * Launch-deferred features and delivery (D5) are never listed; a feature the
 * business type doesn't offer is left out, except plan-level ones (full
 * analytics, API access, white label) that every type gets with the tier.
 */

/** Never on a card: deferred at launch, and delivery (D5). */
const HIDDEN = new Set<string>([...LAUNCH_CONFIG.deferredFeatures, 'delivery']);

/** The Free picks in the order owners read them. */
const PICK_ORDER = ['coupons', 'reservations', 'expenses'];
export const PICK_SLUGS: readonly string[] = [
  ...PICK_ORDER.filter((s) => FREE_PICK_SLUGS.includes(s)),
  ...FREE_PICK_SLUGS.filter((s) => !PICK_ORDER.includes(s)),
];

/** A plan card line for a registry feature: plain words, sentence case. */
function featureLine(slug: string, type: string): string {
  const label = getFeatureLabel(slug, type);
  switch (slug) {
    case 'qr-ordering':
      return 'QR ordering at the table';
    case 'reservations':
      return `${label} and waitlist`;
    case 'expenses':
      return 'Expenses, with the GST return';
    case 'scheduling':
      return 'Staff scheduling';
    case 'kds':
      return 'Kitchen display';
    case 'full-analytics':
      return 'Full analytics, reports and exports';
    case 'campaigns':
      return 'Email campaigns';
    case 'ai-assistant':
      return 'The assistant';
    case 'api':
      return 'API keys and MCP';
    case 'white-label':
      return 'White label';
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
      f.minimumTier === tier &&
      !HIDDEN.has(f.slug) &&
      (offered.has(f.slug) || f.planOnly || TIER_ORDER[f.minimumTier] >= TIER_ORDER.ENTERPRISE),
  ).map((f) => f.slug);
}

export interface TierFeatures {
  /** "Everything in Growth, plus"; null on Free. */
  readonly lead: string | null;
  readonly lines: readonly string[];
}

/**
 * The card's feature list for a tier. Free names what it runs on (POS, GST
 * bills, KOT, tables and menu, two picks); every paid tier says what it adds
 * over the tier below.
 */
export function tierFeatures(tier: FeatureTier, type: string): TierFeatures {
  if (tier === 'FREE') {
    return {
      lead: null,
      lines: [
        'POS with GST bills',
        'Kitchen tickets (KOT)',
        `${getFeatureLabel('tables', type)} and ${getFeatureLabel('menu', type).toLowerCase()}`,
        'Email receipts',
        `${FREE_PICK_LIMIT} of ${pickList(type)}`,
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
    const names = PICK_SLUGS.filter((s) => picks.includes(s)).map((s) =>
      featureLine(s, type),
    );
    lines.splice(1, 0, ...names);
  }
  if (tier === 'ENTERPRISE') lines.push('Franchise and multi-outlet tools');
  return { lead: `Everything in ${TIER_LABELS[below]}, plus`, lines };
}

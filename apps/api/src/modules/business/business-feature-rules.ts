import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  getAvailableFeatures,
  getCoreFeatures,
  getDependencies,
  getDependents,
  getFeatureBySlug,
  getFeatureTypeConfig,
  isValidFeature,
  minimumTierFor,
  tierAtLeast,
  tierRank,
  FREE_PICK_SLUGS,
} from './config/feature-registry';

/**
 * CH-3: the feature toggle rules `BusinessService` applies (PRD 16 §5.13,
 * BE-SET-07, plans v2 picks, pricing v3 grants). Pure functions over the
 * business's feature state; every refusal is a coded exception. The service
 * owns the transaction, the row lock and the writes.
 */

/** The feature state a rule reads off the locked business row. */
export interface FeatureState {
  enabledFeatures: string[];
  type: string;
  businessKind?: string;
}

/** The business's plan as the feature rules see it. */
export interface FeaturePlan {
  tier: string;
  grants: readonly string[];
}

type TypeConfig = ReturnType<typeof getFeatureTypeConfig>;

/** FREE is the only tier with module picks. */
export function isFreePlan(plan: Pick<FeaturePlan, 'tier'>): boolean {
  return tierRank(plan.tier) === 0;
}

const PICKS: ReadonlySet<string> = new Set(FREE_PICK_SLUGS);

/** Every slug the type offers, core first. */
function typeSlugs(config: TypeConfig): string[] {
  return [...config.coreFeatures, ...config.availableFeatures];
}

export function featureLabel(slug: string, business: { type: string }): string {
  const feature = getFeatureBySlug(slug);
  return feature?.labels[business.type] || feature?.labels.default || slug;
}

/** One feature asked for on one business. */
interface FeatureRequest {
  business: FeatureState;
  config: TypeConfig;
  slug: string;
}

function featureRequest(business: FeatureState, slug: string): FeatureRequest {
  return {
    business,
    config: getFeatureTypeConfig(business.type, business.businessKind),
    slug,
  };
}

function assertKnownFeature(req: FeatureRequest): void {
  if (!isValidFeature(req.slug)) {
    throw new BadRequestException({
      code: 'FEATURE_UNKNOWN',
      message: `Unknown feature: ${req.slug}`,
    });
  }
}

/** Offered to the type and built (`backed: false` slugs answer nothing yet). */
function isOfferedAndBuilt(req: FeatureRequest): boolean {
  return (
    typeSlugs(req.config).includes(req.slug) &&
    getFeatureBySlug(req.slug)?.backed !== false
  );
}

function assertOfferedToType(req: FeatureRequest): void {
  // An unbuilt feature (`backed: false`, e.g. the RX-01 retail-ERP slugs
  // before their lane ships) can't be switched on: nothing answers it yet.
  if (!isOfferedAndBuilt(req)) {
    const { slug, business } = req;
    throw new BadRequestException({
      code: 'FEATURE_UNAVAILABLE_FOR_TYPE',
      message: `Feature "${slug}" is not available for ${business.type} businesses`,
      details: { feature: slug, businessType: business.type },
    });
  }
}

function assertNotEnabled(req: FeatureRequest): void {
  if (req.business.enabledFeatures.includes(req.slug)) {
    throw new BadRequestException({
      code: 'FEATURE_ALREADY_ENABLED',
      message: `Feature "${req.slug}" is already enabled`,
    });
  }
}

/** The feature and its dependencies that are still off, in that order. */
function withMissingDependencies(req: FeatureRequest): string[] {
  const missing = getDependencies(req.slug).filter(
    (dep) => !req.business.enabledFeatures.includes(dep),
  );
  return [req.slug, ...missing];
}

/** The plan reaches the feature's tier, it's a FREE pick, or it's granted. */
function planAllows(
  plan: FeaturePlan,
  feature: ReturnType<typeof getFeatureBySlug>,
  businessType: string,
): boolean {
  // Pricing v4: the per-type tier (`simple-stock` is FREE for retail).
  if (tierAtLeast(plan.tier, minimumTierFor(feature, businessType))) {
    return true;
  }
  if (isFreePlan(plan) && feature.freePick) return true;
  // A grant of the full feature grants the half it covers (pricing v4).
  return [feature.slug, ...(feature.coveredBy ?? [])].some((slug) =>
    plan.grants.includes(slug),
  );
}

/**
 * A dependency can need a higher plan than the feature itself. On FREE a
 * pick is allowed by tier; the pick count is checked separately.
 */
function assertPlanAllows(
  plan: FeaturePlan,
  toEnable: string[],
  businessType: string,
): void {
  const refused = toEnable
    .map((slug) => getFeatureBySlug(slug))
    .find((f) => !planAllows(plan, f, businessType));
  if (refused === undefined) return;
  const minimumTier = minimumTierFor(refused, businessType);
  throw new ForbiddenException({
    code: 'PLAN_FEATURE_REQUIRED',
    message: `Feature "${refused.labels.default}" requires ${minimumTier} plan`,
    details: { feature: refused.slug, minimumTier },
  });
}

/**
 * Free picks (plans v2): on FREE at most `freeExtraSlots` (2) of the
 * `freePick` modules. Free-tier extras (tables, menu, team) and every paid
 * plan are unlimited.
 */
function assertFreePickSlots(req: FeatureRequest, toEnable: string[]): void {
  const enabledExtras = req.business.enabledFeatures.filter((f) =>
    PICKS.has(f),
  );
  const newExtras = toEnable.filter((f) => PICKS.has(f));
  const extraSlots = req.config.freeExtraSlots;
  const needed = enabledExtras.length + newExtras.length;
  if (needed > extraSlots) {
    throw new ForbiddenException({
      code: 'FEATURE_SLOTS_EXHAUSTED',
      message: `The Free plan includes ${extraSlots} of coupons, reservations and expenses. Switch one off, or upgrade to Starter for all three.`,
      details: { needed, available: extraSlots },
    });
  }
}

/** What enabling `featureSlug` turns on (it and its missing dependencies); throws a coded refusal. */
export function planEnable(
  business: FeatureState,
  featureSlug: string,
  plan: FeaturePlan,
): string[] {
  const req = featureRequest(business, featureSlug);
  assertKnownFeature(req);
  assertOfferedToType(req);
  assertNotEnabled(req);

  const toEnable = withMissingDependencies(req);
  assertPlanAllows(plan, toEnable, business.type);
  if (isFreePlan(plan)) assertFreePickSlots(req, toEnable);
  return toEnable;
}

function assertNotCore(req: FeatureRequest): void {
  const { business, slug } = req;
  if (getCoreFeatures(business.type, business.businessKind).includes(slug)) {
    throw new BadRequestException({
      code: 'FEATURE_CORE',
      message: `Cannot disable core feature "${slug}" for this business type`,
    });
  }
}

function assertEnabled(req: FeatureRequest): void {
  if (!req.business.enabledFeatures.includes(req.slug)) {
    throw new BadRequestException({
      code: 'FEATURE_NOT_ENABLED',
      message: `Feature "${req.slug}" is not enabled`,
    });
  }
}

/** What disabling `featureSlug` turns off (it and its enabled dependents); throws a coded refusal. */
export function planDisable(
  business: FeatureState,
  featureSlug: string,
): string[] {
  const req = featureRequest(business, featureSlug);
  assertKnownFeature(req);
  assertNotCore(req);
  assertEnabled(req);
  const onDependents = getDependents(featureSlug).filter((dep) =>
    business.enabledFeatures.includes(dep),
  );
  return [featureSlug, ...onDependents];
}

/** The two halves of a swap (BE-25). */
export interface FeatureSwap {
  disableSlug: string;
  enableSlug: string;
}

function swapInvalid(refusal: {
  message: string;
  reason: string;
}): BadRequestException {
  return new BadRequestException({
    code: 'FEATURE_SWAP_INVALID',
    message: refusal.message,
    details: { reason: refusal.reason },
  });
}

/** BE-25: a swap names two different features. Checked before any read. */
export function assertDistinctSwap(swap: FeatureSwap): void {
  if (swap.disableSlug === swap.enableSlug) {
    throw swapInvalid({
      message: 'Choose two different features to swap.',
      reason: 'same_feature',
    });
  }
}

/**
 * The swap's two halves: turn `disableSlug` off (with its dependents), then
 * `enableSlug` on (with its dependencies) counting the freed slots.
 */
export function planSwap(
  business: FeatureState,
  swap: FeatureSwap,
  plan: FeaturePlan,
): { toDisable: string[]; toEnable: string[]; remaining: string[] } {
  const { disableSlug, enableSlug } = swap;
  const core = getFeatureTypeConfig(
    business.type,
    business.businessKind,
  ).coreFeatures;
  if (core.includes(disableSlug) || core.includes(enableSlug)) {
    throw swapInvalid({
      message: 'Core features are always on; only extras can be swapped.',
      reason: 'core_feature',
    });
  }
  const toDisable = planDisable(business, disableSlug);
  if (getDependencies(enableSlug).some((d) => toDisable.includes(d))) {
    throw swapInvalid({
      message: `"${featureLabel(enableSlug, business)}" needs a feature this swap turns off.`,
      reason: 'dependency_removed',
    });
  }
  const remaining = business.enabledFeatures.filter(
    (f) => !toDisable.includes(f),
  );
  const toEnable = planEnable(
    { ...business, enabledFeatures: remaining },
    enableSlug,
    plan,
  );
  return { toDisable, toEnable, remaining };
}

/**
 * The enabled set after a type change:
 * - force-enable the new type's core features
 * - remove features not in the new type's available set
 * - keep extras within the new slot limit (oldest-enabled first)
 */
export function revalidatedFeatures(change: {
  enabledFeatures: string[];
  newConfig: TypeConfig;
  free: boolean;
}): string[] {
  const { enabledFeatures, newConfig, free } = change;
  const allValidSlugs = new Set(typeSlugs(newConfig));
  // Start with core features for the new type
  const newEnabled = new Set(newConfig.coreFeatures);
  // Keep currently enabled features that are still valid for the new type
  const keptExtras = enabledFeatures.filter(
    (slug) => !newConfig.coreFeatures.includes(slug) && allValidSlugs.has(slug),
  );
  // Respect the Free picks: on FREE keep the first `freeExtraSlots` picks
  // (oldest first); other extras the type offers stay.
  let picks = 0;
  for (const slug of keptExtras) {
    const countsAsPick = free && PICKS.has(slug);
    if (countsAsPick && picks >= newConfig.freeExtraSlots) continue;
    if (countsAsPick) picks++;
    newEnabled.add(slug);
  }
  return Array.from(newEnabled);
}

/** What a switch to `newType` would turn off and force on. */
export function typeChangePreview(
  business: { enabledFeatures: string[]; type: string; businessKind: string },
  newType: string,
) {
  const newConfig = getFeatureTypeConfig(newType, business.businessKind);
  const allValidSlugs = new Set(typeSlugs(newConfig));
  const labelled = (slug: string) => ({
    slug,
    label: getFeatureBySlug(slug)?.labels.default || slug,
  });
  return {
    currentType: business.type,
    newType,
    willBeDisabled: business.enabledFeatures
      .filter((slug) => !allValidSlugs.has(slug))
      .map(labelled),
    willBeAdded: newConfig.coreFeatures
      .filter((slug) => !business.enabledFeatures.includes(slug))
      .map(labelled),
    newSlotLimit: newConfig.freeExtraSlots,
  };
}

type RegistryFeature = ReturnType<typeof getAvailableFeatures>[number];

/** One row of the features screen. */
function featureOption(
  f: RegistryFeature,
  ctx: {
    business: { enabledFeatures: string[]; type: string };
    coreFeatures: string[];
    free: boolean;
  },
) {
  return {
    slug: f.slug,
    label: f.labels[ctx.business.type] || f.labels.default,
    description: f.description,
    icon: f.icon,
    minimumTier: minimumTierFor(f, ctx.business.type),
    freePick: !!f.freePick && ctx.free,
    dependsOn: f.dependsOn || [],
    isCore: ctx.coreFeatures.includes(f.slug),
    isEnabled: ctx.business.enabledFeatures.includes(f.slug),
  };
}

/** The settings › features screen for one business on its plan. */
export function featuresView(
  business: {
    enabledFeatures: string[];
    type: string;
    businessKind: string;
    featureGraceExpiresAt: Date | null;
  },
  plan: FeaturePlan & { tier: string },
) {
  const { tier, grants } = plan;
  const typeConfig = getFeatureTypeConfig(business.type, business.businessKind);
  const coreFeatures = typeConfig.coreFeatures;
  const availableFeatures = getAvailableFeatures(
    tier,
    business.type,
    grants,
    business.businessKind,
  );
  // Slots are the Free plan's module picks (plans v2): only `freePick`
  // features count, and only on FREE. Paid plans have no slot limit.
  const free = isFreePlan(plan);
  const extraSlots = free ? typeConfig.freeExtraSlots : 999;
  const enabledExtras = business.enabledFeatures.filter((f) =>
    free ? PICKS.has(f) : !coreFeatures.includes(f),
  );
  const grace = business.featureGraceExpiresAt;

  return {
    enabledFeatures: business.enabledFeatures,
    coreFeatures,
    graceExpiresAt: grace?.toISOString() || null,
    graceActive: grace ? grace > new Date() : false,
    availableFeatures: availableFeatures.map((f) =>
      featureOption(f, { business, coreFeatures, free }),
    ),
    extraSlots,
    extraSlotsUsed: enabledExtras.length,
    extraSlotsRemaining: Math.max(0, extraSlots - enabledExtras.length),
    tier,
    // Pricing v3 §2.2: feature grants (a tier grant is already in `tier`).
    grants,
    businessType: business.type,
  };
}

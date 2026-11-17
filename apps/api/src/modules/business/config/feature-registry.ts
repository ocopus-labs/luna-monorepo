/**
 * The feature registry, per-type feature configs, tiers and their helpers now
 * live in `@ocopus/domain` (`packages/domain/src/feature-registry.ts`), the
 * single source the web app's capability map also reads. Re-exported here so
 * `@RequireBusinessFeature` slugs, `BusinessService` and existing imports keep
 * working; add or change features in the package.
 */
export {
  FEATURE_REGISTRY,
  BUSINESS_TYPE_CONFIGS,
  FEATURE_TIERS,
  TIER_ORDER,
  TIER_LABELS,
  PLAN_SLUG_TIERS,
  FREE_PICK_LIMIT,
  FREE_PICK_SLUGS,
  planSlugToTier,
  planSlugFamily,
  tierRank,
  tierAtLeast,
  grantedFreePicks,
  featureGranted,
  getFeatureTypeConfig,
  getCoreFeatures,
  getDefaultFeatures,
  getAvailableFeatures,
  isValidFeature,
  getFeatureBySlug,
  getFeatureLabel,
  getDependents,
  getDependencies,
  getFeatureByKey,
  minimumTierFor,
  KDS_SCREEN_LIMITS,
  kdsScreenLimit,
  type FeatureTier,
  type FeatureDefinition,
  type BusinessTypeConfig,
} from '@ocopus/domain';

import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  featureGrantedFor,
  featureSwitchedOn,
  getFeatureBySlug,
  isWarehouse,
  type FeatureTier,
  type ImportEntity,
} from '@ocopus/domain';

/**
 * RX-16: one route serves every kind of import, so the feature a kind
 * needs is checked here rather than with `@RequireBusinessFeature`, with
 * the same rule `FeatureAccessGuard` applies (switched on and granted by
 * the plan; any of the slugs). Items need the catalog (`menu` or
 * `services`), opening stock and suppliers the `inventory` feature their
 * own pages are gated by; customers are ungated like Customers.
 */
export const IMPORT_FEATURES: Record<ImportEntity, readonly string[]> = {
  items: ['menu', 'services'],
  // Pricing v4: opening stock follows the stock screens (`simple-stock`,
  // which `inventory` covers).
  stock: ['simple-stock'],
  suppliers: ['inventory'],
  customers: [],
};

export interface BusinessFeatureState {
  enabledFeatures?: string[];
  businessKind?: string;
  featureGraceExpiresAt?: Date | string | null;
  tier?: FeatureTier;
  grants?: string[];
  /** Business type, for the per-type tiers (pricing v4). */
  type?: string;
}

/** Whether `slug` is switched on and in the plan for this business. */
export function featureOnFor(state: BusinessFeatureState | undefined) {
  const enabled = state?.enabledFeatures ?? [];
  return (slug: string): boolean =>
    (!!getFeatureBySlug(slug)?.planOnly || featureSwitchedOn(slug, enabled)) &&
    featureGrantedFor(state?.tier ?? 'FREE', slug, {
      enabledFeatures: enabled,
      grants: state?.grants ?? [],
      businessType: state?.type,
    });
}

/**
 * A business in a feature grace window (a downgrade, a trial ending) has
 * its extras read-only (`FeatureAccessGuard`): an import that writes is
 * refused the same way; inspect and dry run still answer.
 */
export function assertImportWritable(state?: BusinessFeatureState): void {
  const until = state?.featureGraceExpiresAt;
  if (!until || new Date(until).getTime() <= Date.now()) return;
  throw new ForbiddenException({
    code: 'FEATURE_GRACE_READONLY',
    message:
      'Imports are read-only until the grace period ends. Choose a plan to import again.',
    details: { feature: 'imports' },
  });
}

const FEATURE_OFF_MESSAGE: Record<ImportEntity, string> = {
  items: 'Turn on the catalog in Settings › Features to import products.',
  stock:
    'Turn on Inventory in Settings › Features to import stock or suppliers.',
  suppliers:
    'Turn on Inventory in Settings › Features to import stock or suppliers.',
  customers: '',
};

/** RX-08: a warehouse sells nothing, so it has no customers to import. */
function assertSells(entity: ImportEntity, state?: BusinessFeatureState): void {
  if (entity !== 'customers' || !isWarehouse(state?.businessKind)) return;
  throw new ConflictException({
    code: 'WAREHOUSE_NO_SALES',
    message:
      "This business is a warehouse, so it doesn't sell. Import customers at a store.",
  });
}

export function assertImportFeature(
  entity: ImportEntity,
  featureOn: (slug: string) => boolean,
  state?: BusinessFeatureState,
): void {
  assertSells(entity, state);
  const needed = IMPORT_FEATURES[entity];
  if (!needed.length || needed.some(featureOn)) return;
  throw new ForbiddenException({
    code: 'IMPORT_FEATURE_OFF',
    message: FEATURE_OFF_MESSAGE[entity],
    details: { feature: needed[0] },
  });
}

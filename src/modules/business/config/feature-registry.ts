export type FeatureTier = 'FREE' | 'PRO' | 'ENTERPRISE';

export interface FeatureDefinition {
  key: string;
  label: string;
  description: string;
  minimumTier: FeatureTier;
  icon?: string;
  coreFor: string[]; // business types where this is a core feature ('all' = every type)
}

export const FEATURE_REGISTRY: FeatureDefinition[] = [
  // FREE tier — core for most types
  { key: 'pos', label: 'POS', description: 'Point of sale terminal', minimumTier: 'FREE', coreFor: ['all'] },
  { key: 'orders', label: 'Orders', description: 'Order management', minimumTier: 'FREE', coreFor: ['all'] },
  { key: 'customers', label: 'Customers', description: 'Customer database', minimumTier: 'FREE', coreFor: ['all'] },
  { key: 'tables', label: 'Tables', description: 'Table and floor plan management', minimumTier: 'FREE', coreFor: ['restaurant', 'cafe', 'bar'] },
  { key: 'menu', label: 'Menu', description: 'Menu and catalog management', minimumTier: 'FREE', coreFor: ['restaurant', 'cafe', 'bar', 'retail'] },

  // PRO tier
  { key: 'kitchenDisplay', label: 'Kitchen Display', description: 'Kitchen display system for order routing', minimumTier: 'PRO', coreFor: ['restaurant', 'cafe'] },
  { key: 'inventory', label: 'Inventory', description: 'Stock tracking and management', minimumTier: 'PRO', coreFor: ['restaurant', 'retail'] },
  { key: 'expenses', label: 'Expenses', description: 'Expense tracking and reports', minimumTier: 'PRO', coreFor: [] },
  { key: 'reservations', label: 'Reservations', description: 'Table reservation system', minimumTier: 'PRO', coreFor: ['restaurant', 'cafe', 'bar'] },
  { key: 'analytics', label: 'Analytics', description: 'Advanced analytics and reports', minimumTier: 'PRO', coreFor: [] },
  { key: 'loyalty', label: 'Loyalty', description: 'Customer loyalty program', minimumTier: 'PRO', coreFor: [] },

  // ENTERPRISE tier
  { key: 'api', label: 'API Access', description: 'External API access and integrations', minimumTier: 'ENTERPRISE', coreFor: [] },
  { key: 'whiteLabel', label: 'White Label', description: 'Custom branding and white-label features', minimumTier: 'ENTERPRISE', coreFor: [] },
];

export const EXTRA_SLOTS_BY_TIER: Record<string, number> = {
  free: 0,
  pro: 3,
  enterprise: 999, // effectively unlimited
};

/**
 * Get core features for a business type
 */
export function getCoreFeatures(businessType: string): string[] {
  return FEATURE_REGISTRY
    .filter((f) => f.coreFor.includes('all') || f.coreFor.includes(businessType))
    .map((f) => f.key);
}

/**
 * Get features available at a given tier (core + extras allowed)
 */
export function getAvailableFeatures(tier: string): FeatureDefinition[] {
  const tierOrder: Record<string, number> = { FREE: 0, PRO: 1, ENTERPRISE: 2 };
  const tierLevel = tierOrder[tier.toUpperCase()] ?? 0;
  return FEATURE_REGISTRY.filter((f) => tierLevel >= (tierOrder[f.minimumTier] ?? 0));
}

/**
 * Check if a feature key is valid
 */
export function isValidFeature(key: string): boolean {
  return FEATURE_REGISTRY.some((f) => f.key === key);
}

/**
 * Get a feature definition by key
 */
export function getFeatureByKey(key: string): FeatureDefinition | undefined {
  return FEATURE_REGISTRY.find((f) => f.key === key);
}

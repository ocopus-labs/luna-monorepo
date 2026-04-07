import { SetMetadata } from '@nestjs/common';

export const BUSINESS_FEATURE_KEY = 'required_business_feature';

/**
 * Requires a feature to be enabled for the business.
 * Uses FeatureAccessGuard (global) — reads enabledFeatures from the business context.
 *
 * @example
 * @Get('layout')
 * @RequireBusinessFeature('tables')
 * async getTableLayout() { ... }
 */
export const RequireBusinessFeature = (feature: string) =>
  SetMetadata(BUSINESS_FEATURE_KEY, feature);

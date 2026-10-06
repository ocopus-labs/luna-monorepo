import { SetMetadata } from '@nestjs/common';

export const BUSINESS_FEATURE_KEY = 'required_business_feature';

/**
 * Requires a feature to be enabled for the business.
 * Uses FeatureAccessGuard (global) — reads enabledFeatures from the business context.
 *
 * Several slugs are an **any-of**: the route opens when at least one of them
 * is enabled (the catalog serves `menu` for food types and `services` for
 * service verticals). The capability manifest records the same list and
 * `can()` in `@ocopus/domain` applies the same rule.
 *
 * @example
 * @Get('layout')
 * @RequireBusinessFeature('tables')
 * async getTableLayout() { ... }
 */
export const RequireBusinessFeature = (...features: string[]) =>
  SetMetadata(BUSINESS_FEATURE_KEY, features);

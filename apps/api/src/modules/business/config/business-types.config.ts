/**
 * The canonical business-type list now lives in `@ocopus/domain`
 * (`packages/domain/src/business-types.ts`), so the API and the web app share
 * one copy. Re-exported here so existing imports keep working; the parity
 * checks against the feature registry and `RESOURCE_LABELS` run in
 * `packages/domain/test/parity.test.ts` (and `business-types.spec.ts` here).
 */
export {
  BUSINESS_TYPES,
  RESTAURANT_SUBTYPES,
  BUSINESS_TYPE_CONFIG,
  isValidBusinessType,
  getBusinessTypeConfig,
  type BusinessType,
  type RestaurantSubtype,
} from '@ocopus/domain';

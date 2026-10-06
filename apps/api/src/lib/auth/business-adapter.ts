/**
 * Business-type display labels for the generic permission resources
 * ("operations" → Orders for a restaurant, Appointments for a salon) now live
 * in `@ocopus/domain` (`packages/domain/src/resource-labels.ts`). Re-exported
 * here so existing imports keep working.
 */
export {
  RESOURCE_LABELS,
  getResourceLabel,
  type GenericResource,
} from '@ocopus/domain';

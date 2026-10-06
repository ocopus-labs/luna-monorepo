/**
 * Business-type display labels for generic permission resources.
 *
 * The actual multi-business generalization lives in `roles.constants.ts`, whose
 * permissions are already vertical-neutral (`operations:*`, `catalog:*`,
 * `scheduling:*`, `staff:*`, `billing:*`). Nothing needs translating at the
 * permission layer — a salon and a restaurant both check `operations:create`.
 *
 * What *does* need translating is what the operator reads. "operations" means
 * Orders to a restaurant and Appointments to a salon, so the team permissions
 * screen renders these labels instead of the raw resource names.
 *
 * This file used to also export `mapBusinessResource`,
 * `canPerformBusinessOperation` and `getBusinessOperations`, which described a
 * resource-translation layer that no caller ever used — the permission names
 * were already generic, so there was nothing for them to do. They are removed;
 * `getResourceLabel` is the whole surface.
 *
 * Keys must cover every type in `BUSINESS_TYPES` (`business-types.config.ts`) —
 * `business-types.spec.ts` asserts it. A missing type is not a crash, it just
 * shows "operations" and "catalog" to that vertical's owner, which is why the
 * gap for `bar` and `retail` went unnoticed.
 */

/** The generic resource names that carry a per-vertical label. */
export type GenericResource =
  | 'operations'
  | 'catalog'
  | 'scheduling'
  | 'inventory'
  | 'billing'
  | 'staff'
  | 'analytics';

type ResourceLabels = Record<GenericResource, string>;

export const RESOURCE_LABELS: Record<string, ResourceLabels> = {
  restaurant: {
    operations: 'Orders',
    catalog: 'Menu',
    scheduling: 'Tables',
    inventory: 'Ingredients',
    billing: 'Payments',
    staff: 'Staff',
    analytics: 'Analytics',
  },
  cafe: {
    operations: 'Orders',
    catalog: 'Menu',
    scheduling: 'Tables',
    inventory: 'Ingredients',
    billing: 'Payments',
    staff: 'Staff',
    analytics: 'Analytics',
  },
  bar: {
    operations: 'Orders',
    catalog: 'Menu',
    scheduling: 'Tables',
    inventory: 'Stock',
    billing: 'Payments',
    staff: 'Staff',
    analytics: 'Analytics',
  },
  food_truck: {
    operations: 'Orders',
    catalog: 'Menu',
    scheduling: 'Service Times',
    inventory: 'Ingredients',
    billing: 'Payments',
    staff: 'Crew',
    analytics: 'Analytics',
  },
  salon: {
    operations: 'Appointments',
    catalog: 'Services',
    scheduling: 'Slots',
    inventory: 'Products',
    billing: 'Payments',
    staff: 'Stylists',
    analytics: 'Analytics',
  },
  spa: {
    operations: 'Appointments',
    catalog: 'Services',
    scheduling: 'Slots',
    inventory: 'Products',
    billing: 'Payments',
    staff: 'Therapists',
    analytics: 'Analytics',
  },
  gym: {
    operations: 'Classes/Attendance',
    catalog: 'Classes',
    scheduling: 'Class Schedule',
    inventory: 'Equipment',
    billing: 'Memberships',
    staff: 'Trainers',
    analytics: 'Analytics',
  },
  retail: {
    operations: 'Sales',
    catalog: 'Products',
    scheduling: 'Shifts',
    inventory: 'Stock',
    billing: 'Payments',
    staff: 'Staff',
    analytics: 'Analytics',
  },
  clinic: {
    operations: 'Appointments',
    catalog: 'Services',
    scheduling: 'Doctor Schedule',
    inventory: 'Supplies',
    billing: 'Patient Billing',
    staff: 'Practitioners',
    analytics: 'Analytics',
  },
  other: {
    operations: 'Operations',
    catalog: 'Catalog',
    scheduling: 'Scheduling',
    inventory: 'Inventory',
    billing: 'Billing',
    staff: 'Staff',
    analytics: 'Analytics',
  },
};

/**
 * Business-specific label for a generic resource. Falls back to the raw
 * resource name for an unrecognised type, which only happens for legacy rows —
 * the create DTO rejects types outside `BUSINESS_TYPES`.
 */
export function getResourceLabel(
  businessType: string,
  genericResource: string,
): string {
  return (
    RESOURCE_LABELS[businessType]?.[genericResource as GenericResource] ||
    genericResource
  );
}

import { CATALOG_API, type BusinessContext } from '@ocopus/client-core';
import { businessRoute, can, type RouteRef } from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import type { CatalogAccess } from '$lib/catalog/access';

/**
 * What the caller may do in the catalog (PRD 08 §2, CAT-FR-01, -08), worked
 * out on the server from the generated capability map, so the manifest never
 * reaches the browser (PRD 00 §4). Every surface belongs to the `menu`
 * feature; writes are blocked in feature grace (`grace_readonly`).
 *
 * The page renders exactly what the API's guards allow: no write control for
 * a role the route refuses, no control for an API that isn't there yet
 * (`CATALOG_API`).
 */
const menu = (method: RouteRef['method'], rest = ''): RouteRef =>
  businessRoute(`menu${rest}`, method);

export function catalogAccess(context: BusinessContext): CatalogAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) =>
    can(ctx, { route, features: ['menu'], write: route.method !== 'GET' });
  const allowed = (route: RouteRef) => check(route).allowed;

  const read = check(menu('GET', '/items'));
  const write = check(menu('POST', '/items'));
  const features = can(ctx, {
    route: businessRoute('features/enable', 'POST'),
  });
  const linkModifierGroups = CATALOG_API.itemModifierGroups && write.allowed;
  // Kitchen stations (category routing) live behind the `kds` feature.
  const stations = can(ctx, {
    route: businessRoute('kitchen-stations', 'GET'),
    features: ['kds'],
  }).allowed;
  const routeStations = can(ctx, {
    route: businessRoute('kitchen-stations/routes/:categoryId', 'PUT'),
    features: ['kds'],
    write: true,
  }).allowed;

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    editItems: write.allowed,
    writeReason: write.allowed ? null : write.reason,
    toggleAvailability: allowed(menu('POST', '/items/:itemId/toggle-availability')),
    bulkAvailability: allowed(menu('POST', '/items/bulk-availability')),
    bulkPrice: CATALOG_API.bulkPrice && allowed(menu('PATCH', '/items/bulk-price')),
    editCategories: allowed(menu('POST', '/categories')),
    reorderCategories: allowed(menu('POST', '/categories/reorder')),
    modifierLibrary: CATALOG_API.itemModifierGroups && allowed(menu('GET', '/modifier-groups')),
    editModifierGroups: CATALOG_API.itemModifierGroups && allowed(menu('POST', '/modifier-groups')),
    linkModifierGroups,
    posLayout: allowed(menu('GET', '/pos-layout')),
    editPosLayout: allowed(menu('PUT', '/pos-layout')),
    search: CATALOG_API.search,
    canEnableFeature: features.allowed,
    stations,
    routeStations: stations && routeStations,
  };
}

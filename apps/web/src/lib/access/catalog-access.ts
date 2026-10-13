import { CATALOG_API } from '@ocopus/client-core';
import { uiCapabilities, type UiCapabilitySet } from '@ocopus/domain/browser';
import type { CatalogAccess } from '$lib/catalog/access';

/**
 * What the caller may do in the catalog (PRD 08 §2, CAT-FR-01, -08), read
 * from the caller's evaluated capability set (`catalog.*`), so the manifest
 * never reaches a client (PRD 00 §4). Every surface belongs to the `menu`
 * feature; writes are blocked in feature grace (`grace_readonly`).
 *
 * The page renders exactly what the API's guards allow: no write control for
 * a role the route refuses, no control for an API that isn't there yet
 * (`CATALOG_API`).
 */
export function catalogAccess(set: UiCapabilitySet): CatalogAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;

  const read = caps.result('catalog.items.list');
  const write = caps.result('catalog.items.create');
  const linkModifierGroups = CATALOG_API.itemModifierGroups && write.allowed;
  // Kitchen stations (category routing) live behind the `kds` feature.
  const stations = allowed('catalog.stations');
  const routeStations = allowed('catalog.stations.route');

  return {
    read: read.allowed,
    reason: read.allowed ? null : read.reason,
    editItems: write.allowed,
    writeReason: write.allowed ? null : write.reason,
    toggleAvailability: allowed('catalog.availability'),
    bulkAvailability: allowed('catalog.availability.bulk'),
    bulkPrice: CATALOG_API.bulkPrice && allowed('catalog.price.bulk'),
    editCategories: allowed('catalog.categories.create'),
    reorderCategories: allowed('catalog.categories.reorder'),
    modifierLibrary: CATALOG_API.itemModifierGroups && allowed('catalog.modifiers.list'),
    editModifierGroups: CATALOG_API.itemModifierGroups && allowed('catalog.modifiers.create'),
    linkModifierGroups,
    posLayout: allowed('catalog.posLayout'),
    editPosLayout: allowed('catalog.posLayout.edit'),
    search: CATALOG_API.search,
    canEnableFeature: allowed('business.features.enable'),
    stations,
    routeStations: stations && routeStations,
  };
}

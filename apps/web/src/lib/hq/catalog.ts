import type { BrandCatalog, BrandSummary } from '@ocopus/client-core';
import type { CatalogAccess, CatalogPage } from '$lib/catalog/access';

/**
 * RX-40: the shared catalog components read a `CatalogPage`. At HQ there is
 * no business: the page describes the brand catalog, writes go through the
 * brand host (`brandCatalogHost`), and outlet-only parts (stock, stations,
 * modifier library, POS layout, bulk availability) are off. Writes are on for
 * franchise owners while the brand is writable (RX-36 coverage); the server
 * checks both again.
 */
export function hqCatalogPage(
  brand: BrandSummary,
  catalog: BrandCatalog,
  opts: { owner: boolean; writable: boolean },
): CatalogPage {
  const write = opts.owner && opts.writable;
  const access: CatalogAccess = {
    read: true,
    reason: null,
    editItems: write,
    writeReason: write ? null : opts.owner ? 'plan' : 'role',
    toggleAvailability: false,
    bulkAvailability: false,
    bulkPrice: write,
    editCategories: write,
    reorderCategories: false,
    modifierLibrary: false,
    editModifierGroups: false,
    linkModifierGroups: false,
    posLayout: false,
    editPosLayout: false,
    search: true,
    canEnableFeature: false,
    stations: false,
    routeStations: false,
  };
  const base = `/franchise/${encodeURIComponent(brand.slug)}/catalog`;
  return {
    businessId: '',
    businessName: brand.name,
    tenant: `/franchise/${encodeURIComponent(brand.slug)}`,
    base,
    currency: catalog.catalog.currency,
    access,
    stock: null,
  };
}

/** Currencies a brand catalog can start in (INR first; outlets in it read the brand items). */
export const CATALOG_CURRENCIES = ['INR', 'AED', 'USD', 'GBP', 'EUR', 'SGD'] as const;

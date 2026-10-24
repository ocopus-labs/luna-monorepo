import type { BusinessContext } from '@ocopus/client-core';
import type { CapabilityReason, Vertical } from '@ocopus/domain/browser';
import type { InventoryAccess } from '$lib/inventory/access';
import { m } from '@ocopus/i18n/messages';
import { tenantBase } from '$lib/tenant/paths';

/**
 * What the caller may do in the catalog (PRD 08 §2, CAT-FR-08). Worked out on
 * the server (`$lib/access/catalog-access`) from the generated capability
 * map, so the manifest never reaches the browser, and sent to the page as
 * plain flags. Every control a page renders reads one of these.
 */
export interface CatalogAccess {
  /** Read access; when false, `reason` says which state to render. */
  readonly read: boolean;
  readonly reason: CapabilityReason | null;
  /** Items: create, edit, delete. */
  readonly editItems: boolean;
  /** Why writes are off for a reader (`role`, `grace_readonly`, …); null when they're on. */
  readonly writeReason: CapabilityReason | null;
  readonly toggleAvailability: boolean;
  readonly bulkAvailability: boolean;
  readonly bulkPrice: boolean;
  readonly editCategories: boolean;
  readonly reorderCategories: boolean;
  /** The modifier-group library page (CAT-FR-33: only with the item link, BE-43). */
  readonly modifierLibrary: boolean;
  readonly editModifierGroups: boolean;
  readonly linkModifierGroups: boolean;
  readonly posLayout: boolean;
  readonly editPosLayout: boolean;
  readonly search: boolean;
  /** The caller may switch features on (Settings → Features). */
  readonly canEnableFeature: boolean;
  /** Kitchen stations can be read (the `kds` feature is on): show each category's station. */
  readonly stations: boolean;
  /** The category form's station picker (MANAGER+, `kds` on). */
  readonly routeStations: boolean;
}

/** The facts every catalog page reads from the tenant and catalog layouts. */
export interface CatalogPage {
  readonly businessId: string;
  readonly businessName: string;
  /** The business type (`restaurant`, `salon`, …): new categories' kitchen default (CAT-3). */
  readonly businessType?: string;
  /** `/{type}/{slug}` */
  readonly tenant: string;
  /** `/{type}/{slug}/menu` */
  readonly base: string;
  readonly currency: string;
  readonly access: CatalogAccess;
  /** Inventory flags when the feature is on; null hides recipes, food cost and stock (D24). */
  readonly stock: InventoryAccess | null;
}

export function catalogPage(data: {
  outcome: string;
  context?: BusinessContext;
  catalog?: CatalogAccess | null;
  inventory?: InventoryAccess | null;
}): CatalogPage | null {
  if (data.outcome !== 'ok' || !data.context || !data.catalog) return null;
  const b = data.context.business;
  const tenant = tenantBase(b.type, b.slug);
  return {
    businessId: b.id,
    businessName: b.name,
    businessType: b.type,
    tenant,
    base: `${tenant}/menu`,
    currency: b.currency,
    access: data.catalog,
    stock: data.inventory ?? null,
  };
}

/** One sentence for a reader who can't change the menu (the read-only state). */
export function readOnlyReason(access: CatalogAccess, vertical: Vertical): string | null {
  if (access.editItems) return null;
  if (access.writeReason === 'grace_readonly') {
    return m.catalog_ro_grace({ vertical });
  }
  return access.toggleAvailability ? m.catalog_ro_toggle() : m.catalog_ro_view({ vertical });
}

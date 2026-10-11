import type { BusinessContext } from '@ocopus/client-core';
import {
  businessRoute,
  can,
  canSeeStockCost,
  canManageInventory,
  canCloseLineShort,
  type RouteRef,
} from '@ocopus/domain';
import { capabilityContext } from '$lib/nav/tenant-nav';
import { denialReason } from './plan-gate';
import type { InventoryAccess } from '$lib/inventory/access';

/**
 * Inventory capabilities (inventory-brief §3), from the generated capability
 * map on the server: every flag matches the API's own guards
 * (`@BusinessRoles`, `@RequireBusinessFeature('inventory')`, grace). Movement
 * kinds and costs are role rules the API also enforces (STAFF: add without a
 * cost and waste; MANAGER+: remove/adjust; D19 costs).
 */
export function inventoryAccess(context: BusinessContext): InventoryAccess {
  const ctx = capabilityContext(context);
  const check = (route: RouteRef) => can(ctx, { route, write: route.method !== 'GET' });
  const read = check(businessRoute('inventory'));
  const create = check(businessRoute('inventory', 'POST'));
  const move = check(businessRoute('inventory/:id/movements', 'POST'));
  return {
    read: read.allowed,
    reason: denialReason(context, read),
    graceReadOnly: read.allowed && !move.allowed && move.reason === 'grace_readonly',
    manage: create.allowed,
    archive: check(businessRoute('inventory/:id', 'DELETE')).allowed,
    move: move.allowed,
    adjust: move.allowed && canManageInventory(context.role),
    seeCost: canSeeStockCost(context.role),
    exportCsv: check(businessRoute('inventory/export')).allowed,
    settings: check(businessRoute('inventory/settings', 'PUT')).allowed,
    editRecipes: check(businessRoute('menu/items/:itemId/recipe', 'PUT')).allowed,
    canEnableFeature: can(ctx, { route: businessRoute('features/enable', 'POST') }).allowed,
    counts: check(businessRoute('inventory/counts')).allowed,
    startCount: check(businessRoute('inventory/counts', 'POST')).allowed,
    enterCount: check(businessRoute('inventory/counts/:countId/lines', 'PATCH')).allowed,
    postCount: check(businessRoute('inventory/counts/:countId/post', 'POST')).allowed,
    variance: check(businessRoute('inventory/variance')).allowed,
    wastage: check(businessRoute('inventory/wastage')).allowed,
    purchaseOrders: check(businessRoute('purchase-orders')).allowed,
    managePurchasing: check(businessRoute('purchase-orders', 'POST')).allowed,
    receive: check(businessRoute('purchase-orders/:id/receive', 'POST')).allowed,
    closeShort:
      check(businessRoute('purchase-orders/:id/receive', 'POST')).allowed &&
      canCloseLineShort(context.role),
    suppliers: check(businessRoute('suppliers')).allowed,
    manageSuppliers: check(businessRoute('suppliers', 'POST')).allowed,
    prep: check(businessRoute('inventory/prep/items')).allowed,
    produce: check(businessRoute('inventory/:id/produce', 'POST')).allowed,
    editPrepRecipe: check(businessRoute('inventory/:id/recipe', 'PUT')).allowed,
  };
}

/** Just the read gate, for the catalog/POS/menus: is stock data available? */
export function inventoryEnabled(context: BusinessContext): boolean {
  return can(capabilityContext(context), { route: businessRoute('inventory/stock-states') })
    .allowed;
}

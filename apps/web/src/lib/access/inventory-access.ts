import type { BusinessContext } from '@ocopus/client-core';
import {
  canSeeStockCost,
  canManageInventory,
  canCloseLineShort,
  canOverrideReceiptCost,
  canReleasePurchaseBill,
  uiCapabilities,
  type UiCapabilitySet,
} from '@ocopus/domain/browser';
import type { InventoryAccess } from '$lib/inventory/access';

/**
 * Inventory capabilities (inventory-brief §3), read from the caller's
 * evaluated capability set (`inventory.*`): every flag matches the API's own
 * guards (`@BusinessRoles`, `@RequireBusinessFeature('simple-stock')` for the stock
 * screens and `'inventory'` for recipes, counts and purchasing, grace).
 * Movement kinds and costs are role rules the API also enforces (STAFF: add
 * without a cost and waste; MANAGER+: remove/adjust; D19 costs).
 */
export function inventoryAccess(context: BusinessContext, set: UiCapabilitySet): InventoryAccess {
  const caps = uiCapabilities(set);
  const allowed = caps.allowed;
  const read = caps.result('inventory.list');
  const move = caps.result('inventory.move');
  const receive = allowed('inventory.purchaseOrders.receive');
  const transfers = caps.result('inventory.transfers.list');
  const reorder = caps.result('inventory.replenishment');
  return {
    read: read.allowed,
    // `inventory.list` names the plan when the tier can't grant it (explainPlan).
    reason: read.allowed ? null : read.reason,
    graceReadOnly: read.allowed && !move.allowed && move.reason === 'grace_readonly',
    manage: allowed('inventory.create'),
    archive: allowed('inventory.archive'),
    move: move.allowed,
    logWaste: allowed('inventory.waste'),
    usedIn: allowed('inventory.usedIn'),
    adjust: move.allowed && canManageInventory(context.role),
    seeCost: canSeeStockCost(context.role),
    exportCsv: allowed('inventory.export'),
    settings: allowed('inventory.settings.edit'),
    editRecipes: allowed('inventory.recipes.edit'),
    canEnableFeature: allowed('business.features.enable'),
    counts: allowed('inventory.counts.list'),
    startCount: allowed('inventory.counts.start'),
    enterCount: allowed('inventory.counts.enter'),
    postCount: allowed('inventory.counts.post'),
    variance: allowed('inventory.variance'),
    wastage: allowed('inventory.wastage'),
    purchaseOrders: allowed('inventory.purchaseOrders.list'),
    managePurchasing: allowed('inventory.purchaseOrders.create'),
    receive,
    approvePurchaseOrders: allowed('inventory.purchaseOrders.approve'),
    poPdf: allowed('inventory.purchaseOrders.pdf'),
    poEmail: allowed('inventory.purchaseOrders.email'),
    goodsReceipts: allowed('inventory.goodsReceipts.list'),
    directReceipt: allowed('inventory.goodsReceipts.create'),
    receiptScan: allowed('inventory.goodsReceipts.lookup'),
    overrideReceiptCost: receive && canOverrideReceiptCost(context.role),
    purchaseBills: allowed('inventory.purchaseBills.list'),
    enterBill: allowed('inventory.purchaseBills.create'),
    releaseBill: allowed('inventory.purchaseBills.release') && canReleasePurchaseBill(context.role),
    purchaseRegister: allowed('inventory.purchaseBills.register'),
    purchaseReturns: allowed('inventory.purchaseReturns.list'),
    enterReturn: allowed('inventory.purchaseReturns.create'),
    payables: allowed('inventory.payables.list'),
    vendorPayments: allowed('inventory.vendorPayments.list'),
    recordPayment: allowed('inventory.vendorPayments.create'),
    closeShort: receive && canCloseLineShort(context.role),
    transfers: transfers.allowed,
    transfersReason: transfers.allowed ? null : transfers.reason,
    manageTransfers: allowed('inventory.transfers.create'),
    transferChallan: allowed('inventory.transfers.challan'),
    transferInvoice: allowed('inventory.transfers.invoice'),
    issueTransferCreditNote: allowed('inventory.transfers.creditNote'),
    stockElsewhere: allowed('inventory.transfers.elsewhere'),
    reorder: reorder.allowed,
    reorderReason: reorder.allowed ? null : reorder.reason,
    reorderRules: allowed('inventory.replenishment.rules'),
    reorderDrafts: allowed('inventory.replenishment.draft'),
    suppliers: allowed('inventory.suppliers.list'),
    manageSuppliers: allowed('inventory.suppliers.create'),
    exportSuppliers: allowed('inventory.suppliers.export'),
    supplierBank: allowed('inventory.suppliers.bank'),
    prep: allowed('inventory.prep.list'),
    produce: allowed('inventory.prep.produce'),
    editPrepRecipe: allowed('inventory.prep.recipe'),
  };
}

/** Just the read gate, for the catalog/POS/menus: is stock data available? */
export function inventoryEnabled(set: UiCapabilitySet): boolean {
  return uiCapabilities(set).allowed('inventory.stockStates');
}

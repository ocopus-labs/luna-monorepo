/**
 * Settings › Inventory story data, shaped like `InventorySettingsResponseDto`
 * (GET /business/:id/inventory/settings). The retail store doesn't show the
 * restaurant-only fields (food cost target, prep yield, tolerance bands by
 * ingredient group): the page picks its groups by vertical.
 */
export interface InventorySettings {
  version: number;
  deductFromSales: boolean;
  lowPortionThreshold: number;
  foodCostTargetPct: number;
  availability: {
    pos: 'warn' | 'off';
    qr: 'warn' | 'off' | 'block';
    online: 'warn' | 'off' | 'block';
  };
  requireApprovalOutsideTolerance: boolean;
  blindCountsForStaff: boolean;
  varianceTargetPct: number;
  ownerNotifyValue: number;
  countApprovalThreshold: number;
  receivingToleranceEnforced: boolean;
  receivingTolerancePct: number;
  receivingOverMaxPct: number;
  prepYieldTolerancePct: number;
  poApprovalThreshold: number;
  receiptCostTolerancePct: number;
  billPriceTolerancePct: number;
  billQtyTolerancePct: number;
  transferInvoiceValuation: 'wac' | 'cost_plus_10';
}

export const SETTINGS: InventorySettings = {
  version: 14,
  deductFromSales: true,
  lowPortionThreshold: 5,
  foodCostTargetPct: 35,
  availability: { pos: 'warn', qr: 'warn', online: 'warn' },
  requireApprovalOutsideTolerance: true,
  blindCountsForStaff: true,
  varianceTargetPct: 3,
  ownerNotifyValue: 2000,
  countApprovalThreshold: 0,
  receivingToleranceEnforced: true,
  receivingTolerancePct: 2,
  receivingOverMaxPct: 10,
  prepYieldTolerancePct: 5,
  poApprovalThreshold: 150000,
  receiptCostTolerancePct: 2,
  billPriceTolerancePct: 2,
  billQtyTolerancePct: 0,
  transferInvoiceValuation: 'wac',
};

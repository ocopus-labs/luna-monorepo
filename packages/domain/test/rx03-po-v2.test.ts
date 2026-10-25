import { describe, expect, it } from 'vitest';
import {
  canApprovePurchaseOrder,
  inventorySettingsOf,
  isPurchaseGstRate,
  PURCHASE_HSN_PATTERN,
  PURCHASE_ORDER_STATUSES,
  purchaseOrderNeedsApproval,
  USER_ROLES,
} from '../src';

describe('RX-03 PO v2 domain rules', () => {
  it('a PO above the threshold waits unless an owner sends it; no role waits too', () => {
    expect(purchaseOrderNeedsApproval(12_001, 12_000, USER_ROLES.MANAGER)).toBe(true);
    expect(purchaseOrderNeedsApproval(12_000, 12_000, USER_ROLES.MANAGER)).toBe(false);
    expect(purchaseOrderNeedsApproval(50_000, 12_000, USER_ROLES.RESTAURANT_OWNER)).toBe(false);
    expect(purchaseOrderNeedsApproval(50_000, 12_000, USER_ROLES.FRANCHISE_OWNER)).toBe(false);
    expect(purchaseOrderNeedsApproval(50_000, 12_000, null)).toBe(true);
    // Off.
    expect(purchaseOrderNeedsApproval(1e9, 0, USER_ROLES.MANAGER)).toBe(false);
  });

  it('only owners approve', () => {
    expect(canApprovePurchaseOrder(USER_ROLES.RESTAURANT_OWNER)).toBe(true);
    expect(canApprovePurchaseOrder(USER_ROLES.SUPER_ADMIN)).toBe(true);
    expect(canApprovePurchaseOrder(USER_ROLES.MANAGER)).toBe(false);
    expect(canApprovePurchaseOrder(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(canApprovePurchaseOrder(null)).toBe(false);
  });

  it('GST rates and HSN shape', () => {
    for (const r of [0, 0.25, 3, 5, 12, 18, 28, 40]) expect(isPurchaseGstRate(r)).toBe(true);
    for (const r of [2.5, 9, 13, 100, -5]) expect(isPurchaseGstRate(r)).toBe(false);
    expect(PURCHASE_HSN_PATTERN.test('6205')).toBe(true);
    expect(PURCHASE_HSN_PATTERN.test('62052000')).toBe(true);
    expect(PURCHASE_HSN_PATTERN.test('62052')).toBe(false);
  });

  it('the approval threshold setting: default off, bounded', () => {
    expect(inventorySettingsOf({}).poApprovalThreshold).toBe(0);
    expect(inventorySettingsOf({ inventory: { poApprovalThreshold: 25_000 } }).poApprovalThreshold).toBe(25_000);
    expect(inventorySettingsOf({ inventory: { poApprovalThreshold: -1 } }).poApprovalThreshold).toBe(0);
  });

  it('pending_approval is a PO status', () => {
    expect(PURCHASE_ORDER_STATUSES.PENDING_APPROVAL).toBe('pending_approval');
  });
});

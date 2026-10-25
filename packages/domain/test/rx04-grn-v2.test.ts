import { describe, expect, it } from 'vitest';
import {
  can,
  canOverrideReceiptCost,
  formatGoodsReceiptNumber,
  inventorySettingsOf,
  receiptCostCeiling,
  USER_ROLES,
} from '../src';

describe('RX-04 GRN v2 domain rules', () => {
  it('numbers goods receipts per business', () => {
    expect(formatGoodsReceiptNumber(1)).toBe('GRN-0001');
    expect(formatGoodsReceiptNumber(12345)).toBe('GRN-12345');
  });

  it('only owners accept a receipt price above the approved PO price', () => {
    expect(canOverrideReceiptCost(USER_ROLES.RESTAURANT_OWNER)).toBe(true);
    expect(canOverrideReceiptCost(USER_ROLES.FRANCHISE_OWNER)).toBe(true);
    expect(canOverrideReceiptCost(USER_ROLES.SUPER_ADMIN)).toBe(true);
    expect(canOverrideReceiptCost(USER_ROLES.MANAGER)).toBe(false);
    expect(canOverrideReceiptCost(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(canOverrideReceiptCost(null)).toBe(false);
  });

  it('the receipt-cost ceiling is the approved price plus the tolerance, 4 dp', () => {
    expect(receiptCostCeiling(450, 2)).toBe(459);
    expect(receiptCostCeiling(99.99, 0)).toBe(99.99);
    expect(receiptCostCeiling(10.3333, 2.5)).toBe(10.5916);
  });

  it('the receipt-cost tolerance defaults to 2 % and is clamped to 0–100', () => {
    expect(inventorySettingsOf({}).receiptCostTolerancePct).toBe(2);
    expect(inventorySettingsOf({ inventory: { receiptCostTolerancePct: 0 } }).receiptCostTolerancePct).toBe(0);
    expect(inventorySettingsOf({ inventory: { receiptCostTolerancePct: 150 } }).receiptCostTolerancePct).toBe(2);
  });

  it('the inventory alias still counts when purchasing is listed on a type that does not offer it', () => {
    const ctx = {
      role: 'manager',
      businessType: 'restaurant',
      businessStatus: 'active' as const,
      enabledFeatures: ['pos', 'inventory', 'purchasing'],
      planFeatures: { purchasing: true, inventory: true },
    };
    expect(can(ctx as never, { features: ['purchasing'] })).toEqual({ allowed: true });
    expect(
      can({ ...ctx, enabledFeatures: ['pos', 'purchasing'] } as never, { features: ['purchasing'] }),
    ).toMatchObject({ allowed: false, reason: 'feature_unavailable_for_type' });
  });
});

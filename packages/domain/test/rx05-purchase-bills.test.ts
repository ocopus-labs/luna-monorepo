import { describe, expect, it } from 'vitest';
import {
  billPriceVerdict,
  canEnterPurchaseBill,
  canReleasePurchaseBill,
  formatPurchaseBillNumber,
  indianFinancialYearOf,
  inventorySettingsOf,
  ITC_BLOCK_REASONS,
  ITC_USER_BLOCK_REASONS,
  itcClaimDeadline,
  supplierInvoiceKey,
  USER_ROLES,
} from '../src';

describe('RX-05 purchase bill domain rules', () => {
  it('numbers bills per business', () => {
    expect(formatPurchaseBillNumber(1)).toBe('PB-0001');
    expect(formatPurchaseBillNumber(10000)).toBe('PB-10000');
  });

  it('compares supplier invoice numbers trimmed, upper-cased, without spaces', () => {
    expect(supplierInvoiceKey(' inv / 118 ')).toBe('INV/118');
    expect(supplierInvoiceKey('INV/118')).toBe(supplierInvoiceKey('inv/118'));
    expect(supplierInvoiceKey('INV-118')).not.toBe(supplierInvoiceKey('INV/118'));
  });

  it('the financial year runs April to March', () => {
    expect(indianFinancialYearOf('2026-04-01')).toBe('2026-27');
    expect(indianFinancialYearOf('2027-03-31')).toBe('2026-27');
    expect(indianFinancialYearOf('2026-03-31')).toBe('2025-26');
    expect(indianFinancialYearOf('2099-12-01')).toBe('2099-00');
  });

  it('ITC is claimable until 30 November after the financial year (s.16(4))', () => {
    expect(itcClaimDeadline('2026-04-01')).toBe('2027-11-30');
    expect(itcClaimDeadline('2027-03-31')).toBe('2027-11-30');
    expect(itcClaimDeadline('2026-03-31')).toBe('2026-11-30');
  });

  it('people pick blocked-credit reasons; the s.16 ones are the server’s', () => {
    for (const r of ITC_USER_BLOCK_REASONS) expect(ITC_BLOCK_REASONS).toContain(r);
    expect(ITC_USER_BLOCK_REASONS).not.toContain('time_barred');
    expect(ITC_USER_BLOCK_REASONS).not.toContain('no_supplier_gstin');
    expect(ITC_USER_BLOCK_REASONS).not.toContain('not_on_gst');
  });

  it('owners release held bills; managers enter them; accountants only read', () => {
    expect(canReleasePurchaseBill(USER_ROLES.RESTAURANT_OWNER)).toBe(true);
    expect(canReleasePurchaseBill(USER_ROLES.MANAGER)).toBe(false);
    expect(canReleasePurchaseBill(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(canReleasePurchaseBill(null)).toBe(false);
    expect(canEnterPurchaseBill(USER_ROLES.MANAGER)).toBe(true);
    expect(canEnterPurchaseBill(USER_ROLES.ACCOUNTANT)).toBe(false);
    expect(canEnterPurchaseBill(USER_ROLES.STAFF)).toBe(false);
  });

  it('price verdict against the reference with a band either way', () => {
    expect(billPriceVerdict(918, 900, 2)).toBe('within');
    expect(billPriceVerdict(918.01, 900, 2)).toBe('over');
    expect(billPriceVerdict(882, 900, 2)).toBe('within');
    expect(billPriceVerdict(881.99, 900, 2)).toBe('under');
    expect(billPriceVerdict(900, 900, 0)).toBe('within');
  });

  it('bill tolerances default to 0 % qty and 2 % price, clamped', () => {
    expect(inventorySettingsOf({})).toMatchObject({
      billQtyTolerancePct: 0,
      billPriceTolerancePct: 2,
    });
    expect(
      inventorySettingsOf({ inventory: { billQtyTolerancePct: 50, billPriceTolerancePct: 5 } }),
    ).toMatchObject({ billQtyTolerancePct: 0, billPriceTolerancePct: 5 });
  });
});

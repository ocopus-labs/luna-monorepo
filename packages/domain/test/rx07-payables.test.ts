import { describe, expect, it } from 'vitest';
import {
  canRecordVendorPayment,
  canVoidVendorPayment,
  defaultVendorPaymentSource,
  formatVendorPaymentNumber,
  payableAgeingBucket,
  VENDOR_PAYMENT_METHODS,
  VENDOR_PAYMENT_SOURCES,
  vendorPaymentSourceAllowed,
} from '../src/inventory';

describe('RX-07 vendor payments', () => {
  it('cash comes from the drawer or cash in hand; the rest from the bank', () => {
    const allowed = VENDOR_PAYMENT_METHODS.flatMap((m) =>
      VENDOR_PAYMENT_SOURCES.filter((s) => vendorPaymentSourceAllowed(m, s)).map((s) => `${m}:${s}`),
    );
    expect(allowed).toEqual([
      'cash:cash_drawer',
      'cash:cash_in_hand',
      'bank_transfer:bank',
      'upi:bank',
      'cheque:bank',
    ]);
    for (const m of VENDOR_PAYMENT_METHODS) {
      expect(vendorPaymentSourceAllowed(m, defaultVendorPaymentSource(m))).toBe(true);
    }
    expect(defaultVendorPaymentSource('cash')).toBe('cash_in_hand');
  });

  it('ageing buckets by days past due', () => {
    expect([-1, 0, 30, 31, 60, 61, 90, 91, 400].map(payableAgeingBucket)).toEqual([
      'not_due',
      'd0_30',
      'd0_30',
      'd31_60',
      'd31_60',
      'd61_90',
      'd61_90',
      'd90_plus',
      'd90_plus',
    ]);
  });

  it('numbers and roles', () => {
    expect(formatVendorPaymentNumber(7)).toBe('VP-0007');
    expect(formatVendorPaymentNumber(12345)).toBe('VP-12345');
    expect(canRecordVendorPayment('manager')).toBe(true);
    expect(canRecordVendorPayment('restaurant_owner')).toBe(true);
    expect(canRecordVendorPayment('accountant')).toBe(false);
    expect(canRecordVendorPayment('staff')).toBe(false);
    expect(canRecordVendorPayment(null)).toBe(false);
  });

  it('RX-07b: voiding a payment is for whoever may record one', () => {
    for (const r of ['manager', 'restaurant_owner', 'franchise_owner', 'super_admin']) {
      expect(canVoidVendorPayment(r)).toBe(true);
    }
    for (const r of ['accountant', 'staff', null, undefined]) {
      expect(canVoidVendorPayment(r)).toBe(false);
    }
  });
});

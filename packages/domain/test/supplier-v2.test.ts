import { describe, expect, it } from 'vitest';
import {
  BANK_ACCOUNT_NUMBER_PATTERN,
  gstinParts,
  IFSC_PATTERN,
  isGstStateCode,
  PAN_PATTERN,
  PINCODE_PATTERN,
  SUPPLIER_CODE_PATTERN,
  supplierCodeKey,
} from '../src/inventory';

describe('supplier v2 identity helpers (RX-02)', () => {
  it('reads the state code and PAN out of a GSTIN', () => {
    expect(gstinParts('27AAPFU0939F1ZV')).toEqual({
      stateCode: '27',
      pan: 'AAPFU0939F',
    });
    expect(gstinParts(' 29aagcb7383j1z4 ')).toEqual({
      stateCode: '29',
      pan: 'AAGCB7383J',
    });
  });

  it('returns null for anything not shaped like a GSTIN', () => {
    expect(gstinParts(null)).toBeNull();
    expect(gstinParts('')).toBeNull();
    expect(gstinParts('27AAPFU0939F')).toBeNull();
    expect(gstinParts('AAPFU0939F1ZV27')).toBeNull();
  });

  it('knows the GST state codes', () => {
    expect(isGstStateCode('27')).toBe(true);
    expect(isGstStateCode('07')).toBe(true);
    expect(isGstStateCode('7')).toBe(false);
    expect(isGstStateCode('99')).toBe(false);
    expect(isGstStateCode('Maharashtra')).toBe(false);
    expect(isGstStateCode(null)).toBe(false);
  });

  it('normalises supplier codes', () => {
    expect(supplierCodeKey(' sup-001 ')).toBe('SUP-001');
    expect(supplierCodeKey('   ')).toBeNull();
    expect(supplierCodeKey(undefined)).toBeNull();
    expect(SUPPLIER_CODE_PATTERN.test('SUP-001/A.2_B')).toBe(true);
    expect(SUPPLIER_CODE_PATTERN.test('-SUP')).toBe(false);
    expect(SUPPLIER_CODE_PATTERN.test('SUP 1')).toBe(false);
  });

  it('shapes PAN, IFSC, PIN code and account numbers', () => {
    expect(PAN_PATTERN.test('AAPFU0939F')).toBe(true);
    expect(PAN_PATTERN.test('AAPFU0939')).toBe(false);
    expect(IFSC_PATTERN.test('HDFC0001234')).toBe(true);
    expect(IFSC_PATTERN.test('HDFC1001234')).toBe(false);
    expect(PINCODE_PATTERN.test('400001')).toBe(true);
    expect(PINCODE_PATTERN.test('040001')).toBe(false);
    expect(BANK_ACCOUNT_NUMBER_PATTERN.test('123456789')).toBe(true);
    expect(BANK_ACCOUNT_NUMBER_PATTERN.test('12345678')).toBe(false);
    expect(BANK_ACCOUNT_NUMBER_PATTERN.test('1234567890123456789')).toBe(false);
  });
});

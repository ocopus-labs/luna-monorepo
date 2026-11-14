import { describe, expect, it } from 'vitest';
import {
  billFssaiNumber,
  fssaiLine,
  fssaiNumberOf,
  isValidFssaiNumber,
  lineMrpSaving,
  lineMrpSnapshot,
  normalizeFssaiNumber,
  printsFssai,
} from '../src';

describe('FSSAI number (CQ-16)', () => {
  it('takes exactly 14 digits, spaces and dashes removed', () => {
    expect(normalizeFssaiNumber('10021022000123')).toBe('10021022000123');
    expect(normalizeFssaiNumber(' 1002 1022 000-123 ')).toBe('10021022000123');
    expect(isValidFssaiNumber('1002102200012')).toBe(false); // 13
    expect(isValidFssaiNumber('100210220001234')).toBe(false); // 15
    expect(isValidFssaiNumber('1002102200012A')).toBe(false);
    expect(isValidFssaiNumber('')).toBe(false);
    expect(isValidFssaiNumber(10021022000123)).toBe(false);
    expect(isValidFssaiNumber(null)).toBe(false);
  });

  it('reads businessInfo leniently', () => {
    expect(fssaiNumberOf({ fssaiNumber: '10021022000123' })).toBe('10021022000123');
    expect(fssaiNumberOf({ fssaiNumber: 'nope' })).toBeNull();
    expect(fssaiNumberOf(null)).toBeNull();
    expect(fssaiNumberOf({})).toBeNull();
  });

  it('prints on food businesses only', () => {
    for (const t of ['restaurant', 'cafe', 'bar', 'food_truck']) expect(printsFssai(t)).toBe(true);
    for (const t of ['retail', 'salon', 'spa', 'clinic', 'gym', 'other', null])
      expect(printsFssai(t)).toBe(false);
    const info = { fssaiNumber: '10021022000123' };
    expect(billFssaiNumber({ type: 'cafe', businessInfo: info })).toBe('10021022000123');
    expect(billFssaiNumber({ type: 'retail', businessInfo: info })).toBeNull();
    expect(billFssaiNumber({ type: 'restaurant', businessInfo: {} })).toBeNull();
    expect(fssaiLine('10021022000123')).toBe('FSSAI Lic. No. 10021022000123');
  });
});

describe('MRP on the bill (CQ-16)', () => {
  it('keeps a positive MRP only', () => {
    expect(lineMrpSnapshot('1499')).toBe(1499);
    expect(lineMrpSnapshot(0)).toBeUndefined();
    expect(lineMrpSnapshot(null)).toBeUndefined();
    expect(lineMrpSnapshot('')).toBeUndefined();
  });

  it('saves MRP × qty − charged, on tax-inclusive lines only', () => {
    expect(lineMrpSaving({ mrp: 1499, quantity: 2, totalPrice: 2598, taxInclusive: true })).toBe(
      400,
    );
    expect(lineMrpSaving({ mrp: 1499, quantity: 1, totalPrice: 1499, taxInclusive: true })).toBe(0);
    expect(lineMrpSaving({ mrp: 1499, quantity: 1, totalPrice: 1299, taxInclusive: false })).toBe(
      0,
    );
    expect(lineMrpSaving({ quantity: 1, totalPrice: 1299, taxInclusive: true })).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import {
  checkGstin,
  gstinCheckCharacter,
  isValidGstin,
  normalizeGstin,
  registeredGstinOf,
  seriesPrefixKey,
} from '../src/gstin';

const VALID = '27AAPFU0939F1ZV';

describe('GSTIN registry rules (RX-23)', () => {
  it('normalises case, spaces, dashes and dots', () => {
    expect(normalizeGstin(' 27aapfu 0939-f1z.v ')).toBe(VALID);
    expect(normalizeGstin('   ')).toBeNull();
    expect(normalizeGstin(42)).toBeNull();
  });

  it('accepts a valid GSTIN and splits state and PAN', () => {
    expect(checkGstin(VALID)).toEqual({ valid: true, gstin: VALID, stateCode: '27', pan: 'AAPFU0939F' });
    expect(isValidGstin('27aapfu0939f1zv')).toBe(true);
  });

  it('names the problem: required, format, state, checksum', () => {
    expect(checkGstin('')).toEqual({ valid: false, problem: 'required' });
    expect(checkGstin('NOT-A-GSTIN')).toEqual({ valid: false, problem: 'format' });
    expect(checkGstin('27AAPFU0939F1ZX')).toEqual({ valid: false, problem: 'checksum' });
    // 40 is no state; the checksum is made right so only the state fails.
    const body = '40AAPFU0939F1Z';
    expect(checkGstin(body + gstinCheckCharacter(body))).toEqual({ valid: false, problem: 'state' });
    const other = '97AAPFU0939F1Z';
    expect(isValidGstin(other + gstinCheckCharacter(other))).toBe(true);
  });

  it('reads the registered GSTIN only for gst_india with a valid number', () => {
    expect(registeredGstinOf({ tax: { regime: 'gst_india', registrationNumber: '27aapfu0939f1zv' } })).toBe(VALID);
    expect(registeredGstinOf({ tax: { regime: 'gst_india', enabled: false, registrationNumber: VALID } })).toBe(VALID);
    expect(registeredGstinOf({ tax: { regime: 'vat_eu', registrationNumber: VALID } })).toBeNull();
    expect(registeredGstinOf({ tax: { regime: 'gst_india', registrationNumber: '27AAPFU0939F1ZX' } })).toBeNull();
    expect(registeredGstinOf(null)).toBeNull();
    expect(registeredGstinOf({ tax: [] })).toBeNull();
  });

  it('keys a series prefix by what the compact number prints, without case', () => {
    expect(seriesPrefixKey('inv')).toBe('INV');
    expect(seriesPrefixKey(null)).toBe('INV');
    expect(seriesPrefixKey('INV-KOL')).toBe('INVK');
    expect(seriesPrefixKey('Pune')).toBe('PUNE');
  });
});

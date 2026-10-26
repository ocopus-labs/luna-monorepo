import { describe, expect, it } from 'vitest';
import {
  GSTR2B_SECTIONS,
  gstr2bDateOf,
  gstr2bInvoiceKey,
  gstr2bItcReasonOf,
  gstr2bPeriodOf,
} from '../src/gstr2b';

describe('RX-50 GSTR-2B helpers', () => {
  it('matches invoice numbers however the supplier formatted them', () => {
    expect(gstr2bInvoiceKey('inv/0118')).toBe('INV118');
    expect(gstr2bInvoiceKey('INV-118')).toBe('INV118');
    expect(gstr2bInvoiceKey(' INV 118 ')).toBe('INV118');
    expect(gstr2bInvoiceKey('INV/2026/001')).toBe(gstr2bInvoiceKey('INV-2026-1'));
    expect(gstr2bInvoiceKey('000')).toBe('0');
    // Different numbers stay different.
    expect(gstr2bInvoiceKey('INV/118')).not.toBe(gstr2bInvoiceKey('INV/1180'));
    expect(gstr2bInvoiceKey('A1B2')).toBe('A1B2');
  });

  it('reads GSTN return periods (MMYYYY)', () => {
    expect(gstr2bPeriodOf('082026')).toBe('2026-08');
    expect(gstr2bPeriodOf(122025)).toBe('2025-12');
    expect(gstr2bPeriodOf('132026')).toBeNull();
    expect(gstr2bPeriodOf('2026-08')).toBeNull();
    expect(gstr2bPeriodOf(undefined)).toBeNull();
  });

  it('reads GSTN dates (DD-MM-YYYY) and refuses impossible days', () => {
    expect(gstr2bDateOf('05-08-2026')).toBe('2026-08-05');
    expect(gstr2bDateOf('29-02-2028')).toBe('2028-02-29');
    expect(gstr2bDateOf('31-02-2026')).toBeNull();
    expect(gstr2bDateOf('2026-08-05')).toBeNull();
    expect(gstr2bDateOf(5)).toBeNull();
  });

  it('maps the reasons ITC is not available', () => {
    expect(gstr2bItcReasonOf('P')).toBe('place_of_supply');
    expect(gstr2bItcReasonOf('c')).toBe('time_limit');
    expect(gstr2bItcReasonOf('X')).toBe('other');
    expect(gstr2bItcReasonOf('')).toBeNull();
    expect(gstr2bItcReasonOf(null)).toBeNull();
  });

  it('reads every published document section', () => {
    expect(GSTR2B_SECTIONS).toEqual(
      expect.arrayContaining(['b2b', 'b2ba', 'cdnr', 'cdnra', 'isd', 'impg']),
    );
  });
});

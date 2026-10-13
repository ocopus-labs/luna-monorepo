import { describe, expect, it } from 'vitest';
import {
  BUSINESS_PALETTES,
  DEFAULT_BUSINESS_PALETTE,
  isBusinessPalette,
  resolveBusinessPalette,
} from '../src';

describe('business palettes', () => {
  it('lists the four palettes, luna first and by default', () => {
    expect(BUSINESS_PALETTES).toEqual(['luna', 'ledger', 'graphite', 'stone']);
    expect(DEFAULT_BUSINESS_PALETTE).toBe('luna');
    expect(BUSINESS_PALETTES).toContain(DEFAULT_BUSINESS_PALETTE);
  });

  it('resolves unset or unknown values to the default', () => {
    expect(resolveBusinessPalette(undefined)).toBe('luna');
    expect(resolveBusinessPalette(null)).toBe('luna');
    expect(resolveBusinessPalette('neon')).toBe('luna');
    expect(resolveBusinessPalette('stone')).toBe('stone');
    expect(isBusinessPalette('graphite')).toBe(true);
    expect(isBusinessPalette(1)).toBe(false);
  });

  it('keeps an explicitly chosen ledger (the old default)', () => {
    expect(resolveBusinessPalette('ledger')).toBe('ledger');
  });
});

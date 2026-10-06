import { describe, expect, it } from 'vitest';
import {
  BUSINESS_PALETTES,
  DEFAULT_BUSINESS_PALETTE,
  isBusinessPalette,
  resolveBusinessPalette,
} from '../src';

describe('business palettes', () => {
  it('lists the three palettes, ledger by default', () => {
    expect(BUSINESS_PALETTES).toEqual(['ledger', 'graphite', 'stone']);
    expect(DEFAULT_BUSINESS_PALETTE).toBe('ledger');
    expect(BUSINESS_PALETTES).toContain(DEFAULT_BUSINESS_PALETTE);
  });

  it('resolves unset or unknown values to the default', () => {
    expect(resolveBusinessPalette(undefined)).toBe('ledger');
    expect(resolveBusinessPalette('neon')).toBe('ledger');
    expect(resolveBusinessPalette('stone')).toBe('stone');
    expect(isBusinessPalette('graphite')).toBe(true);
    expect(isBusinessPalette(1)).toBe(false);
  });
});

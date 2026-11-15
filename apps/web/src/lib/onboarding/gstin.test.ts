import { describe, expect, it } from 'vitest';
import { gstinPlaceholder } from './gstin';
import { GSTIN_PATTERN } from '@ocopus/domain/browser';

describe('gstinPlaceholder (CQ-22, R-22)', () => {
  it("starts with the business's state code", () => {
    expect(gstinPlaceholder('27')).toBe('27ABCDE1234F1Z5');
    expect(gstinPlaceholder('07')).toBe('07ABCDE1234F1Z5');
  });

  it('falls back to the standard dummy number without a state', () => {
    expect(gstinPlaceholder('')).toBe('22AAAAA0000A1Z5');
    expect(gstinPlaceholder(null)).toBe('22AAAAA0000A1Z5');
    expect(gstinPlaceholder('Maharashtra')).toBe('22AAAAA0000A1Z5');
  });

  it('is always a well-formed GSTIN', () => {
    for (const code of ['27', '29', '', null])
      expect(GSTIN_PATTERN.test(gstinPlaceholder(code))).toBe(true);
  });
});

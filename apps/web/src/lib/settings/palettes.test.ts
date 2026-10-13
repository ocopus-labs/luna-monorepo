import { describe, expect, it } from 'vitest';
import { PALETTE_OPTIONS } from './palettes';

describe('palette options (Settings → Appearance, setup review)', () => {
  it('lists Luna first and marks it as the default; every other palette stays', () => {
    expect(PALETTE_OPTIONS.map((o) => o.value)).toEqual(['luna', 'ledger', 'graphite', 'stone']);
    expect(PALETTE_OPTIONS[0]).toMatchObject({ label: 'Luna' });
    expect(PALETTE_OPTIONS[0]?.description).toMatch(/Default$/);
    expect(PALETTE_OPTIONS.slice(1).some((o) => o.description.includes('Default'))).toBe(false);
  });
});

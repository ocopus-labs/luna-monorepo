import { deriveAccentTokens, STOREFRONT_PREVIEW_PLAN } from '@ocopus/domain';
import {
  accentMemoForTests,
  memoAccentTokens,
  publicStorefront,
  themeOnlyStorefront,
  trackerStorefront,
} from './storefront-projection';

describe('storefront projection (GC1)', () => {
  beforeEach(() => accentMemoForTests.clear());

  it('memoises the accent solve per (colour, base) and returns the same tokens', () => {
    const a = memoAccentTokens('#ffd400', 'luna');
    const b = memoAccentTokens('#ffd400', 'luna');
    expect(a).toBe(b);
    expect(a).toEqual(deriveAccentTokens('#ffd400', 'luna'));
    expect(memoAccentTokens('#ffd400', 'stone')).not.toBe(a);
    expect(accentMemoForTests.size()).toBe(2);
  });

  it('keeps at most 1,000 entries', () => {
    for (let i = 0; i < 1005; i++) {
      memoAccentTokens(`#${i.toString(16).padStart(6, '0')}`, 'luna');
    }
    expect(accentMemoForTests.size()).toBe(1000);
  });

  it('cuts the slice per payload: full, tracker (theme + social + languages), privacy (theme + languages)', () => {
    const business = {
      description: 'Bistro',
      settings: {
        storefront: { theme: { accent: '#1e3a8a' }, social: { x: '@bistro' } },
      },
    };
    const plan = STOREFRONT_PREVIEW_PLAN;
    expect(Object.keys(publicStorefront(business, 'online', plan))).toEqual([
      'theme',
      'cover',
      'announcement',
      'about',
      'contact',
      'showHours',
      'social',
      'links',
      'featured',
      'recommended',
      'quickActions',
      'poweredBy',
      'configured',
      'languages',
    ]);
    expect(Object.keys(trackerStorefront(business, plan))).toEqual([
      'theme',
      'social',
      'languages',
    ]);
    expect(Object.keys(themeOnlyStorefront(business, plan))).toEqual([
      'theme',
      'languages',
    ]);
    expect(themeOnlyStorefront(business, plan).theme.accent).not.toBeNull();
  });
});

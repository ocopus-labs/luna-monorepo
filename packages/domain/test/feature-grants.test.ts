import { describe, expect, it } from 'vitest';
import {
  FEATURE_GRANT_SOURCES,
  featureGranted,
  getAvailableFeatures,
  grantSlugTier,
  highestGrantedTier,
  isValidGrantSlug,
  planFeaturesForTier,
  tierGrantSlug,
  tierWithGrants,
} from '../src/feature-registry';
import { planAwareResult } from '../src/ui-capabilities';

/** Pricing v3 §2.2: per-business grants on top of the plan tier. */
describe('feature grants', () => {
  it('names the three sources', () => {
    expect([...FEATURE_GRANT_SOURCES]).toEqual(['grandfather', 'comp', 'addon']);
  });

  it('parses tier grant slugs and rejects anything else', () => {
    expect(tierGrantSlug('PRO')).toBe('tier:PRO');
    expect(grantSlugTier('tier:PRO')).toBe('PRO');
    expect(grantSlugTier('tier:pro')).toBeNull();
    expect(grantSlugTier('tier:PLATINUM')).toBeNull();
    expect(grantSlugTier('attendance')).toBeNull();
  });

  it('accepts registry slugs and paid tiers as grant slugs', () => {
    expect(isValidGrantSlug('attendance')).toBe(true);
    expect(isValidGrantSlug('tier:STARTER')).toBe(true);
    expect(isValidGrantSlug('tier:ENTERPRISE')).toBe(true);
    expect(isValidGrantSlug('tier:FREE')).toBe(false);
    expect(isValidGrantSlug('tier:attendance')).toBe(false);
    expect(isValidGrantSlug('no-such-feature')).toBe(false);
    expect(isValidGrantSlug('')).toBe(false);
  });

  it('a tier grant raises the tier and never lowers it', () => {
    expect(highestGrantedTier(['attendance', 'tier:GROWTH', 'tier:PRO'])).toBe('PRO');
    expect(highestGrantedTier(['attendance'])).toBeNull();
    expect(tierWithGrants('FREE', ['tier:PRO'])).toBe('PRO');
    expect(tierWithGrants('ENTERPRISE', ['tier:PRO'])).toBe('ENTERPRISE');
    expect(tierWithGrants('GROWTH', undefined)).toBe('GROWTH');
    expect(tierWithGrants('nonsense', [])).toBe('FREE');
  });

  it('a feature grant opens exactly that feature', () => {
    expect(featureGranted('FREE', 'attendance')).toBe(false);
    expect(featureGranted('FREE', 'attendance', [], ['attendance'])).toBe(true);
    expect(featureGranted('FREE', 'lan-hub', [], ['attendance'])).toBe(false);
    // Unknown slug stays false even when "granted".
    expect(featureGranted('FREE', 'no-such', [], ['no-such'])).toBe(false);
  });

  it('a tier:PRO grant opens every feature up to Pro, not Enterprise', () => {
    const grants = ['tier:PRO'];
    expect(featureGranted('FREE', 'lan-hub', [], grants)).toBe(true);
    expect(featureGranted('FREE', 'attendance', [], grants)).toBe(true);
    expect(featureGranted('FREE', 'white-label', [], grants)).toBe(true);
    expect(featureGranted('FREE', 'api', [], grants)).toBe(false);
    expect(featureGranted('FREE', 'franchise', [], grants)).toBe(false);
  });

  it('planFeaturesForTier and getAvailableFeatures honour grants', () => {
    expect(planFeaturesForTier('FREE', [], ['attendance']).attendance).toBe(true);
    expect(planFeaturesForTier('FREE', []).attendance).toBe(false);
    const free = getAvailableFeatures('FREE', 'restaurant').map((f) => f.slug);
    const comp = getAvailableFeatures('FREE', 'restaurant', ['tier:GROWTH']).map(
      (f) => f.slug,
    );
    expect(free).not.toContain('kds');
    expect(comp).toContain('kds');
    expect(getAvailableFeatures('FREE', 'restaurant', ['kds']).map((f) => f.slug)).toContain(
      'kds',
    );
  });

  it("a granted feature that's switched off reads as off, not as a plan wall", () => {
    const off = { allowed: false as const, reason: 'feature_disabled' as const, feature: 'kds' };
    expect(planAwareResult('FREE', off)).toMatchObject({ reason: 'plan' });
    expect(planAwareResult('FREE', off, ['kds'])).toMatchObject({ reason: 'feature_disabled' });
  });
});

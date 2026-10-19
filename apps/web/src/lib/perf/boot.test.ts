import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/platform', () => ({ IS_SPA: true }));
vi.mock('$app/navigation', () => ({ preloadCode: vi.fn(async () => undefined) }));

const { holdForBoot, predictLanding, takeFromBoot } = await import('./boot');

const business = { id: 'b1', name: 'Cafe', slug: 'cafe-one', type: 'cafe' };

describe('app cold start (APK cold start)', () => {
  it("predicts a shared device's business in its mode", () => {
    expect(predictLanding({ mode: 'counter', business }, null)).toBe('/cafe/cafe-one/pos');
    expect(predictLanding({ mode: 'kitchen', business }, null)).toBe(
      '/cafe/cafe-one/kitchen-display/orders',
    );
  });

  it("falls back to the personal profile's last business, and to nothing", () => {
    expect(predictLanding(null, { mode: 'captain', lastBusiness: business })).toBe(
      '/cafe/cafe-one/captain',
    );
    expect(predictLanding(null, { mode: null, lastBusiness: business })).toBeNull();
    expect(predictLanding(null, { mode: 'counter', lastBusiness: null })).toBeNull();
    expect(predictLanding({ mode: 'nope', business }, null)).toBeNull();
    expect(predictLanding(null, null)).toBeNull();
  });

  it('hands a held result to the next load once, and only for a few seconds', () => {
    holdForBoot('session', { user: 'a' }, 5_000, 1_000);
    expect(takeFromBoot('session', 2_000)).toEqual({ user: 'a' });
    expect(takeFromBoot('session', 2_000)).toBeUndefined();
    holdForBoot('session', { user: 'a' }, 5_000, 1_000);
    expect(takeFromBoot('session', 7_000)).toBeUndefined();
    expect(takeFromBoot('other', 1_000)).toBeUndefined();
  });
});

import { describe, expect, it, vi } from 'vitest';

const fetchOnboarding = vi.fn();
vi.mock('$lib/session/staff', () => ({ browserStaffClient: () => ({}) }));
vi.mock('$lib/analytics/gate', () => ({ track: vi.fn() }));
vi.mock('@ocopus/client-core', async (load) => ({
  ...(await load<typeof import('@ocopus/client-core')>()),
  fetchOnboarding: (...args: unknown[]) => fetchOnboarding(...args),
}));

const { Wizard } = await import('./wizard.svelte');

/** CQ-13 (A-22, V-28, A-11): the wizard's step list and catalog count. */
describe('Wizard steps (CQ-13)', () => {
  it('before a type is chosen: only the common steps, and no total claimed', () => {
    const w = new Wizard({ business: null, state: {} });
    expect(w.stepsKnown).toBe(false);
    expect(w.visible).toEqual(['essentials', 'features', 'payment', 'launch']);
  });

  it('the chosen type decides the steps: a shop never sees Tables', () => {
    const w = new Wizard({ business: null, state: {} });
    w.draftType = 'retail';
    expect(w.stepsKnown).toBe(true);
    expect(w.visible).toEqual(['essentials', 'features', 'catalog', 'payment', 'launch']);
    w.draftType = 'restaurant';
    expect(w.visible).toHaveLength(6);
  });

  it('a resumed wizard counts the catalog step done from the server count', async () => {
    const business = { id: 'b1', type: 'cafe', slug: 'brew', enabledFeatures: ['menu'] };
    const w = new Wizard({
      business: business as never,
      state: {
        currentStepId: 'payment',
        furthestStepId: 'payment',
        skippedStepIds: ['catalog'],
        selectedFeatures: ['menu'],
      },
      catalog: { items: 12, categories: 3 },
    });
    expect(w.steps.find((s) => s.id === 'catalog')).toMatchObject({
      state: 'done',
      summary: '12 items in 3 categories',
    });

    fetchOnboarding.mockResolvedValue({
      state: {},
      isComplete: false,
      catalog: { items: 15, categories: 4 },
    });
    expect(await w.refreshCatalog()).toBe(true);
    expect(w.catalog).toEqual({ items: 15, categories: 4 });
    fetchOnboarding.mockRejectedValue(new Error('offline'));
    expect(await w.refreshCatalog()).toBe(false);
    expect(w.catalog).toEqual({ items: 15, categories: 4 });
  });
});

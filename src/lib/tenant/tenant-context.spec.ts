import { TenantContext } from './tenant-context';

/**
 * The AsyncLocalStorage-backed tenant scope. These prove the context is
 * correctly bound, isolated between async chains, and that the cross-tenant
 * escape hatch fully disables scoping.
 */
describe('TenantContext', () => {
  it('exposes no restaurantId outside any scope', () => {
    expect(TenantContext.get()).toBeUndefined();
    expect(TenantContext.getRestaurantId()).toBeUndefined();
    expect(TenantContext.isCrossTenant()).toBe(false);
  });

  it('binds restaurantId for the duration of run()', () => {
    const seen = TenantContext.run({ restaurantId: 'r-1' }, () =>
      TenantContext.getRestaurantId(),
    );
    expect(seen).toBe('r-1');
    // Scope is popped afterwards.
    expect(TenantContext.getRestaurantId()).toBeUndefined();
  });

  it('propagates across await boundaries', async () => {
    const seen = await TenantContext.run(
      { restaurantId: 'r-async' },
      async () => {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 1));
        return TenantContext.getRestaurantId();
      },
    );
    expect(seen).toBe('r-async');
  });

  it('isolates concurrent scopes', async () => {
    const [a, b] = await Promise.all([
      TenantContext.run({ restaurantId: 'r-a' }, async () => {
        await new Promise((r) => setTimeout(r, 5));
        return TenantContext.getRestaurantId();
      }),
      TenantContext.run({ restaurantId: 'r-b' }, async () => {
        return TenantContext.getRestaurantId();
      }),
    ]);
    expect(a).toBe('r-a');
    expect(b).toBe('r-b');
  });

  it('runCrossTenant hides the restaurantId and flags the scope', () => {
    TenantContext.run({ restaurantId: 'r-1' }, () => {
      expect(TenantContext.getRestaurantId()).toBe('r-1');
      TenantContext.runCrossTenant(() => {
        // Inside the escape hatch scoping is disabled.
        expect(TenantContext.isCrossTenant()).toBe(true);
        expect(TenantContext.getRestaurantId()).toBeUndefined();
      });
      // Restored after the escape hatch closes.
      expect(TenantContext.getRestaurantId()).toBe('r-1');
    });
  });
});

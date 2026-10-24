import { TenantContext } from './tenant-context';

/**
 * The AsyncLocalStorage-backed tenant scope. These prove the context is
 * correctly bound, isolated between async chains, and that the cross-tenant
 * escape hatch fully disables scoping.
 */
describe('TenantContext', () => {
  it('exposes no restaurantId outside any scope', () => {
    expect(TenantContext.get()).toBeUndefined();
    expect(TenantContext.getBusinessId()).toBeUndefined();
    expect(TenantContext.isCrossTenant()).toBe(false);
  });

  it('binds restaurantId for the duration of run()', () => {
    const seen = TenantContext.run({ businessId: 'r-1' }, () =>
      TenantContext.getBusinessId(),
    );
    expect(seen).toBe('r-1');
    // Scope is popped afterwards.
    expect(TenantContext.getBusinessId()).toBeUndefined();
  });

  it('propagates across await boundaries', async () => {
    const seen = await TenantContext.run(
      { businessId: 'r-async' },
      async () => {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 1));
        return TenantContext.getBusinessId();
      },
    );
    expect(seen).toBe('r-async');
  });

  it('isolates concurrent scopes', async () => {
    const [a, b] = await Promise.all([
      TenantContext.run({ businessId: 'r-a' }, async () => {
        await new Promise((r) => setTimeout(r, 5));
        return TenantContext.getBusinessId();
      }),
      TenantContext.run({ businessId: 'r-b' }, async () => {
        return TenantContext.getBusinessId();
      }),
    ]);
    expect(a).toBe('r-a');
    expect(b).toBe('r-b');
  });

  it('runCrossTenant hides the restaurantId and flags the scope', () => {
    TenantContext.run({ businessId: 'r-1' }, () => {
      expect(TenantContext.getBusinessId()).toBe('r-1');
      TenantContext.runCrossTenant(() => {
        // Inside the escape hatch scoping is disabled.
        expect(TenantContext.isCrossTenant()).toBe(true);
        expect(TenantContext.getBusinessId()).toBeUndefined();
      });
      // Restored after the escape hatch closes.
      expect(TenantContext.getBusinessId()).toBe('r-1');
    });
  });
});

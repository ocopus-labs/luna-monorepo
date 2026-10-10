import { AsyncLocalStorage } from 'async_hooks';

/**
 * Per-request tenant context propagated via AsyncLocalStorage.
 *
 * The tenant middleware seeds `restaurantId` from the `business/:businessId`
 * route segment at the very start of the request, so every Prisma call made
 * while handling that request can be auto-scoped by the tenant extension —
 * defense-in-depth on top of the `restaurantId` filters services already pass
 * by convention.
 *
 * `crossTenant` marks a scope that is deliberately allowed to read/write across
 * tenants (platform admin, auth, franchise roll-ups, webhook processing). Inside
 * such a scope the tenant extension becomes a no-op. This is the ONLY sanctioned
 * escape hatch — it must be opened explicitly and audibly.
 */
export interface TenantStore {
  restaurantId?: string;
  crossTenant?: boolean;
  /**
   * Set by `ImpersonationGuard` on an allowed support-session write: the
   * admin acting. Tenant audit rows written during the request carry it in
   * `details.impersonatorId` (platform-admin brief §9).
   */
  impersonatorId?: string;
}

const storage = new AsyncLocalStorage<TenantStore>();

export const TenantContext = {
  /** Run `fn` with the given tenant store bound to the async context. */
  run<T>(store: TenantStore, fn: () => T): T {
    return storage.run(store, fn);
  },

  /** The active store, or undefined when running outside any tenant scope. */
  get(): TenantStore | undefined {
    return storage.getStore();
  },

  /** The active tenant's restaurantId, or undefined outside a tenant scope. */
  getRestaurantId(): string | undefined {
    const store = storage.getStore();
    return store?.crossTenant ? undefined : store?.restaurantId;
  },

  /** True when the current scope is an explicit cross-tenant escape hatch. */
  isCrossTenant(): boolean {
    return storage.getStore()?.crossTenant === true;
  },

  /**
   * Run `fn` in a scope where tenant scoping is disabled. Use ONLY for
   * legitimately cross-tenant work (platform admin, auth, franchise roll-ups,
   * webhook handlers). Nested inside a tenant scope this still fully disables
   * scoping for the duration of `fn`.
   */
  runCrossTenant<T>(fn: () => T): T {
    const current = storage.getStore() ?? {};
    return storage.run({ ...current, crossTenant: true }, fn);
  },
};

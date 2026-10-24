import type { DiscoveryService } from '@nestjs/core';

/**
 * ORD-2: Nest has no multi-providers, so a "multi-provider token" here is a
 * token several modules each provide once (`{ provide: TOKEN, useExisting:
 * Impl }`). This collects every instance provided under `token`, across all
 * modules of the running app, deduplicated (a `useExisting` alias and the
 * class it points at are one instance). Call it after the app's providers
 * are instantiated (`onApplicationBootstrap`, or lazily at request time).
 */
export function findPackProviders<T>(
  discovery: Pick<DiscoveryService, 'getProviders'>,
  token: symbol | string,
): T[] {
  const found = new Set<T>();
  for (const wrapper of discovery.getProviders()) {
    if (wrapper.token !== token) continue;
    const instance = wrapper.instance as T | undefined | null;
    if (instance) found.add(instance);
  }
  return [...found];
}

/**
 * A read port a pack registers under `token` (one provider expected), looked
 * up lazily so the consumer's module never imports the pack. Null while no
 * pack provides it (the pack isn't in this app).
 */
export function findPackPort<T>(
  discovery: Pick<DiscoveryService, 'getProviders'>,
  token: symbol | string,
): T | null {
  return findPackProviders<T>(discovery, token)[0] ?? null;
}

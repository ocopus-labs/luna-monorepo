import { persistentQuery, type PersistableQuery } from '@ocopus/client-core';
import type { QueryClient } from '@tanstack/svelte-query';
import { readCache } from './store';

/**
 * A class-A query definition that restores from and writes to this device's
 * read cache (read-layer-brief §4.2): pass the raw-DTO query (`fetch…Raw`)
 * and parse in `select`. Throws for a key that isn't class A.
 */
export function persisted<TRaw, TDef extends PersistableQuery<TRaw>>(
  def: TDef,
  queryClient: QueryClient,
) {
  return persistentQuery<TRaw, TDef>(def, { cache: readCache, queryClient });
}

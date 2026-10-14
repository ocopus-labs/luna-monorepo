import type { StorageAdapter } from './store';

/**
 * A {@link StorageAdapter} whose real adapter opens later (IndexedDB, or a
 * native store whose plugin chunk loads lazily). Every call waits for it,
 * so the read cache can be built synchronously at boot. `kind`, `durable`
 * and `atRest` report the memory defaults until the real adapter is known.
 */
export interface LazyAdapter extends StorageAdapter {
  /** The real adapter, once open. */
  readonly ready: Promise<StorageAdapter>;
}

export function lazyAdapter(open: Promise<StorageAdapter>): LazyAdapter {
  let real: StorageAdapter | null = null;
  const ready = open.then((a) => (real = a));
  const call =
    <K extends keyof StorageAdapter>(name: K) =>
    async (...args: unknown[]) => {
      const a = await ready;
      return (a[name] as (...x: unknown[]) => unknown).apply(a, args);
    };
  return {
    get kind() {
      return real?.kind ?? 'memory';
    },
    get durable() {
      return real?.durable ?? false;
    },
    get atRest() {
      return real?.atRest ?? 'none';
    },
    ready,
    open: call('open') as StorageAdapter['open'],
    close: call('close') as StorageAdapter['close'],
    get: call('get') as StorageAdapter['get'],
    getMany: call('getMany') as StorageAdapter['getMany'],
    set: call('set') as StorageAdapter['set'],
    setMany: call('setMany') as StorageAdapter['setMany'],
    delete: call('delete') as StorageAdapter['delete'],
    keys: call('keys') as StorageAdapter['keys'],
    clear: call('clear') as StorageAdapter['clear'],
    usage: call('usage') as StorageAdapter['usage'],
    quota: call('quota') as StorageAdapter['quota'],
    requestPersistence: call('requestPersistence') as StorageAdapter['requestPersistence'],
  };
}

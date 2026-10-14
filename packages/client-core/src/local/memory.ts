import {
  namespaceKey,
  selectorMatches,
  type Namespace,
  type NamespaceSelector,
  type StorageAdapter,
  type StoredEntry,
  type Usage,
} from './store';

/**
 * The in-memory adapter (read-layer-brief §4.1): Vitest, SSR, private-mode
 * fallback and impersonated sessions (nothing reaches the disk). Same
 * contract as the IndexedDB adapter, so the suite runs against both.
 */
export function createMemoryAdapter(): StorageAdapter {
  const spaces = new Map<string, Map<string, StoredEntry>>();
  const space = (ns: Namespace, create: boolean) => {
    const key = namespaceKey(ns);
    let s = spaces.get(key);
    if (!s && create) {
      s = new Map();
      spaces.set(key, s);
    }
    return s;
  };

  return {
    kind: 'memory',
    durable: false,
    atRest: 'none',
    async open() {},
    async close() {},
    async get(ns, key) {
      return space(ns, false)?.get(key);
    },
    async getMany(ns, keys) {
      const s = space(ns, false);
      return keys.map((k) => s?.get(k));
    },
    async set(ns, key, entry) {
      space(ns, true)!.set(key, entry);
    },
    async setMany(ns, entries) {
      const s = space(ns, true)!;
      for (const [k, e] of entries) s.set(k, e);
    },
    async delete(ns, key) {
      space(ns, false)?.delete(key);
    },
    async keys(ns, prefix = '') {
      return [...(space(ns, false)?.keys() ?? [])].filter((k) => k.startsWith(prefix)).sort();
    },
    async clear(selector: NamespaceSelector) {
      let entries = 0;
      for (const [key, s] of [...spaces]) {
        if (!selectorMatches(selector, key)) continue;
        entries += s.size;
        spaces.delete(key);
      }
      return { entries };
    },
    async usage(selector?: NamespaceSelector): Promise<Usage> {
      let bytes = 0;
      let entries = 0;
      for (const [key, s] of spaces) {
        if (selector && !selectorMatches(selector, key)) continue;
        for (const e of s.values()) {
          bytes += e.bytes;
          entries += 1;
        }
      }
      return { bytes, entries };
    },
    async quota() {
      return null;
    },
    async requestPersistence() {
      return false;
    },
  };
}

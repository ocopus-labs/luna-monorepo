import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { aesGcmCipher, generateValueKey, vaultCipherProvider } from '../src/local/cipher';
import { createIdbAdapter } from '../src/local/idb';
import { createMemoryAdapter } from '../src/local/memory';
import { READ_SCHEMA, type Namespace, type StorageAdapter } from '../src/local/store';
import { wipeUser } from '../src/local/wipe';
import {
  READ_LOCK_MAX_MS,
  READ_PRUNE_UNOPENED_MS,
  ReadCache,
  readCipher,
  type ReadCipherProvider,
} from '../src/read/cache';

const H = 3_600_000;
const D = 24 * H;
const decoder = new TextDecoder();

async function aesProvider(): Promise<ReadCipherProvider> {
  const key = await generateValueKey();
  return async () => aesGcmCipher(key, 'k1');
}

function clock(start = 1_000_000_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

async function ready(cache: ReadCache, user = 'u1', businesses = ['b1']) {
  await cache.setUser(user);
  for (const b of businesses) cache.openGate(b, 'staff');
}

const rcNs = (userId: string, businessId: string): Namespace => ({
  scope: 'business',
  userId,
  businessId,
  area: 'rc',
});

describe('ReadCache', () => {
  it('seals values with AES-GCM: nothing readable at rest, round-trips through the cache', async () => {
    const store = createMemoryAdapter();
    const cache = new ReadCache({ store, buster: 'v1', cipher: await aesProvider() });
    await ready(cache);
    expect(await cache.write('b1', 'menu', { items: [{ name: 'Paneer Tikka' }] }, H)).toBe(true);
    const raw = await store.get(rcNs('u1', 'b1'), 'menu');
    expect(raw!.codec).toBe('json+aesgcm');
    expect(decoder.decode(raw!.payload)).not.toContain('Paneer');
    expect(raw!.meta?.kid).toBe('k1');
    const hit = await cache.read<{ items: { name: string }[] }>('b1', 'menu');
    expect(hit!.value.items[0]!.name).toBe('Paneer Tikka');
  });

  it('binds a sealed value to its namespace and key (AAD): a copied row is dropped', async () => {
    const store = createMemoryAdapter();
    const cache = new ReadCache({ store, buster: 'v1', cipher: await aesProvider() });
    await ready(cache, 'u1', ['b1', 'b2']);
    await cache.write('b1', 'menu', { secret: 1 }, H);
    const row = await store.get(rcNs('u1', 'b1'), 'menu');
    await store.set(rcNs('u1', 'b2'), 'menu', row!);
    expect(await cache.read('b2', 'menu')).toBeUndefined();
    expect(await store.get(rcNs('u1', 'b2'), 'menu')).toBeUndefined();
    expect(cache.metrics.decryptFailures).toBe(1);
  });

  it('never trusts a plain row on a store that seals values', async () => {
    const store = createMemoryAdapter();
    const plain = new ReadCache({ store, buster: 'v1' });
    await ready(plain);
    await plain.write('b1', 'menu', { a: 1 }, H);
    const sealed = new ReadCache({ store, buster: 'v1', cipher: await aesProvider() });
    await ready(sealed);
    expect(await sealed.read('b1', 'menu')).toBeUndefined();
  });

  it('skips persisting when a cipher was expected but is unavailable', async () => {
    const store = createMemoryAdapter();
    const cache = new ReadCache({ store, buster: 'v1', cipher: async () => null });
    await ready(cache);
    expect(await cache.write('b1', 'menu', { a: 1 }, H)).toBe(false);
    expect((await store.usage({ userId: 'u1' })).entries).toBe(0);
  });

  it('drops entries from another buster, another schema or past maxAge', async () => {
    const store = createMemoryAdapter();
    const t = clock();
    const cache = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(cache);
    await cache.write('b1', 'a', 1, H);
    await cache.write('b1', 'b', 2, H);
    await cache.write('b1', 'c', 3, 10 * H);
    const e = await store.get(rcNs('u1', 'b1'), 'b');
    await store.set(rcNs('u1', 'b1'), 'b', { ...e!, schema: READ_SCHEMA + 1 });
    expect(await cache.read('b1', 'b')).toBeUndefined();
    t.advance(2 * H);
    expect(await cache.read('b1', 'c')).toBeDefined();
    t.advance(9 * H);
    expect(await cache.read('b1', 'c')).toBeUndefined();
    // A new data version (deploy that changed a class-A shape): stale.
    const next = new ReadCache({ store, buster: 'v2', now: t.now });
    await ready(next);
    expect(await next.read('b1', 'a')).toBeUndefined();
    expect(await store.get(rcNs('u1', 'b1'), 'a')).toBeUndefined();
  });

  it('the boot gate: nothing is read or written before the namespace is reconciled', async () => {
    const store = createMemoryAdapter();
    const cache = new ReadCache({ store, buster: 'v1', gateTimeoutMs: 30 });
    await cache.setUser('u1');
    // Gate never opened: a miss and a skipped write, after the timeout.
    expect(await cache.write('b1', 'menu', 1, H)).toBe(false);
    expect(await cache.read('b1', 'menu')).toBeUndefined();
    // A read waiting at the gate goes through once it opens.
    const pending = cache.read('b2', 'menu');
    // Closing a gate nobody opened yet must not strand the waiting read.
    cache.closeGate('b2');
    cache.openGate('b2', 'staff', true);
    expect(await pending).toBeUndefined();
    expect(await cache.write('b2', 'menu', 1, H)).toBe(true);
    // A failed reconcile keeps the namespace shut.
    cache.openGate('b3', 'staff', false);
    expect(await cache.write('b3', 'menu', 1, H)).toBe(false);
    // Shut again before a wipe or a role change: waits for the next open.
    cache.closeGate('b2');
    expect(cache.roleFor('b2')).toBeNull();
    expect(await cache.write('b2', 'menu', 2, H)).toBe(false);
    cache.openGate('b2', 'manager');
    expect(await cache.write('b2', 'menu', 2, H)).toBe(true);
  });

  it('a 401 locks: no reads until the same user is back; another user wipes it', async () => {
    const store = createMemoryAdapter();
    const t = clock();
    const cache = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(cache);
    await cache.write('b1', 'menu', { m: 1 }, D);
    await cache.lock();
    expect(cache.isLocked).toBe(true);
    expect(await cache.read('b1', 'menu')).toBeUndefined();
    // Same user signs back in (a new tab): the warm boot is back.
    const again = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(again);
    expect((await again.read('b1', 'menu'))?.value).toEqual({ m: 1 });
    // Locked again, then someone else signs in: the first user's data goes.
    await again.lock();
    const other = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(other, 'u2');
    expect((await store.usage({ userId: 'u1' })).entries).toBe(0);
  });

  it('a lock older than 24 h wipes even for the same user', async () => {
    const store = createMemoryAdapter();
    const t = clock();
    const cache = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(cache);
    await cache.write('b1', 'menu', 1, 72 * H);
    await cache.lock();
    t.advance(READ_LOCK_MAX_MS + 1);
    const later = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(later);
    expect(await later.read('b1', 'menu')).toBeUndefined();
  });

  it('quota pressure evicts the least recently opened other namespaces, never the current one', async () => {
    const inner = createMemoryAdapter();
    let full = true;
    const store: StorageAdapter = {
      ...inner,
      async set(ns, key, entry) {
        if (full && ns.area === 'rc' && ns.businessId === 'current') {
          const e = new Error('full');
          e.name = 'QuotaExceededError';
          throw e;
        }
        return inner.set(ns, key, entry);
      },
      async clear(sel) {
        const r = await inner.clear(sel);
        if ('businessId' in sel && sel.businessId === 'old') full = false;
        return r;
      },
    };
    const t = clock();
    const cache = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(cache, 'u1', ['old', 'recent']);
    await cache.write('old', 'menu', 1, 72 * H);
    t.advance(2 * H);
    cache.openGate('recent', 'staff');
    await new Promise((r) => setTimeout(r, 0));
    await cache.write('recent', 'menu', 1, 72 * H);
    t.advance(10 * 60_000);
    cache.openGate('current', 'staff');
    await new Promise((r) => setTimeout(r, 0));
    expect(await cache.write('current', 'menu', { big: true }, 72 * H)).toBe(true);
    expect(await inner.get(rcNs('u1', 'old'), 'menu')).toBeUndefined();
    // Opened within the last hour: treated as open in another tab, kept.
    expect(await inner.get(rcNs('u1', 'recent'), 'menu')).toBeDefined();
    expect(cache.metrics.quotaEvictions).toBe(1);
  });

  it('quota pressure with nothing to evict skips the write, never throws', async () => {
    const inner = createMemoryAdapter();
    const store: StorageAdapter = {
      ...inner,
      async set(ns, key, entry) {
        if (ns.area === 'rc') throw Object.assign(new Error('x'), { name: 'QuotaExceededError' });
        return inner.set(ns, key, entry);
      },
    };
    const cache = new ReadCache({ store, buster: 'v1' });
    await ready(cache);
    expect(await cache.write('b1', 'menu', 1, H)).toBe(false);
    expect(cache.metrics.quotaSkip).toBe(1);
  });

  it('prunes namespaces unopened for 30 days, and reports usage per business', async () => {
    const store = createMemoryAdapter();
    const t = clock();
    const cache = new ReadCache({ store, buster: 'v1', now: t.now });
    await ready(cache, 'u1', ['b1']);
    await new Promise((r) => setTimeout(r, 0));
    await cache.write('b1', 'menu', { x: 'y' }, 72 * H);
    t.advance(READ_PRUNE_UNOPENED_MS - D);
    cache.openGate('b2', 'staff');
    await new Promise((r) => setTimeout(r, 0));
    await cache.write('b2', 'menu', { x: 'y' }, 72 * H);
    const usage = await cache.usageByBusiness();
    expect(usage.map((u) => u.businessId)).toEqual(['b2', 'b1']);
    expect(usage[0]!.usage.entries).toBe(1);
    t.advance(2 * D);
    expect(await cache.prune()).toMatchObject({ namespaces: 1 });
    expect((await store.usage({ userId: 'u1', businessId: 'b1' })).entries).toBe(0);
    expect((await store.usage({ userId: 'u1', businessId: 'b2' })).entries).toBe(1);
  });

  it('"Clear saved data" for one business or everything', async () => {
    const store = createMemoryAdapter();
    const cache = new ReadCache({ store, buster: 'v1' });
    await ready(cache, 'u1', ['b1', 'b2']);
    await cache.write('b1', 'menu', 1, H);
    await cache.write('b2', 'menu', 1, H);
    expect(await cache.clear({ businessId: 'b1' })).toBe(1);
    expect(await cache.read('b2', 'menu')).toBeDefined();
    await cache.clear('all');
    expect(await cache.read('b2', 'menu')).toBeUndefined();
  });

  it('disabled (support session, admin) never writes', async () => {
    const store = createMemoryAdapter();
    const cache = new ReadCache({ store, buster: 'v1', disabled: true });
    await ready(cache);
    expect(await cache.write('b1', 'menu', 1, H)).toBe(false);
    expect(cache.enabled).toBe(false);
  });

  it('tells other tabs about writes, without the data', async () => {
    const posted: unknown[] = [];
    const cache = new ReadCache({
      store: createMemoryAdapter(),
      buster: 'v1',
      openChannel: () => ({ post: (n) => posted.push(n), close() {} }),
    });
    await ready(cache);
    await cache.write('b1', '["biz","b1","menu"]', { price: 100 }, H);
    expect(posted).toEqual([{ type: 'written', businessId: 'b1', key: '["biz","b1","menu"]' }]);
    expect(JSON.stringify(posted)).not.toContain('price');
  });
});

describe('crypto-shredding on IndexedDB', () => {
  beforeEach(() => {
    (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  });

  it('signing out deletes the user key: leftovers can no longer be read', async () => {
    const store = createIdbAdapter({ name: 'shred', storageManager: null });
    await store.open();
    const cache = new ReadCache({
      store,
      buster: 'v1',
      cipher: readCipher(vaultCipherProvider(store.keyVault)),
    });
    await ready(cache);
    await cache.write('b1', 'menu', { m: 1 }, H);
    const row = await store.get(rcNs('u1', 'b1'), 'menu');
    expect(await store.keyVault.get('u1')).toBeDefined();
    await wipeUser(store, 'u1');
    expect(await store.keyVault.get('u1')).toBeUndefined();
    // An interrupted wipe left the row behind: it is unreadable now.
    await store.set(rcNs('u1', 'b1'), 'menu', row!);
    cache.forgetUser('u1');
    expect(await cache.read('b1', 'menu')).toBeUndefined();
    await store.close();
  });

  it('the stored key is a non-extractable CryptoKey', async () => {
    const store = createIdbAdapter({ name: 'keys', storageManager: null });
    await store.open();
    const provider = vaultCipherProvider(store.keyVault);
    expect(await provider('u9')).not.toBeNull();
    const key = await store.keyVault.get('u9');
    expect(key!.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', key!)).rejects.toThrow();
    await store.close();
  });
});

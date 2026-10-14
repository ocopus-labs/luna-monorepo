import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '@ocopus/contract';
import { createIdbAdapter } from '../src/local/idb';
import { createMemoryAdapter } from '../src/local/memory';
import {
  READ_SCHEMA,
  entryAge,
  entryState,
  jsonEntry,
  namespaceKey,
  readJsonEntry,
  selectorMatches,
  type Namespace,
  type StorageAdapter,
} from '../src/local/store';
import {
  namespaceActionForError,
  openLocalStore,
  reconcileBusinessNamespace,
  wipeAllUsers,
  wipeBusiness,
  wipeUser,
} from '../src/local/wipe';

const BUSTER = 'b1';
const entry = (value: unknown, now = 1_000) =>
  jsonEntry(value, { buster: BUSTER, maxAgeMs: 60_000, now });

const nsA1: Namespace = { scope: 'business', userId: 'userA', businessId: 'biz1', area: 'rc' };
const nsA2: Namespace = { scope: 'business', userId: 'userA', businessId: 'biz2', area: 'rc' };
const nsAUser: Namespace = { scope: 'user', userId: 'userA', area: 'rc' };
const nsB1: Namespace = { scope: 'business', userId: 'userB', businessId: 'biz1', area: 'rc' };
const nsDevice: Namespace = { scope: 'device', area: 'img-index' };

describe('namespaces', () => {
  it('encodes ids so one user can never prefix-match another', () => {
    expect(namespaceKey(nsA1)).toBe('u/userA/b/biz1/@rc');
    expect(namespaceKey(nsDevice)).toBe('d/@img-index');
    const tricky: Namespace = { scope: 'user', userId: 'a/b', area: 'rc' };
    expect(namespaceKey(tricky)).toBe('u/a%2Fb/@rc');
    expect(selectorMatches({ userId: 'a' }, namespaceKey(tricky))).toBe(false);
    expect(selectorMatches({ userId: 'user' }, namespaceKey(nsA1))).toBe(false);
  });

  it('requires the ids its scope needs', () => {
    expect(() => namespaceKey({ scope: 'business', userId: 'u', area: 'rc' })).toThrow(
      /businessId/,
    );
    expect(() => namespaceKey({ scope: 'user', area: 'rc' })).toThrow(/userId/);
  });

  it('selectors', () => {
    const k = namespaceKey(nsA1);
    expect(selectorMatches({ all: true, keepDevice: true }, k)).toBe(true);
    expect(selectorMatches({ all: true, keepDevice: true }, namespaceKey(nsDevice))).toBe(false);
    expect(selectorMatches({ all: true, keepDevice: false }, namespaceKey(nsDevice))).toBe(true);
    expect(selectorMatches({ userId: 'userA', businessId: 'biz1' }, k)).toBe(true);
    expect(selectorMatches({ userId: 'userA', businessId: 'biz2' }, k)).toBe(false);
    expect(selectorMatches({ userId: 'userA', businessId: 'biz1', area: 'meta' }, k)).toBe(false);
    expect(selectorMatches({ userId: 'userA', area: 'rc' }, k)).toBe(true);
  });
});

describe('envelope', () => {
  it('round-trips JSON and records schema, buster and expiry', () => {
    const e = entry({ a: 1, list: ['x'] });
    expect(e).toMatchObject({
      schema: READ_SCHEMA,
      buster: BUSTER,
      writtenAt: 1_000,
      expiresAt: 61_000,
    });
    expect(readJsonEntry(e)).toEqual({ a: 1, list: ['x'] });
    expect(e.bytes).toBe(e.payload.byteLength);
  });

  it('expired, other buster and other schema are never fresh', () => {
    const e = entry('x');
    expect(entryState(e, BUSTER, 30_000)).toBe('fresh');
    expect(entryState(e, BUSTER, 61_000)).toBe('expired');
    expect(entryState(e, 'b2', 30_000)).toBe('stale-buster');
    expect(entryState({ ...e, schema: READ_SCHEMA + 1 }, BUSTER, 30_000)).toBe('stale-schema');
  });

  it('a bad clock gives an unknown age, never a longer life', () => {
    const e = entry('x', 1_000_000);
    expect(entryAge(e, 1_030_000)).toBe(30_000);
    expect(entryAge(e, 999_000)).toBeNull(); // clock jumped back
    expect(entryAge(e, 1_000_000 + 60_000 * 11)).toBeNull(); // absurdly old
    expect(entryState(e, BUSTER, 999_000)).toBe('fresh');
  });

  it('a corrupt payload reads as undefined', () => {
    const e = { ...entry('x'), payload: new Uint8Array([0xff, 0x00]) };
    expect(readJsonEntry(e)).toBeUndefined();
  });
});

/** The same contract for every adapter (brief §10.4; READ-09 adds the SQLite ones). */
function contract(
  name: string,
  make: () => Promise<StorageAdapter>,
  teardown?: () => Promise<void>,
) {
  describe(`StorageAdapter contract: ${name}`, () => {
    let store: StorageAdapter;
    beforeEach(async () => {
      store = await make();
    });
    afterEach(async () => {
      await store.close();
      await teardown?.();
    });

    it('get / set / delete / keys', async () => {
      await store.set(nsA1, 'menu', entry({ v: 1 }));
      await store.set(nsA1, 'tables', entry({ v: 2 }));
      expect(readJsonEntry(await (store.get(nsA1, 'menu') as never))).toEqual({ v: 1 });
      expect(await store.get(nsA2, 'menu')).toBeUndefined();
      expect(await store.keys(nsA1)).toEqual(['menu', 'tables']);
      expect(await store.keys(nsA1, 'me')).toEqual(['menu']);
      await store.delete(nsA1, 'menu');
      expect(await store.get(nsA1, 'menu')).toBeUndefined();
    });

    it('setMany / getMany keep order and misses', async () => {
      await store.setMany(nsA1, [
        ['a', entry(1)],
        ['b', entry(2)],
      ]);
      const got = await store.getMany(nsA1, ['b', 'missing', 'a']);
      expect(got.map((e) => (e ? readJsonEntry(e) : undefined))).toEqual([2, undefined, 1]);
    });

    it('wipes one business, one user, or everyone but the device', async () => {
      for (const ns of [nsA1, nsA2, nsAUser, nsB1, nsDevice]) await store.set(ns, 'k', entry(1));
      expect(await wipeBusiness(store, 'userA', 'biz1')).toEqual({ entries: 1 });
      expect(await store.get(nsA1, 'k')).toBeUndefined();
      expect(await store.get(nsA2, 'k')).toBeDefined();
      expect(await store.get(nsB1, 'k')).toBeDefined();

      expect(await wipeUser(store, 'userA')).toEqual({ entries: 2 });
      expect(await store.get(nsA2, 'k')).toBeUndefined();
      expect(await store.get(nsAUser, 'k')).toBeUndefined();
      expect(await store.get(nsB1, 'k')).toBeDefined();

      expect(await wipeAllUsers(store)).toEqual({ entries: 1 });
      expect(await store.get(nsB1, 'k')).toBeUndefined();
      expect(await store.get(nsDevice, 'k')).toBeDefined();
    });

    it('usage per selector', async () => {
      await store.set(nsA1, 'a', entry('xx'));
      await store.set(nsB1, 'a', entry('xxxx'));
      const all = await store.usage();
      const a = await store.usage({ userId: 'userA' });
      expect(all.entries).toBe(2);
      expect(a.entries).toBe(1);
      expect(a.bytes).toBe(entry('xx').bytes);
    });

    it('reconciles a namespace with its owner: a role change wipes it first', async () => {
      await store.set(nsA1, 'menu', entry(1));
      const owner = { role: 'staff', capabilityHash: 'h1' };
      expect(await reconcileBusinessNamespace(store, 'userA', 'biz1', owner)).toBe('created');
      expect(await reconcileBusinessNamespace(store, 'userA', 'biz1', owner)).toBe('kept');
      expect(await store.get(nsA1, 'menu')).toBeDefined();
      expect(
        await reconcileBusinessNamespace(store, 'userA', 'biz1', {
          role: 'manager',
          capabilityHash: 'h1',
        }),
      ).toBe('wiped');
      expect(await store.get(nsA1, 'menu')).toBeUndefined();
      await store.set(nsA1, 'menu', entry(1));
      expect(
        await reconcileBusinessNamespace(store, 'userA', 'biz1', {
          role: 'manager',
          capabilityHash: 'h2',
        }),
      ).toBe('wiped');
      expect(await store.get(nsA1, 'menu')).toBeUndefined();
    });
  });
}

contract('memory', async () => createMemoryAdapter());

let dbCounter = 0;
contract(
  'idb (fake-indexeddb)',
  async () => {
    const a = createIdbAdapter({ name: `ocopus-local-test-${++dbCounter}`, storageManager: null });
    await a.open();
    return a;
  },
  async () => {
    // A fresh factory per test keeps databases from leaking between cases.
    (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
  },
);

describe('idb adapter specifics', () => {
  it('an envelope upgrade drops the read-cache rows instead of migrating (A1)', async () => {
    (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
    const v1 = createIdbAdapter({ name: 'ocopus-upgrade', version: 1, storageManager: null });
    await v1.open();
    await v1.set(nsA1, 'menu', entry(1));
    expect((await v1.usage()).entries).toBe(1);
    await v1.close();
    const v2 = createIdbAdapter({ name: 'ocopus-upgrade', version: 2, storageManager: null });
    await v2.open();
    expect((await v2.usage()).entries).toBe(0);
    await v2.set(nsA1, 'menu', entry(2));
    expect(readJsonEntry((await v2.get(nsA1, 'menu'))!)).toBe(2);
    await v2.close();
  });

  it('reports quota and asks for persistence through the storage manager', async () => {
    const store = createIdbAdapter({
      name: 'ocopus-quota',
      storageManager: {
        estimate: async () => ({ usage: 10, quota: 100 }),
        persisted: async () => false,
        persist: async () => true,
      },
    });
    await store.open();
    expect(await store.quota()).toEqual({ usage: 10, quota: 100, persisted: false });
    expect(await store.requestPersistence()).toBe(true);
    await store.close();
  });

  it('openLocalStore falls back to memory without IndexedDB, or when asked', async () => {
    const memoryOnly = await openLocalStore({ memoryOnly: true });
    expect(memoryOnly.store.kind).toBe('memory');
    expect(memoryOnly.degraded).toBe(false);
    const idb = await openLocalStore({ name: 'ocopus-open' });
    expect(idb.store.kind).toBe('idb');
    await idb.store.close();
    const saved = globalThis.indexedDB;
    // @ts-expect-error simulate a runtime without IndexedDB (SSR, blocked)
    delete globalThis.indexedDB;
    try {
      const none = await openLocalStore();
      expect(none.store.kind).toBe('memory');
      expect(none.degraded).toBe(true);
    } finally {
      (globalThis as { indexedDB: IDBFactory }).indexedDB = saved;
    }
  });
});

describe('namespace action for a failed request (§9.2)', () => {
  it('403 and blocked businesses wipe; 401 locks; others do nothing', () => {
    expect(
      namespaceActionForError(new ApiError({ status: 403, message: 'x', code: 'FORBIDDEN' })),
    ).toBe('wipe');
    expect(
      namespaceActionForError(
        new ApiError({ status: 410, message: 'x', code: 'BUSINESS_DELETED' }),
      ),
    ).toBe('wipe');
    expect(namespaceActionForError(new ApiError({ status: 401, message: 'x' }))).toBe('lock');
    expect(namespaceActionForError(new ApiError({ status: 500, message: 'x' }))).toBeNull();
    expect(namespaceActionForError(new Error('x'))).toBeNull();
  });
});

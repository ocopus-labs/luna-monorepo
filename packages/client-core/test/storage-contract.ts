import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jsonEntry, readJsonEntry, type Namespace, type StorageAdapter } from '../src/local/store';
import {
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

/** The same contract for every adapter (brief §10.4; READ-09 adds the SQLite ones). */
export function contract(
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

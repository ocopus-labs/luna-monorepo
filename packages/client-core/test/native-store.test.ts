import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  STORE_MIGRATIONS,
  STORE_STATEMENTS,
  createNativeSqlAdapter,
  type BridgeValue,
  type NativeStoreBridge,
  type StatementId,
} from '../src/local/native-sql';
import { jsonEntry, readJsonEntry, type Namespace } from '../src/local/store';
import { contract } from './storage-contract';

/**
 * OFF-01 / READ-09 conformance: the StorageAdapter contract run against the
 * native adapter over the exact allow-listed SQL the Rust and Kotlin stores
 * compile in (`local-store/statements.json`), executed here by Node's SQLite
 * the way those bridges execute it (typed params, base64 blobs, an atomic
 * batch). The natives' own tests cover their halves (keys, SQLCipher).
 */
function nodeBridge(): NativeStoreBridge & { calls: StatementId[] } {
  let db: DatabaseSync | null = null;
  const calls: StatementId[] = [];
  const bind = (id: StatementId, params: readonly BridgeValue[]) => {
    const def = STORE_STATEMENTS[id];
    if (!def) throw new Error('STORE_BAD_CALL');
    if (params.length !== def.params.length) throw new Error('STORE_BAD_CALL');
    return params.map((v, i) =>
      v !== null && def.params[i] === 'blob' ? Buffer.from(String(v), 'base64') : v,
    );
  };
  const exec = (id: StatementId, params: readonly BridgeValue[]): BridgeValue[][] => {
    calls.push(id);
    const def = STORE_STATEMENTS[id];
    const stmt = db!.prepare(def.sql);
    const args = bind(id, params) as (string | number | null | Buffer)[];
    if (def.columns.length === 0) {
      stmt.run(...args);
      return [];
    }
    stmt.setReturnArrays(true);
    return (stmt.all(...args) as unknown as unknown[][]).map((row) =>
      row.map((v, i) =>
        v === null || v === undefined
          ? null
          : def.columns[i] === 'blob'
            ? Buffer.from(v as Uint8Array).toString('base64')
            : (v as string | number),
      ),
    );
  };
  return {
    calls,
    async open() {
      if (db) return;
      db = new DatabaseSync(':memory:');
      for (const m of STORE_MIGRATIONS) db.exec(m);
    },
    async run(id, params) {
      return exec(id, params);
    },
    async batch(steps) {
      db!.exec('BEGIN');
      try {
        for (const s of steps) exec(s.id, s.params);
        db!.exec('COMMIT');
      } catch (e) {
        db!.exec('ROLLBACK');
        throw e;
      }
    },
    async close() {
      db?.close();
      db = null;
    },
  };
}

contract('native sqlite (allow-listed statements)', async () => {
  const a = createNativeSqlAdapter(nodeBridge(), { kind: 'tauri-sqlite' });
  await a.open();
  return a;
});

describe('native adapter specifics', () => {
  const ns: Namespace = { scope: 'business', userId: 'u1', businessId: 'b1', area: 'rc' };

  it('round-trips binary payloads and meta through base64', async () => {
    const a = createNativeSqlAdapter(nodeBridge(), { kind: 'capacitor-sqlite' });
    await a.open();
    const e = jsonEntry(
      { menu: ['Paneer'] },
      { buster: 'x', maxAgeMs: 1000, now: 5, meta: { revision: 9 } },
    );
    const sealed = {
      ...e,
      codec: 'json+aesgcm' as const,
      payload: new Uint8Array([0, 255, 1, 128]),
    };
    await a.set(ns, 'menu', e);
    await a.set(ns, 'sealed', sealed);
    const got = await a.get(ns, 'menu');
    expect(readJsonEntry(got!)).toEqual({ menu: ['Paneer'] });
    expect(got!.meta).toEqual({ revision: 9 });
    expect(Array.from((await a.get(ns, 'sealed'))!.payload)).toEqual([0, 255, 1, 128]);
    expect(a.durable).toBe(true);
    expect(a.atRest).toBe('sqlcipher');
    expect(await a.quota()).toMatchObject({ persisted: true });
  });

  it('a failed batch writes nothing (setMany is atomic)', async () => {
    const bridge = nodeBridge();
    const a = createNativeSqlAdapter(bridge, { kind: 'tauri-sqlite' });
    await a.open();
    const good = jsonEntry(1, { buster: 'x', maxAgeMs: 1000, now: 1 });
    const bad = { ...good, payload: null as unknown as Uint8Array };
    await expect(
      a.setMany(ns, [
        ['a', good],
        ['b', bad],
      ]),
    ).rejects.toThrow();
    expect(await a.get(ns, 'a')).toBeUndefined();
  });

  it('only allow-listed statement ids ever cross the bridge', async () => {
    const bridge = nodeBridge();
    const a = createNativeSqlAdapter(bridge, { kind: 'tauri-sqlite' });
    await a.open();
    await a.set(ns, 'k', jsonEntry(1, { buster: 'x', maxAgeMs: 1000 }));
    await a.keys(ns);
    await a.usage();
    await a.clear({ userId: 'u1' });
    const allowed = new Set(Object.keys(STORE_STATEMENTS));
    expect(bridge.calls.length).toBeGreaterThan(0);
    for (const id of bridge.calls) expect(allowed.has(id)).toBe(true);
  });

  it('the Capacitor plugin ships the same allow-list (byte for byte)', () => {
    const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
    expect(read('../../capacitor-store/android/src/main/assets/ocopus-store/statements.json')).toBe(
      read('../local-store/statements.json'),
    );
  });

  it('every statement is plain parameterised SQL over the kv table', () => {
    for (const [id, def] of Object.entries(STORE_STATEMENTS)) {
      expect(def.sql, id).toMatch(/\bkv\b/);
      expect(def.sql, id).not.toMatch(/;\s*\S/); // one statement each
      const placeholders = new Set(def.sql.match(/\?\d+/g) ?? []);
      expect(placeholders.size, id).toBe(def.params.length);
    }
  });
});

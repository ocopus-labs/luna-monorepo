import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  STORE_MIGRATIONS,
  STORE_STATEMENTS,
  createNativeSqlAdapter,
  type BridgeValue,
  type StatementId,
} from '../src/local/native-sql';
import { nodeBridge } from './node-bridge';
import { jsonEntry, readJsonEntry, type Namespace } from '../src/local/store';
import { contract } from './storage-contract';

/**
 * OFF-01 / READ-09 conformance: the StorageAdapter contract run against the
 * native adapter over the exact allow-listed SQL the Rust and Kotlin stores
 * compile in (`local-store/statements.json`), executed here by Node's SQLite
 * the way those bridges execute it (typed params, base64 blobs, an atomic
 * batch; `./node-bridge`). The natives' own tests cover their halves (keys,
 * SQLCipher) and replay the shared suite `local-store/conformance.json`.
 */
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

  it('every statement is plain parameterised SQL over the store tables', () => {
    const tables =
      /\b(kv|outbox|device_seq|orders_local|local_refs|hub_replica|hub_meta|hub_outbox|hub_link|hub_state|hub_labels)\b/;
    for (const [id, def] of Object.entries(STORE_STATEMENTS)) {
      expect(def.sql, id).toMatch(tables);
      expect(def.sql, id).not.toMatch(/\b(ATTACH|PRAGMA|DROP|ALTER|CREATE)\b/i);
      expect(def.sql, id).not.toMatch(/;\s*\S/); // one statement each
      // Each placeholder once (the Rust test counts `?`), numbered 1..n.
      const placeholders = def.sql.match(/\?\d+/g) ?? [];
      expect(placeholders.length, id).toBe(def.params.length);
      expect(new Set(placeholders).size, id).toBe(def.params.length);
    }
  });
});

// ── The shared statement suite (OFF-03b) ─────────────────────────────────

interface ConformanceStep {
  run?: StatementId;
  batch?: { id: StatementId; params: BridgeValue[] }[];
  params?: BridgeValue[];
  rows?: BridgeValue[][];
  error?: boolean;
}
const suite = JSON.parse(
  readFileSync(fileURLToPath(new URL('../local-store/conformance.json', import.meta.url)), 'utf8'),
) as { cases: { name: string; steps: ConformanceStep[] }[] };

describe('shared statement suite (local-store/conformance.json)', () => {
  it('covers every statement in the allow-list', () => {
    const used = new Set<string>();
    for (const c of suite.cases) {
      for (const st of c.steps) {
        if (st.run) used.add(st.run);
        for (const b of st.batch ?? []) used.add(b.id);
      }
    }
    for (const id of Object.keys(STORE_STATEMENTS)) expect(used, id).toContain(id);
  });

  for (const c of suite.cases) {
    it(c.name, async () => {
      const bridge = nodeBridge();
      await bridge.open();
      for (const [i, st] of c.steps.entries()) {
        const where = `${c.name} step ${i}`;
        if (st.batch) {
          const run = bridge.batch(st.batch);
          if (st.error) await expect(run, where).rejects.toThrow();
          else await expect(run, where).resolves.toBeUndefined();
          continue;
        }
        const run = (async () => bridge.run(st.run!, st.params ?? []))();
        if (st.error) await expect(run, where).rejects.toThrow();
        else expect(await run, where).toEqual(st.rows);
      }
      await bridge.close();
    });
  }

  it('migrates a v1 database (kv only) to v2 and keeps its rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ocopus-store-'));
    const path = join(dir, 'local.db');
    const v1 = new DatabaseSync(path);
    v1.exec(STORE_MIGRATIONS[0]!);
    v1.exec('PRAGMA user_version = 1');
    v1.exec("INSERT INTO kv VALUES ('ns', 'k', 1, 'b', 1, 2, 'json', 1, x'78', NULL)");
    v1.close();
    const bridge = nodeBridge(path);
    await bridge.open();
    expect(await bridge.run('kv.keys', ['ns'])).toEqual([['k']]);
    expect(await bridge.run('outbox.counts', ['b1', 'd1'])).toEqual([]);
    await bridge.close();
    const db = new DatabaseSync(path);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => (r as { name: string }).name);
    expect(tables).toEqual([
      'device_seq',
      'hub_labels',
      'hub_link',
      'hub_meta',
      'hub_outbox',
      'hub_replica',
      'hub_state',
      'kv',
      'local_refs',
      'orders_local',
      'outbox',
    ]);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      STORE_MIGRATIONS.length,
    );
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

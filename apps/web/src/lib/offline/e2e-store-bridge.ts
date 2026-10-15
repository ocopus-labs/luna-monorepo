import initSqlJs, { type Database } from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import {
  STORE_MIGRATIONS,
  STORE_STATEMENTS,
  type BridgeValue,
  type NativeStoreBridge,
  type StatementId,
} from '@ocopus/client-core';

/**
 * A TEST DOUBLE of the native store bridge, for the Playwright suite only
 * (compiled in when the SPA is built with `VITE_E2E_PIN_BRIDGE=1`; normal
 * builds never import this file). It runs the exact allow-listed SQL the
 * Windows (`ocopus-store`) and Android (`@ocopus/capacitor-store`) stores
 * compile in, on sql.js, the way those bridges do: typed parameters, base64
 * blobs, migrations by `user_version`, one transaction per `batch`. It is
 * NOT encrypted and lives in localStorage (one tab = one "app process";
 * the database survives a reload like the app's file does). The real
 * stores are covered by `cargo test`, the JVM tests and the Tauri WebDriver
 * run.
 */

const KEY = 'ocopus:e2e-store-bridge';
let db: Database | null = null;

function toB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
function fromB64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function persist(): void {
  if (!db) return;
  try {
    localStorage.setItem(KEY, toB64(db.export()));
  } catch {
    // Quota: the next write tries again.
  }
}

function bind(id: StatementId, params: readonly BridgeValue[]) {
  const def = STORE_STATEMENTS[id];
  if (!def || params.length !== def.params.length) throw new Error('STORE_BAD_CALL');
  return params.map((v, i) => {
    if (v === null) return null;
    switch (def.params[i]) {
      case 'text':
        if (typeof v !== 'string') throw new Error('STORE_BAD_CALL');
        return v;
      case 'int':
        if (typeof v !== 'number' || !Number.isInteger(v)) throw new Error('STORE_BAD_CALL');
        return v;
      default:
        if (typeof v !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(v) || v.length % 4 !== 0) {
          throw new Error('STORE_BAD_CALL');
        }
        return fromB64(v);
    }
  });
}

function exec(id: StatementId, params: readonly BridgeValue[]): BridgeValue[][] {
  if (!db) throw new Error('STORE_UNAVAILABLE');
  const def = STORE_STATEMENTS[id];
  const args = bind(id, params);
  const stmt = db.prepare(def.sql);
  try {
    stmt.bind(args as never);
    const rows: BridgeValue[][] = [];
    while (stmt.step()) {
      if (def.columns.length === 0) continue;
      rows.push(
        stmt
          .get()
          .map((v, i) =>
            v === null || v === undefined
              ? null
              : def.columns[i] === 'blob'
                ? toB64(v as Uint8Array)
                : (v as string | number),
          ),
      );
    }
    return rows;
  } finally {
    stmt.free();
  }
}

export function e2eStoreBridge(): NativeStoreBridge {
  return {
    async open() {
      if (db) return;
      const SQL = await initSqlJs({ locateFile: () => wasmUrl });
      const saved = localStorage.getItem(KEY);
      db = saved ? new SQL.Database(fromB64(saved)) : new SQL.Database();
      const have = Number(db.exec('PRAGMA user_version')[0]?.values[0]?.[0] ?? 0);
      if (have < STORE_MIGRATIONS.length) {
        db.exec('BEGIN');
        for (const m of STORE_MIGRATIONS.slice(have)) db.exec(m);
        db.exec(`PRAGMA user_version = ${STORE_MIGRATIONS.length}`);
        db.exec('COMMIT');
        persist();
      }
    },
    async run(id, params) {
      const rows = exec(id, params);
      if (STORE_STATEMENTS[id].columns.length === 0) persist();
      return rows;
    },
    async batch(steps) {
      if (!db) throw new Error('STORE_UNAVAILABLE');
      for (const s of steps) {
        const def = STORE_STATEMENTS[s.id];
        if (!def || def.columns.length) throw new Error('STORE_BAD_CALL');
        bind(s.id, s.params);
      }
      db.exec('BEGIN');
      try {
        for (const s of steps) exec(s.id, s.params);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      persist();
    },
    async close() {
      persist();
      db?.close();
      db = null;
    },
  };
}

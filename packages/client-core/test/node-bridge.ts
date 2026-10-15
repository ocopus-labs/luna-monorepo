import { DatabaseSync } from 'node:sqlite';
import {
  STORE_MIGRATIONS,
  STORE_STATEMENTS,
  type BridgeValue,
  type NativeStoreBridge,
  type StatementId,
} from '../src/local/native-sql';

/**
 * A native store bridge over Node's SQLite, executing the exact allow-listed
 * SQL the Rust and Kotlin stores compile in (`local-store/statements.json`)
 * the way those bridges do: typed params validated (known id, exact arity,
 * text a string, int an integer, blob strict base64), base64 blobs, migrations
 * by `PRAGMA user_version`, a `batch` that is one transaction and refuses
 * reads. The natives' own tests cover their halves (keys, SQLCipher).
 *
 * `path` keeps the database across `close()`/`open()` (an app restart);
 * `failNext` makes the next N statements throw (a crash mid-write).
 */
export interface NodeBridge extends NativeStoreBridge {
  readonly calls: StatementId[];
  /** Throw from the Nth statement executed from now (1 = the next one). */
  failAt(n: number): void;
}

export function nodeBridge(path = ':memory:', shared?: { db: DatabaseSync | null }): NodeBridge {
  const holder = shared ?? { db: null as DatabaseSync | null };
  const calls: StatementId[] = [];
  let failIn = 0;
  const bind = (id: StatementId, params: readonly BridgeValue[]) => {
    const def = STORE_STATEMENTS[id];
    if (!def) throw new Error('STORE_BAD_CALL');
    if (params.length !== def.params.length) throw new Error('STORE_BAD_CALL');
    return params.map((v, i) => {
      if (v === null) return v;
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
          return Buffer.from(v, 'base64');
      }
    });
  };
  const db = () => {
    if (!holder.db) throw new Error('STORE_UNAVAILABLE');
    return holder.db;
  };
  const exec = (id: StatementId, params: readonly BridgeValue[]): BridgeValue[][] => {
    if (failIn > 0 && --failIn === 0) throw new Error('STORE_FAILED (injected)');
    calls.push(id);
    const def = STORE_STATEMENTS[id];
    const args = bind(id, params) as (string | number | null | Buffer)[];
    const stmt = db().prepare(def.sql);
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
            : typeof v === 'bigint'
              ? Number(v)
              : (v as string | number),
      ),
    );
  };
  return {
    calls,
    failAt(n) {
      failIn = n;
    },
    async open() {
      if (holder.db) return;
      const d = new DatabaseSync(path);
      const have = Number(
        (d.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      );
      if (have < STORE_MIGRATIONS.length) {
        d.exec('BEGIN');
        for (const m of STORE_MIGRATIONS.slice(have)) d.exec(m);
        d.exec(`PRAGMA user_version = ${STORE_MIGRATIONS.length}`);
        d.exec('COMMIT');
      }
      holder.db = d;
    },
    async run(id, params) {
      return exec(id, params);
    },
    async batch(steps) {
      for (const st of steps) {
        const def = STORE_STATEMENTS[st.id];
        if (!def || def.columns.length) throw new Error('STORE_BAD_CALL');
        bind(st.id, st.params);
      }
      db().exec('BEGIN');
      try {
        for (const s of steps) exec(s.id, s.params);
        db().exec('COMMIT');
      } catch (e) {
        db().exec('ROLLBACK');
        throw e;
      }
    },
    async close() {
      holder.db?.close();
      holder.db = null;
    },
  };
}

import statements from '../../local-store/statements.json' with { type: 'json' };
import {
  namespaceKey,
  selectorMatches,
  type NamespaceSelector,
  type StorageAdapter,
  type StoredEntry,
  type Usage,
} from './store';

/**
 * The SQLite adapters of the native shells (OFF-01 / READ-09, read-layer-brief
 * §4.7): Tauri's `ocopus-store` (Rust, SQLCipher, key in Windows Credential
 * Manager) and Capacitor's `@ocopus/capacitor-store` (Kotlin, SQLCipher, key
 * wrapped by the Android Keystore). Both run only the named statements in
 * `local-store/statements.json`; the webview sends an id and parameters,
 * never SQL (no generic `execute` an XSS could reach).
 *
 * Everything above the bridge is shared here: selectors, usage and wipes are
 * computed in TypeScript from `kv.namespaces`, so the natives stay ~5 methods
 * and behave exactly like the memory and IndexedDB adapters (one contract
 * suite runs against all of them).
 */

export type StatementId = keyof typeof statements.statements;
export type SqlType = 'text' | 'int' | 'blob';
/** A parameter or column value over the bridge: blobs travel as base64. */
export type BridgeValue = string | number | null;

export interface StatementDef {
  readonly sql: string;
  readonly params: readonly SqlType[];
  readonly columns: readonly SqlType[];
}

export const STORE_STATEMENTS = statements.statements as Record<StatementId, StatementDef>;
export const STORE_MIGRATIONS: readonly string[] = statements.migrations;
export const STORE_STATEMENTS_VERSION: number = statements.version;

export interface BridgeStep {
  readonly id: StatementId;
  readonly params: readonly BridgeValue[];
}

/** What a native store exposes to the webview. */
export interface NativeStoreBridge {
  /** Open (create, key, migrate) the database. Idempotent. */
  open(): Promise<void>;
  /** Run one allow-listed statement; rows come back as positional arrays. */
  run(id: StatementId, params: readonly BridgeValue[]): Promise<BridgeValue[][]>;
  /** Run several allow-listed statements in one transaction (all or nothing). */
  batch(steps: readonly BridgeStep[]): Promise<void>;
  close(): Promise<void>;
}

// ── base64 (no Buffer in the browser) ─────────────────────────────────────

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ── Row mapping ───────────────────────────────────────────────────────────

const putParams = (ns: string, key: string, e: StoredEntry): BridgeValue[] => [
  ns,
  key,
  e.schema,
  e.buster,
  e.writtenAt,
  e.expiresAt,
  e.codec,
  e.bytes,
  bytesToBase64(e.payload),
  e.meta ? JSON.stringify(e.meta) : null,
];

function toEntry(row: BridgeValue[]): StoredEntry | undefined {
  const [schema, buster, writtenAt, expiresAt, codec, bytes, payload, meta] = row;
  if (typeof payload !== 'string') return undefined;
  let parsedMeta: Record<string, string | number> | undefined;
  if (typeof meta === 'string') {
    try {
      parsedMeta = JSON.parse(meta) as Record<string, string | number>;
    } catch {
      parsedMeta = undefined;
    }
  }
  return {
    schema: Number(schema),
    buster: String(buster),
    writtenAt: Number(writtenAt),
    expiresAt: Number(expiresAt),
    codec: codec === 'json+aesgcm' ? 'json+aesgcm' : 'json',
    bytes: Number(bytes),
    payload: base64ToBytes(payload),
    ...(parsedMeta ? { meta: parsedMeta } : {}),
  };
}

export interface NativeSqlAdapterOptions {
  readonly kind: 'tauri-sqlite' | 'capacitor-sqlite';
}

/** A {@link StorageAdapter} over a native store bridge. */
export function createNativeSqlAdapter(
  bridge: NativeStoreBridge,
  opts: NativeSqlAdapterOptions,
): StorageAdapter {
  let opened: Promise<void> | null = null;
  const ready = () => {
    if (!opened) throw new Error('Local store is not open');
    return opened;
  };

  const namespaces = async () => {
    await ready();
    const rows = await bridge.run('kv.namespaces', []);
    return rows.map(([ns, count, bytes]) => ({
      ns: String(ns),
      entries: Number(count),
      bytes: Number(bytes),
    }));
  };

  const adapter: StorageAdapter = {
    kind: opts.kind,
    durable: true,
    atRest: 'sqlcipher',

    async open() {
      opened ??= bridge.open().catch((e: unknown) => {
        opened = null;
        throw e;
      });
      await opened;
    },

    async close() {
      if (!opened) return;
      opened = null;
      await bridge.close();
    },

    async get(ns, key) {
      await ready();
      const rows = await bridge.run('kv.get', [namespaceKey(ns), key]);
      return rows[0] ? toEntry(rows[0]) : undefined;
    },

    async getMany(ns, keys) {
      await ready();
      const nsKey = namespaceKey(ns);
      const out: (StoredEntry | undefined)[] = [];
      for (const k of keys) {
        const rows = await bridge.run('kv.get', [nsKey, k]);
        out.push(rows[0] ? toEntry(rows[0]) : undefined);
      }
      return out;
    },

    async set(ns, key, entry) {
      await ready();
      await bridge.run('kv.put', putParams(namespaceKey(ns), key, entry));
    },

    async setMany(ns, entries) {
      await ready();
      const nsKey = namespaceKey(ns);
      await bridge.batch(
        entries.map(([k, e]) => ({ id: 'kv.put', params: putParams(nsKey, k, e) })),
      );
    },

    async delete(ns, key) {
      await ready();
      await bridge.run('kv.del', [namespaceKey(ns), key]);
    },

    async keys(ns, prefix = '') {
      await ready();
      const rows = await bridge.run('kv.keys', [namespaceKey(ns)]);
      return rows
        .map(([k]) => String(k))
        .filter((k) => k.startsWith(prefix))
        .sort();
    },

    async clear(selector: NamespaceSelector) {
      const hit = (await namespaces()).filter((n) => selectorMatches(selector, n.ns));
      if (hit.length) {
        await bridge.batch(hit.map((n) => ({ id: 'kv.clear_ns', params: [n.ns] })));
      }
      return { entries: hit.reduce((sum, n) => sum + n.entries, 0) };
    },

    async usage(selector?: NamespaceSelector): Promise<Usage> {
      let bytes = 0;
      let entries = 0;
      for (const n of await namespaces()) {
        if (selector && !selectorMatches(selector, n.ns)) continue;
        bytes += n.bytes;
        entries += n.entries;
      }
      return { bytes, entries };
    },

    async quota() {
      // The app's own SQLCipher file: no browser quota, never evicted by it.
      const { bytes } = await adapter.usage();
      return { usage: bytes, quota: 0, persisted: true };
    },

    async requestPersistence() {
      return true;
    },
  };
  return adapter;
}

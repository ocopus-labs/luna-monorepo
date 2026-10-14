/**
 * The device-local store (read-layer-brief §4.5, shared with OFF-01): one
 * namespaced KV interface with an IndexedDB adapter on the web/PWA, a memory
 * adapter for tests, SSR and impersonation, and (later, READ-09) SQLite
 * adapters in the Tauri and Capacitor shells. Everything written here is a
 * disposable read cache (A1): losing it only means downloading again.
 *
 * Framework-free; the web picks the adapter at runtime (`openLocalStore`).
 */

/** Envelope schema. A bump drops the `rc` area instead of migrating it (§4.5). */
export const READ_SCHEMA = 1;

export type Scope = 'device' | 'user' | 'business';

/** Areas of a namespace: read cache, namespace metadata, image reference index. */
export type Area = 'rc' | 'meta' | 'img-index' | (string & {});

export interface Namespace {
  readonly scope: Scope;
  /** Required for `user` and `business`. */
  readonly userId?: string;
  /** Required for `business`. */
  readonly businessId?: string;
  readonly area: Area;
}

export interface StoredEntry {
  /** {@link READ_SCHEMA} at write. */
  readonly schema: number;
  /** The read-cache buster at write (the build's data version, D-R4). */
  readonly buster: string;
  /** Server-adjusted epoch ms (§5.4). */
  readonly writtenAt: number;
  /** `writtenAt + maxAge`. Past it, the entry is deleted on read. */
  readonly expiresAt: number;
  readonly codec: 'json' | 'json+aesgcm';
  /** Payload length, for usage accounting. */
  readonly bytes: number;
  /** Encoded (and maybe encrypted) value. */
  readonly payload: Uint8Array;
  /** e.g. `{ revision, role }`. Never PII. */
  readonly meta?: Readonly<Record<string, string | number>>;
}

export interface Usage {
  readonly bytes: number;
  readonly entries: number;
}

/** What `clear` and `usage` act on. */
export type NamespaceSelector =
  /** Everything; `keepDevice` spares the device scope (sign-out, impersonation). */
  | { readonly all: true; readonly keepDevice: boolean }
  /** All of one user, one user+business, or one area of either. */
  | { readonly userId: string; readonly businessId?: string; readonly area?: Area };

export interface StorageAdapter {
  readonly kind: 'idb' | 'tauri-sqlite' | 'capacitor-sqlite' | 'memory';
  /** False for IndexedDB: the browser may evict it (A2). */
  readonly durable: boolean;
  readonly atRest: 'none' | 'webcrypto-values' | 'sqlcipher';

  open(): Promise<void>;
  close(): Promise<void>;

  get(ns: Namespace, key: string): Promise<StoredEntry | undefined>;
  getMany(ns: Namespace, keys: readonly string[]): Promise<(StoredEntry | undefined)[]>;
  set(ns: Namespace, key: string, entry: StoredEntry): Promise<void>;
  /** Atomic: all or nothing. */
  setMany(ns: Namespace, entries: readonly (readonly [string, StoredEntry])[]): Promise<void>;
  delete(ns: Namespace, key: string): Promise<void>;
  keys(ns: Namespace, prefix?: string): Promise<string[]>;

  clear(selector: NamespaceSelector): Promise<{ entries: number }>;
  usage(selector?: NamespaceSelector): Promise<Usage>;

  /** Quota and persistence (web); native returns `{ persisted: true }`-style data or null. */
  quota(): Promise<{ usage: number; quota: number; persisted: boolean } | null>;
  requestPersistence(): Promise<boolean>;
}

// ── Namespace keys ────────────────────────────────────────────────────────

const seg = (v: string) => encodeURIComponent(v);

function need(value: string | undefined, what: string, scope: Scope): string {
  if (!value) throw new Error(`A ${scope} namespace needs a ${what}`);
  return value;
}

/**
 * The scope part of a namespace (`d/`, `u/<user>/`, `u/<user>/b/<biz>/`).
 * Ids are URI-encoded, so `/` never appears inside a segment and a prefix
 * match on `u/<user>/` can't reach another user whose id merely starts the
 * same way.
 */
export function scopePrefix(ns: Pick<Namespace, 'scope' | 'userId' | 'businessId'>): string {
  if (ns.scope === 'device') return 'd/';
  const user = `u/${seg(need(ns.userId, 'userId', ns.scope))}/`;
  if (ns.scope === 'user') return user;
  return `${user}b/${seg(need(ns.businessId, 'businessId', ns.scope))}/`;
}

/** The storage key of a whole namespace: scope prefix + area. */
export function namespaceKey(ns: Namespace): string {
  return `${scopePrefix(ns)}@${seg(ns.area)}`;
}

/** Whether a stored namespace key falls under a selector. */
export function selectorMatches(selector: NamespaceSelector, nsKey: string): boolean {
  if ('all' in selector) return selector.keepDevice ? !nsKey.startsWith('d/') : true;
  const user = `u/${seg(selector.userId)}/`;
  if (!nsKey.startsWith(user)) return false;
  const rest = nsKey.slice(user.length);
  if (selector.businessId !== undefined) {
    const biz = `b/${seg(selector.businessId)}/`;
    if (!rest.startsWith(biz)) return false;
    return selector.area === undefined || rest.slice(biz.length) === `@${seg(selector.area)}`;
  }
  if (selector.area === undefined) return true;
  // A user-level area selector also matches that area in every business.
  return rest.endsWith(`@${seg(selector.area)}`);
}

// ── Envelope helpers ──────────────────────────────────────────────────────

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface EnvelopeInput {
  readonly buster: string;
  readonly maxAgeMs: number;
  /** Server-adjusted now (§5.4); defaults to the device clock. */
  readonly now?: number;
  readonly meta?: Readonly<Record<string, string | number>>;
}

/** A JSON value wrapped in a {@link StoredEntry} (unencrypted codec). */
export function jsonEntry(value: unknown, input: EnvelopeInput): StoredEntry {
  const payload = encoder.encode(JSON.stringify(value));
  const writtenAt = input.now ?? Date.now();
  return {
    schema: READ_SCHEMA,
    buster: input.buster,
    writtenAt,
    expiresAt: writtenAt + input.maxAgeMs,
    codec: 'json',
    bytes: payload.byteLength,
    payload,
    ...(input.meta ? { meta: input.meta } : {}),
  };
}

export type EntryState = 'fresh' | 'expired' | 'stale-schema' | 'stale-buster';

/**
 * Whether an entry may be shown: same schema, same buster, not past
 * `expiresAt`. A bad clock never extends an entry's life (§5.4).
 */
export function entryState(
  entry: StoredEntry,
  buster: string,
  now: number = Date.now(),
): EntryState {
  if (entry.schema !== READ_SCHEMA) return 'stale-schema';
  if (entry.buster !== buster) return 'stale-buster';
  if (now >= entry.expiresAt) return 'expired';
  return 'fresh';
}

/**
 * The entry's age in ms, or `null` when the clock makes it meaningless: a
 * negative age (the device clock jumped back) or one more than 10× the
 * entry's life. The UI then says "saved earlier" instead of a time (§5.4).
 */
export function entryAge(entry: StoredEntry, now: number = Date.now()): number | null {
  const age = now - entry.writtenAt;
  const life = Math.max(1, entry.expiresAt - entry.writtenAt);
  if (age < 0 || age > life * 10) return null;
  return age;
}

/** Decode a JSON-codec entry; `undefined` for another codec or a corrupt payload. */
export function readJsonEntry<T>(entry: StoredEntry): T | undefined {
  if (entry.codec !== 'json') return undefined;
  try {
    return JSON.parse(decoder.decode(entry.payload)) as T;
  } catch {
    return undefined;
  }
}

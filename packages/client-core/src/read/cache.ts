import type { Cipher, CipherProvider } from '../local/cipher';
import {
  READ_SCHEMA,
  entryAge,
  entryState,
  jsonEntry,
  namespaceKey,
  readJsonEntry,
  type Namespace,
  type NamespaceSelector,
  type StorageAdapter,
  type StoredEntry,
  type Usage,
} from '../local/store';

/**
 * The read cache (read-layer-brief §4.5): the layer between TanStack Query's
 * class-A queries and a {@link StorageAdapter}. It owns
 *
 * - the codec: JSON → UTF-8 → AES-GCM with AAD = namespace ‖ key ‖ buster on
 *   the web (per-user non-extractable key), plain JSON on SQLCipher stores;
 * - validation on read: schema, buster and `maxAge`; anything stale or
 *   undecryptable is deleted and reads as a miss;
 * - the boot gate: nothing is read from or written to a business namespace
 *   until the shell has reconciled it with the caller's role and capability
 *   set (§9.2), so a demoted user can never see their old role's copy;
 * - the 401 lock: persisted data is not read again until the same user signs
 *   back in, and is wiped after 24 h locked (§9.2, D-R8);
 * - space: no caps (D-R14). Per-namespace usage for Settings › This device,
 *   the quota-pressure path (evict the least recently opened unreferenced
 *   namespaces, retry, else skip), pruning of namespaces unopened for 30 days
 *   and of stale envelopes, an eviction sentinel;
 * - change notices to other tabs (`ReadChannel`, §5.6), carrying no data.
 *
 * Never throws into the UI: a failed read is a miss, a failed write is
 * skipped. The cache is a cache (A1).
 */

const M = 60_000;
const H = 60 * M;
const D = 24 * H;

/** How long a 401-locked user's data is kept for them (D-R8). */
export const READ_LOCK_MAX_MS = 24 * H;
/** Namespaces not opened on this device for this long are pruned (D-R14). */
export const READ_PRUNE_UNOPENED_MS = 30 * D;
/** A namespace opened this recently is treated as open in some tab (never evicted). */
export const READ_RECENTLY_OPEN_MS = 1 * H;
/** How long a read or write waits for the boot gate before giving up (a miss / skip). */
export const READ_GATE_TIMEOUT_MS = 4_000;

/** Device-scope bookkeeping: ids and times only, never PII. */
const DEVICE_META: Namespace = { scope: 'device', area: 'meta' };
const DIRECTORY_KEY = 'directory';
const LOCK_KEY = 'lock';
const SENTINEL_KEY = 'sentinel';
const META_BUSTER = 'rc-meta-v1';
const META_MAX_AGE = 10 * 365 * D;

export interface ReadEntryMeta {
  readonly [k: string]: string | number;
}

export interface ReadHit<T> {
  readonly value: T;
  /** Server-adjusted epoch ms the entry was written at. */
  readonly writtenAt: number;
  /** ms, or null when the device clock makes it meaningless ("saved earlier"). */
  readonly age: number | null;
  readonly meta: ReadEntryMeta;
}

/** Notices between tabs of one user (BroadcastChannel `ocopus-rc:<userId>`). */
export type ReadNotice =
  | { readonly type: 'written'; readonly businessId: string; readonly key: string }
  | { readonly type: 'wipe'; readonly selector: NamespaceSelector }
  | { readonly type: 'signout' };

export interface ReadChannel {
  post(notice: ReadNotice): void;
  close(): void;
}

/** Counters for the brief's §10.3 metrics (kept in memory; shipped by READ-06). */
export interface ReadMetrics {
  restoreHit: number;
  restoreMiss: number;
  writes: number;
  quotaSkip: number;
  quotaEvictions: number;
  decryptFailures: number;
  staleDrops: number;
  evicted: number;
}

export interface ReadCacheOptions {
  readonly store: StorageAdapter;
  /** The build's data version (D-R4): `READ_CACHE_VERSION`. */
  readonly buster: string;
  /**
   * The value cipher per user. It resolves to a {@link Cipher} (web: AES-GCM
   * under the user's key), `'none'` (the store encrypts at rest itself:
   * SQLCipher, or the memory store), or `null` (a cipher was expected but
   * isn't available: nothing is persisted). Default: `'none'`.
   */
  readonly cipher?: ReadCipherProvider;
  /** Persistence off for this session (impersonation, `/admin`, §4.4). */
  readonly disabled?: boolean;
  readonly now?: () => number;
  /** Opens the per-user channel to other tabs; null where there is none. */
  readonly openChannel?: (userId: string, onNotice: (n: ReadNotice) => void) => ReadChannel | null;
  /** Web Locks around GC/prune/eviction so two tabs don't evict at once (§5.6). */
  readonly withLock?: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  readonly gateTimeoutMs?: number;
}

export type ReadCipherProvider = ((userId: string) => Promise<Cipher | 'none' | null>) & {
  /** Drop cached ciphers after a wipe deleted the key(s). */
  forget?: (userId?: string) => void;
};

/** A {@link CipherProvider} as a read-cache provider (a missing cipher → skip). */
export function readCipher(
  provider: CipherProvider & { forget?: (u?: string) => void },
): ReadCipherProvider {
  const p = ((userId: string) => provider(userId)) as ReadCipherProvider;
  p.forget = (u?: string) => provider.forget?.(u);
  return p;
}

type Directory = Record<string, number>;

const dirKey = (userId: string, businessId: string) =>
  `${encodeURIComponent(userId)}|${encodeURIComponent(businessId)}`;
const parseDirKey = (k: string): { userId: string; businessId: string } | null => {
  const [u, b] = k.split('|');
  if (!u || !b) return null;
  return { userId: decodeURIComponent(u), businessId: decodeURIComponent(b) };
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function isQuotaError(error: unknown): boolean {
  const e = error as { name?: unknown; message?: unknown; inner?: { name?: unknown } } | null;
  if (!e) return false;
  if (e.name === 'QuotaExceededError') return true;
  if (e.inner?.name === 'QuotaExceededError') return true;
  // Native stores report a full disk as SQLITE_FULL.
  return typeof e.message === 'string' && /quota|SQLITE_FULL|disk is full/i.test(e.message);
}

interface Gate {
  promise: Promise<boolean>;
  resolve: (ok: boolean) => void;
  settled: boolean;
}

export class ReadCache {
  readonly store: StorageAdapter;
  readonly buster: string;
  readonly metrics: ReadMetrics = {
    restoreHit: 0,
    restoreMiss: 0,
    writes: 0,
    quotaSkip: 0,
    quotaEvictions: 0,
    decryptFailures: 0,
    staleDrops: 0,
    evicted: 0,
  };

  private readonly opts: ReadCacheOptions;
  private userId: string | null = null;
  private locked = false;
  /** Bound for a cold offline start (READ-08): no unlock, no pruning. */
  private offline = false;
  private disabled: boolean;
  private skewMs = 0;
  private channel: ReadChannel | null = null;
  private readonly gates = new Map<string, Gate>();
  private readonly owners = new Map<string, string>();
  private readonly noticeListeners = new Set<(n: ReadNotice) => void>();
  private readonly writeListeners = new Set<(businessId: string) => void>();

  constructor(opts: ReadCacheOptions) {
    this.opts = opts;
    this.store = opts.store;
    this.buster = opts.buster;
    this.disabled = opts.disabled === true;
  }

  // ── Session ───────────────────────────────────────────────────────────

  /** Server time − device time (§5.4), from sync-state. */
  setSkew(ms: number): void {
    if (Number.isFinite(ms)) this.skewMs = ms;
  }

  now(): number {
    return (this.opts.now ?? Date.now)() + this.skewMs;
  }

  get enabled(): boolean {
    return !this.disabled && this.userId !== null && !this.locked;
  }

  get currentUser(): string | null {
    return this.userId;
  }

  get isLocked(): boolean {
    return this.locked;
  }

  /** Persistence off for the rest of this session (impersonation started). */
  disable(): void {
    this.disabled = true;
  }

  /**
   * The signed-in user (or null). A user whose data was 401-locked gets it
   * back; one locked for more than 24 h, or a lock left by another user,
   * wipes that user's data first. Also prunes namespaces unopened for 30
   * days and checks the eviction sentinel. Never throws.
   */
  async setUser(userId: string | null, opts: { offline?: boolean } = {}): Promise<void> {
    if (userId === this.userId && !this.locked && this.offline === (opts.offline === true)) return;
    this.channel?.close();
    this.channel = null;
    this.gates.clear();
    this.owners.clear();
    this.userId = userId;
    this.locked = false;
    this.offline = opts.offline === true;
    if (!userId) return;
    try {
      const lock = await this.readMeta<{ userId: string; lockedAt: number }>(LOCK_KEY);
      if (lock) {
        const expired = this.now() - lock.lockedAt > READ_LOCK_MAX_MS;
        if (lock.userId !== userId || expired) {
          await this.store.clear({ userId: lock.userId });
          (this.opts.cipher as { forget?: (u: string) => void } | undefined)?.forget?.(lock.userId);
          await this.store.delete(DEVICE_META, LOCK_KEY);
        } else if (this.offline) {
          // A 401-locked user starting offline (READ-08): nobody proved the
          // session again, so the data stays locked until they sign in.
          this.locked = true;
        } else {
          await this.store.delete(DEVICE_META, LOCK_KEY);
        }
      }
      await this.checkSentinel();
    } catch {
      // A bookkeeping failure never blocks the session.
    }
    this.channel = this.opts.openChannel?.(userId, (n) => this.receive(n)) ?? null;
    // Offline nothing can be downloaded again: keep what is there.
    if (!this.offline) void this.prune().catch(() => undefined);
  }

  /** Bound for a cold offline start (READ-08). */
  get isOffline(): boolean {
    return this.offline;
  }

  /**
   * A 401 (§9.2): stop reading persisted data until the same user signs in
   * again; wipe it after 24 h or when someone else signs in.
   */
  async lock(): Promise<void> {
    const userId = this.userId;
    this.locked = true;
    if (!userId) return;
    try {
      await this.writeMeta(LOCK_KEY, { userId, lockedAt: this.now() });
    } catch {
      // Nothing to lock if the store is gone.
    }
  }

  // ── Boot gate (§9.2) ─────────────────────────────────────────────────

  private gate(businessId: string): Gate {
    let g = this.gates.get(businessId);
    if (!g) {
      let resolve!: (ok: boolean) => void;
      const promise = new Promise<boolean>((r) => (resolve = r));
      g = { promise, resolve, settled: false };
      this.gates.set(businessId, g);
    }
    return g;
  }

  /**
   * The shell reconciled this business namespace with the caller's role and
   * capability set (wiping it if they moved): reads and writes may go ahead.
   * `ok: false` keeps the namespace shut for this session (reconcile failed).
   */
  openGate(businessId: string, role: string, ok = true): void {
    const g = this.gate(businessId);
    this.owners.set(businessId, role);
    if (!g.settled) {
      g.settled = true;
      g.resolve(ok);
    } else if (!ok) {
      this.gates.delete(businessId);
    }
    if (ok) void this.touch(businessId);
  }

  /**
   * Shut a business namespace again (before a wipe, or before reconciling a
   * new role): reads and writes wait for the next `openGate`.
   */
  closeGate(businessId: string): void {
    // A gate nobody opened yet is already shut; replacing it would strand
    // the reads already waiting on it.
    if (!this.gates.get(businessId)?.settled) return;
    this.gates.delete(businessId);
    this.owners.delete(businessId);
  }

  /** The role the namespace was reconciled for (the projection's `menuForRole`). */
  roleFor(businessId: string): string | null {
    return this.owners.get(businessId) ?? null;
  }

  private async waitGate(businessId: string): Promise<boolean> {
    const g = this.gate(businessId);
    if (g.settled) return g.promise;
    const timeout = this.opts.gateTimeoutMs ?? READ_GATE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ok = await Promise.race([
      g.promise,
      new Promise<boolean>((r) => {
        timer = setTimeout(() => r(false), timeout);
      }),
    ]);
    clearTimeout(timer);
    return ok;
  }

  // ── Namespaces and codec ─────────────────────────────────────────────

  private ns(businessId: string): Namespace {
    return { scope: 'business', userId: this.userId!, businessId, area: 'rc' };
  }

  private aad(ns: Namespace, key: string): Uint8Array {
    return encoder.encode(`${namespaceKey(ns)}\n${key}\n${this.buster}`);
  }

  private async cipherFor(userId: string): Promise<Cipher | null | 'none'> {
    if (!this.opts.cipher) return 'none';
    try {
      return await this.opts.cipher(userId);
    } catch {
      return null;
    }
  }

  private async encode(
    ns: Namespace,
    key: string,
    value: unknown,
    maxAgeMs: number,
    meta: ReadEntryMeta | undefined,
  ): Promise<StoredEntry | null> {
    const cipher = await this.cipherFor(ns.userId!);
    if (cipher === null) return null;
    const writtenAt = this.now();
    if (cipher === 'none') {
      return jsonEntry(value, { buster: this.buster, maxAgeMs, now: writtenAt, meta });
    }
    const plain = encoder.encode(JSON.stringify(value));
    const payload = await cipher.encrypt(plain, this.aad(ns, key));
    return {
      schema: READ_SCHEMA,
      buster: this.buster,
      writtenAt,
      expiresAt: writtenAt + maxAgeMs,
      codec: 'json+aesgcm',
      bytes: payload.byteLength,
      payload,
      meta: { ...(meta ?? {}), kid: cipher.id },
    };
  }

  private async decode<T>(ns: Namespace, key: string, entry: StoredEntry): Promise<T | undefined> {
    const cipher = await this.cipherFor(ns.userId!);
    if (entry.codec === 'json') {
      // A store that seals values never trusts a plain row.
      return cipher === 'none' ? readJsonEntry<T>(entry) : undefined;
    }
    if (!cipher || cipher === 'none') return undefined;
    try {
      const plain = await cipher.decrypt(entry.payload, this.aad(ns, key));
      return JSON.parse(decoder.decode(plain)) as T;
    } catch {
      this.metrics.decryptFailures += 1;
      return undefined;
    }
  }

  // ── Read / write ─────────────────────────────────────────────────────

  /** A class-A entry for the signed-in user, or undefined (miss, stale, locked, shut). */
  async read<T>(businessId: string, key: string): Promise<ReadHit<T> | undefined> {
    if (!this.enabled) return undefined;
    const userId = this.userId;
    if (!(await this.waitGate(businessId)) || this.userId !== userId || !this.enabled) {
      return undefined;
    }
    const ns = this.ns(businessId);
    try {
      const entry = await this.store.get(ns, key);
      if (!entry) {
        this.metrics.restoreMiss += 1;
        return undefined;
      }
      const now = this.now();
      if (entryState(entry, this.buster, now) !== 'fresh') {
        this.metrics.staleDrops += 1;
        await this.store.delete(ns, key);
        return undefined;
      }
      const value = await this.decode<T>(ns, key, entry);
      if (value === undefined) {
        await this.store.delete(ns, key);
        return undefined;
      }
      this.metrics.restoreHit += 1;
      return {
        value,
        writtenAt: entry.writtenAt,
        age: entryAge(entry, now),
        meta: entry.meta ?? {},
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Persist a class-A value (already projected by the caller). Returns
   * whether it was written; a full store runs the quota-pressure path.
   */
  async write(
    businessId: string,
    key: string,
    value: unknown,
    maxAgeMs: number,
    meta?: ReadEntryMeta,
    /**
     * OFF-04b: decided once the gate is open, on the role the namespace was
     * reconciled for (owner figures persist only for MANAGER+).
     */
    allowRole?: (role: string | null) => boolean,
  ): Promise<boolean> {
    // A cold offline start only reads: nothing it shows came from the server
    // this session, so nothing may be written back as fresh (READ-08).
    if (!this.enabled || this.offline) return false;
    const userId = this.userId;
    if (!(await this.waitGate(businessId)) || this.userId !== userId || !this.enabled) {
      return false;
    }
    if (allowRole && !allowRole(this.roleFor(businessId))) return false;
    const ns = this.ns(businessId);
    let entry: StoredEntry | null;
    try {
      entry = await this.encode(ns, key, value, maxAgeMs, meta);
    } catch {
      return false;
    }
    if (!entry) return false;
    const ok = await this.putWithPressure(ns, key, entry, businessId);
    if (ok) {
      this.metrics.writes += 1;
      this.channel?.post({ type: 'written', businessId, key });
      for (const l of this.writeListeners) l(businessId);
    }
    return ok;
  }

  // ── User scope (READ-08 session projection, brief §6.3, §9.1) ────────

  private userNs(): Namespace {
    return { scope: 'user', userId: this.userId!, area: 'rc' };
  }

  /**
   * A user-scope entry of the signed-in user (no business gate: it is what
   * decides whether any business may be read offline). Undefined when
   * missing, stale, locked or disabled.
   */
  async readUser<T>(key: string): Promise<ReadHit<T> | undefined> {
    if (!this.enabled) return undefined;
    const ns = this.userNs();
    try {
      const entry = await this.store.get(ns, key);
      if (!entry) return undefined;
      const now = this.now();
      if (entryState(entry, this.buster, now) !== 'fresh') {
        await this.store.delete(ns, key);
        return undefined;
      }
      const value = await this.decode<T>(ns, key, entry);
      if (value === undefined) {
        await this.store.delete(ns, key);
        return undefined;
      }
      return { value, writtenAt: entry.writtenAt, age: entryAge(entry, now), meta: entry.meta ?? {} };
    } catch {
      return undefined;
    }
  }

  /** Write a user-scope entry (already projected). Never while bound offline. */
  async writeUser(key: string, value: unknown, maxAgeMs: number): Promise<boolean> {
    if (!this.enabled || this.offline || maxAgeMs <= 0) return false;
    const ns = this.userNs();
    let entry: StoredEntry | null;
    try {
      entry = await this.encode(ns, key, value, maxAgeMs, undefined);
    } catch {
      return false;
    }
    if (!entry) return false;
    return this.putWithPressure(ns, key, entry, '');
  }

  async removeUser(key: string): Promise<void> {
    if (!this.userId) return;
    try {
      await this.store.delete(this.userNs(), key);
    } catch {
      // Already gone.
    }
  }

  async remove(businessId: string, key: string): Promise<void> {
    if (!this.userId) return;
    try {
      await this.store.delete(this.ns(businessId), key);
    } catch {
      // Already gone.
    }
  }

  private async putWithPressure(
    ns: Namespace,
    key: string,
    entry: StoredEntry,
    businessId: string,
  ): Promise<boolean> {
    try {
      await this.store.set(ns, key, entry);
      return true;
    } catch (error) {
      if (!isQuotaError(error)) return false;
    }
    // §4.9: evict the least recently opened namespaces nobody has open, one
    // at a time, retrying the write after each; never the current business.
    const candidates = await this.evictionCandidates(businessId);
    for (const c of candidates) {
      await this.locked_(async () => {
        await this.store.clear({ userId: c.userId, businessId: c.businessId });
        await this.updateDirectory((d) => {
          delete d[dirKey(c.userId, c.businessId)];
        });
      });
      this.metrics.quotaEvictions += 1;
      try {
        await this.store.set(ns, key, entry);
        return true;
      } catch (error) {
        if (!isQuotaError(error)) return false;
      }
    }
    this.metrics.quotaSkip += 1;
    return false;
  }

  private async evictionCandidates(
    currentBusinessId: string,
  ): Promise<{ userId: string; businessId: string; at: number }[]> {
    const dir = (await this.readMeta<Directory>(DIRECTORY_KEY)) ?? {};
    const now = this.now();
    return Object.entries(dir)
      .map(([k, at]) => ({ ...parseDirKey(k)!, at }))
      .filter((c) => c.userId && c.businessId)
      .filter(
        (c) =>
          !(c.userId === this.userId && c.businessId === currentBusinessId) &&
          now - c.at > READ_RECENTLY_OPEN_MS,
      )
      .sort((a, b) => a.at - b.at);
  }

  // ── Bookkeeping ──────────────────────────────────────────────────────

  private async readMeta<T>(key: string): Promise<T | undefined> {
    const e = await this.store.get(DEVICE_META, key);
    return e ? readJsonEntry<T>(e) : undefined;
  }

  private async writeMeta(key: string, value: unknown): Promise<void> {
    await this.store.set(
      DEVICE_META,
      key,
      jsonEntry(value, { buster: META_BUSTER, maxAgeMs: META_MAX_AGE, now: this.now() }),
    );
  }

  private dirChain: Promise<unknown> = Promise.resolve();

  /** Read-modify-write of the directory, serialised within this tab. */
  private updateDirectory(fn: (d: Directory) => void): Promise<void> {
    const next = this.dirChain.then(async () => {
      const dir = (await this.readMeta<Directory>(DIRECTORY_KEY)) ?? {};
      fn(dir);
      await this.writeMeta(DIRECTORY_KEY, dir);
    });
    this.dirChain = next.catch(() => undefined);
    return next;
  }

  /** Record that this user opened a business namespace now. */
  private async touch(businessId: string): Promise<void> {
    const userId = this.userId;
    if (!userId || this.disabled) return;
    try {
      await this.updateDirectory((d) => {
        d[dirKey(userId, businessId)] = this.now();
      });
    } catch {
      // Usage ordering only.
    }
  }

  private locked_<T>(fn: () => Promise<T>): Promise<T> {
    return this.opts.withLock ? this.opts.withLock('ocopus-rc-gc', fn) : fn();
  }

  /** §4.6: a sentinel missing on a later boot means the browser evicted us. */
  private async checkSentinel(): Promise<void> {
    const have = await this.readMeta<{ at: number }>(SENTINEL_KEY);
    if (have) return;
    const seen = (() => {
      try {
        return globalThis.localStorage?.getItem('ocopus:rc-seen') === '1';
      } catch {
        return false;
      }
    })();
    if (seen) this.metrics.evicted += 1;
    await this.writeMeta(SENTINEL_KEY, { at: this.now() });
    try {
      globalThis.localStorage?.setItem('ocopus:rc-seen', '1');
    } catch {
      // Private mode.
    }
  }

  /**
   * §4.9 pruning, under the GC lock: namespaces unopened for 30 days go (with
   * everything in them), and the current user's entries from an older
   * schema or buster or past `maxAge` are deleted.
   */
  async prune(): Promise<{ namespaces: number; entries: number }> {
    if (this.disabled) return { namespaces: 0, entries: 0 };
    return this.locked_(async () => {
      let namespaces = 0;
      let entries = 0;
      const now = this.now();
      await this.dirChain;
      const dir = (await this.readMeta<Directory>(DIRECTORY_KEY)) ?? {};
      const gone: string[] = [];
      for (const [k, at] of Object.entries(dir)) {
        const parsed = parseDirKey(k);
        if (!parsed) {
          gone.push(k);
          continue;
        }
        if (now - at > READ_PRUNE_UNOPENED_MS) {
          entries += (await this.store.clear(parsed)).entries;
          gone.push(k);
          namespaces += 1;
        }
      }
      for (const k of gone) delete dir[k];
      if (gone.length) {
        await this.updateDirectory((d) => {
          for (const k of gone) delete d[k];
        });
      }
      if (this.userId) {
        for (const k of Object.keys(dir)) {
          const parsed = parseDirKey(k);
          if (!parsed || parsed.userId !== this.userId) continue;
          const ns = this.ns(parsed.businessId);
          for (const key of await this.store.keys(ns)) {
            const e = await this.store.get(ns, key);
            if (e && entryState(e, this.buster, now) !== 'fresh') {
              await this.store.delete(ns, key);
              entries += 1;
            }
          }
        }
      }
      return { namespaces, entries };
    });
  }

  // ── Usage (Settings › This device) ───────────────────────────────────

  /** Bytes and entries per business this user opened on this device. */
  async usageByBusiness(): Promise<{ businessId: string; usage: Usage; lastOpenedAt: number }[]> {
    const userId = this.userId;
    if (!userId) return [];
    try {
      const dir = (await this.readMeta<Directory>(DIRECTORY_KEY)) ?? {};
      const out: { businessId: string; usage: Usage; lastOpenedAt: number }[] = [];
      for (const [k, at] of Object.entries(dir)) {
        const parsed = parseDirKey(k);
        if (!parsed || parsed.userId !== userId) continue;
        out.push({
          businessId: parsed.businessId,
          usage: await this.store.usage({ userId, businessId: parsed.businessId }),
          lastOpenedAt: at,
        });
      }
      return out.sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
    } catch {
      return [];
    }
  }

  /** "Clear cached data" for one business (this user) or for everything but device settings. */
  async clear(scope: { businessId: string } | 'all'): Promise<number> {
    const userId = this.userId;
    try {
      if (scope === 'all') {
        const selector: NamespaceSelector = { all: true, keepDevice: true };
        const { entries } = await this.store.clear(selector);
        await this.updateDirectory((d) => {
          for (const k of Object.keys(d)) delete d[k];
        });
        (this.opts.cipher as { forget?: () => void } | undefined)?.forget?.();
        this.notify({ type: 'wipe', selector });
        return entries;
      }
      if (!userId) return 0;
      const selector: NamespaceSelector = { userId, businessId: scope.businessId, area: 'rc' };
      const { entries } = await this.store.clear(selector);
      this.notify({ type: 'wipe', selector });
      return entries;
    } catch {
      return 0;
    }
  }

  /** The user's cipher key went with a wipe (sign-out): drop the cached cipher. */
  forgetUser(userId: string): void {
    (this.opts.cipher as { forget?: (u: string) => void } | undefined)?.forget?.(userId);
  }

  // ── Tabs ─────────────────────────────────────────────────────────────

  /** Tell other tabs (and this one's listeners) about a wipe or sign-out. */
  notify(notice: ReadNotice): void {
    this.channel?.post(notice);
  }

  /** Notices from other tabs. */
  onNotice(fn: (n: ReadNotice) => void): () => void {
    this.noticeListeners.add(fn);
    return () => this.noticeListeners.delete(fn);
  }

  /** A class-A entry for a business was written in this tab (first-write hooks). */
  onWrite(fn: (businessId: string) => void): () => void {
    this.writeListeners.add(fn);
    return () => this.writeListeners.delete(fn);
  }

  private receive(n: ReadNotice): void {
    for (const l of this.noticeListeners) l(n);
  }
}

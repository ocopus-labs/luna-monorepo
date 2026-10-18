import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { readVerifiedDevice } from './device-auth';

/**
 * In-process cache for Better Auth staff session lookups.
 *
 * Without it, every authenticated request runs `auth.api.getSession`, which is
 * two Postgres queries (session by token, then its user) plus Better Auth's
 * own request plumbing: about a third of the database queries of a typical
 * staff GET, and the reason staff routes degraded first under load
 * (docs/benchmarks/2026-10-10-api-load-benchmark.md, bug #6).
 *
 * Why not Better Auth's own options:
 * - `secondaryStorage` (Redis) makes Redis the session store of record, but
 *   this codebase revokes sessions with plain Prisma calls in several places
 *   (admin ban/revoke, impersonation, anonymization, password flows); those
 *   would leave the Redis copy alive.
 * - `session.cookieCache` only helps clients that call `/api/auth/get-session`
 *   (the global guard calls the API in-process and drops its Set-Cookie), and
 *   it can't be revoked at all before it expires.
 *
 * Semantics:
 * - Entries live `ttlMs` (default 15 s, env `AUTH_SESSION_CACHE_TTL_MS`;
 *   `0` turns the cache off). A hit still checks the session's own expiry.
 * - Every Prisma write to `session` or `user` (Better Auth's adapter goes
 *   through the same PrismaService, so sign-out, revoke, ban, role and profile
 *   changes all do) drops the affected user's entries, or all entries when the
 *   user can't be told from the write. Other instances are told over Redis
 *   pub/sub (`SessionCacheSyncService`), so revocation is immediate everywhere
 *   while Redis is up. The TTL is the bound when it isn't, and for writes that
 *   bypass Prisma (raw SQL, a manual DB edit).
 * - A lookup that started before an invalidation is not cached (epoch check),
 *   and writes are invalidated again shortly after (to cover a revocation that
 *   was still inside an uncommitted transaction when it ran).
 * - Hits return copies, so a request can't mutate another request's session.
 */

export interface CachedSession {
  session: { userId: string; expiresAt: Date | string } & Record<
    string,
    unknown
  >;
  user: { id: string } & Record<string, unknown>;
}

interface Entry {
  value: CachedSession;
  userId: string;
  cachedUntil: number;
}

export const SESSION_CACHE_DEFAULT_TTL_MS = 15_000;
const DEFAULT_MAX_ENTRIES = 20_000;
/** Second invalidation after a write, for writes inside a transaction. */
export const SESSION_CACHE_REINVALIDATE_MS = 2_000;

export class SessionCache {
  private readonly entries = new Map<string, Entry>();
  private readonly byUser = new Map<string, Set<string>>();
  private epoch = 0;
  /** Called on every local invalidation so other instances can follow. */
  onInvalidate: ((userId: string | null) => void) | null = null;

  constructor(
    readonly ttlMs: number = SESSION_CACHE_DEFAULT_TTL_MS,
    private readonly maxEntries: number = DEFAULT_MAX_ENTRIES,
    private readonly now: () => number = Date.now,
  ) {}

  get enabled(): boolean {
    return this.ttlMs > 0;
  }

  get size(): number {
    return this.entries.size;
  }

  /** Current invalidation epoch; pass it back to `set`. */
  currentEpoch(): number {
    return this.epoch;
  }

  get(key: string): CachedSession | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    const now = this.now();
    const expiresAt = new Date(entry.value.session.expiresAt).getTime();
    if (entry.cachedUntil <= now || !(expiresAt > now)) {
      this.delete(key);
      return null;
    }
    return {
      session: { ...entry.value.session },
      user: { ...entry.value.user },
    };
  }

  /**
   * Cache a lookup result. `epoch` is `currentEpoch()` from before the lookup
   * started: if anything was invalidated meanwhile, the result may predate it
   * and is not cached.
   */
  set(key: string, value: CachedSession, epoch: number): void {
    if (!this.enabled || epoch !== this.epoch) return;
    const userId = value?.user?.id;
    if (!userId || !value.session) return;
    if (this.entries.size >= this.maxEntries && !this.entries.has(key)) {
      // Oldest-inserted first: Map iteration order.
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.delete(oldest.value);
    }
    this.delete(key);
    this.entries.set(key, {
      value: { session: { ...value.session }, user: { ...value.user } },
      userId,
      cachedUntil: this.now() + this.ttlMs,
    });
    let keys = this.byUser.get(userId);
    if (!keys) this.byUser.set(userId, (keys = new Set()));
    keys.add(key);
  }

  /**
   * Drop one user's entries (`userId`), or everything (`null`). Notifies
   * `onInvalidate` unless `propagate` is false (a remote invalidation).
   */
  invalidate(userId: string | null, propagate = true): void {
    this.epoch++;
    if (userId === null) {
      this.entries.clear();
      this.byUser.clear();
    } else {
      for (const key of this.byUser.get(userId) ?? []) this.entries.delete(key);
      this.byUser.delete(userId);
    }
    if (propagate) this.onInvalidate?.(userId);
  }

  private delete(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    const keys = this.byUser.get(entry.userId);
    keys?.delete(key);
    if (keys && keys.size === 0) this.byUser.delete(entry.userId);
  }
}

function ttlFromEnv(): number {
  const raw = process.env.AUTH_SESSION_CACHE_TTL_MS;
  if (raw === undefined || raw.trim() === '')
    return SESSION_CACHE_DEFAULT_TTL_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : SESSION_CACHE_DEFAULT_TTL_MS;
}

/** The process-wide staff session cache. */
export const staffSessionCache = new SessionCache(ttlFromEnv());

/**
 * The cache key for a request: the value of the ONE session cookie Better Auth
 * authenticates, `cookieName` exactly (`auth.$context.authCookies.sessionToken
 * .name`, e.g. `__Secure-better-auth.session_token` in production).
 *
 * A native app's bearer request (perf PR 2) is keyed on the device the
 * in-process stamp vouches for (set only after the device's signature
 * verified; a client can't forge it) plus a hash of the token:
 * `bearer:<deviceId>:<sha256>`. The first lookup is the device-bearer
 * plugin's full check (the token's session belongs to that device); only
 * the same token from the same device can hit it after.
 *
 * `null` (don't use the cache) when that cookie is absent, when it appears
 * more than once, or when the request carries an `Authorization` header
 * without a verified device.
 * Keying on any other cookie than the one Better Auth reads would let a
 * planted look-alike cookie (cookie tossing from a sibling subdomain) become
 * the key under which the victim's real session is cached, and then be
 * replayed on its own to get that session back.
 */
export function sessionCacheKey(
  headers: Headers | undefined,
  cookieName: string,
): string | null {
  if (!headers || typeof headers.get !== 'function') return null;
  const authorization = headers.get('authorization');
  if (authorization) return bearerCacheKey(headers, authorization);
  if (!cookieName) return null;
  const cookie = headers.get('cookie');
  if (!cookie) return null;
  let value: string | null = null;
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== cookieName) continue;
    if (value !== null) return null; // duplicated: ambiguous, don't cache
    value = part.slice(eq + 1).trim();
  }
  return value ? `${cookieName}=${value}` : null;
}

/** `bearer:<device>:<sha256(token)>` for a stamped device's bearer, else null. */
function bearerCacheKey(
  headers: Headers,
  authorization: string,
): string | null {
  if (authorization.slice(0, 7).toLowerCase() !== 'bearer ') return null;
  const token = authorization.slice(7).trim();
  if (!token) return null;
  const deviceId = readVerifiedDevice(headers);
  if (!deviceId) return null;
  const digest = createHash('sha256').update(token).digest('base64url');
  return `bearer:${deviceId}:${digest}`;
}

/** The call shape of Better Auth's `api.getSession` that the cache handles. */
interface GetSessionCall {
  headers?: Headers;
  query?: unknown;
  returnHeaders?: boolean;
  asResponse?: boolean;
  returnStatus?: boolean;
}

function isCachedSession(v: unknown): v is CachedSession {
  const r = v as Partial<CachedSession> | null;
  return !!r && typeof r === 'object' && !!r.session && !!r.user?.id;
}

/**
 * Wrap Better Auth's `api.getSession` with `cache`. Only the plain form
 * (`{ headers }`, no query, no `returnHeaders`/`asResponse`) is cached; every
 * other call goes straight through.
 */
export function withSessionCache<
  T extends (ctx: GetSessionCall) => Promise<unknown>,
>(
  getSession: T,
  cache: SessionCache,
  /** The session cookie name Better Auth reads (resolved once, then reused). */
  sessionCookieName: () => string | Promise<string>,
): T {
  let cookieName: string | undefined;
  // Single-flight: concurrent misses for the same cookie (a screen firing a
  // dozen calls just after the TTL lapsed) share one lookup instead of each
  // running Better Auth's session + user queries. Keyed exactly like the
  // cache, so only identical credentials ever share a result, and the entry
  // is dropped as soon as the lookup settles.
  const inFlight = new Map<
    string,
    { epoch: number; lookup: Promise<unknown> }
  >();
  const wrapped = async (ctx: GetSessionCall): Promise<unknown> => {
    const plain =
      cache.enabled &&
      !!ctx &&
      typeof ctx === 'object' &&
      ctx.query === undefined &&
      !ctx.returnHeaders &&
      !ctx.asResponse &&
      !ctx.returnStatus;
    if (plain && cookieName === undefined) {
      cookieName = await sessionCookieName();
    }
    const key = plain ? sessionCacheKey(ctx.headers, cookieName ?? '') : null;
    if (key === null) return getSession(ctx);
    const hit = cache.get(key);
    if (hit) return hit;
    const epoch = cache.currentEpoch();
    // Join only a lookup that started in the same epoch: after a sign-out or
    // revoke, a new caller must not reuse an answer read before it.
    const pending = inFlight.get(key);
    if (pending && pending.epoch === epoch) {
      // Copies, like a cache hit, so no two requests share one object.
      return pending.lookup.then((r) =>
        isCachedSession(r)
          ? { ...r, session: { ...r.session }, user: { ...r.user } }
          : r,
      );
    }
    const lookup = (async () => {
      const result = await getSession(ctx);
      if (isCachedSession(result)) cache.set(key, result, epoch);
      return result;
    })();
    const entry = { epoch, lookup };
    inFlight.set(key, entry);
    try {
      return await lookup;
    } finally {
      if (inFlight.get(key) === entry) inFlight.delete(key);
    }
  };
  return wrapped as unknown as T;
}

const WRITE_OPS = new Set([
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);

/** The user a `session`/`user` write affects, or `null` for "can't tell". */
export function affectedUserId(
  model: string,
  args: unknown,
  result: unknown,
): string | null {
  const where: Record<string, unknown> =
    (args as { where?: Record<string, unknown> } | null)?.where ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const row = (result ?? {}) as Record<string, unknown>;
  if (model === 'Session') return str(where.userId) ?? str(row.userId);
  return str(where.id) ?? str(row.id);
}

interface AllOperationsParams {
  model: string;
  operation: string;
  args: unknown;
  query: (args: unknown) => Promise<unknown>;
}

/**
 * Prisma extension that invalidates `cache` on every write to the `Session`
 * and `User` models, immediately and again after
 * `SESSION_CACHE_REINVALIDATE_MS`.
 */
export function createSessionCacheInvalidationExtension(
  cache: SessionCache = staffSessionCache,
  reinvalidateMs = SESSION_CACHE_REINVALIDATE_MS,
) {
  const handle = async ({
    model,
    operation,
    args,
    query,
  }: AllOperationsParams): Promise<unknown> => {
    if (!WRITE_OPS.has(operation)) return query(args);
    try {
      const result = await query(args);
      const userId = affectedUserId(model, args, result);
      cache.invalidate(userId);
      if (reinvalidateMs > 0) {
        setTimeout(() => cache.invalidate(userId), reinvalidateMs).unref?.();
      }
      return result;
    } catch (err) {
      // A failed write may still have half-happened inside a transaction
      // that later commits; drop everything to be safe.
      cache.invalidate(null);
      throw err;
    }
  };
  return Prisma.defineExtension({
    name: 'session-cache-invalidation',
    query: {
      session: { $allOperations: handle },
      user: { $allOperations: handle },
    },
  });
}

import { Prisma } from '@prisma/client';
import type { DeviceAuthRecord } from './device-auth';

/**
 * In-process cache of the device records the signature check reads (perf PR
 * 2, perf-plan §1.2.1): every native (bearer) request verifies its device
 * signature against `devices.public_key`, which was one query per request.
 *
 * Same discipline as the staff session cache (`session-cache.ts`):
 * - entries live `ttlMs` (default 30 s, `AUTH_DEVICE_CACHE_TTL_MS`; `0`
 *   turns it off);
 * - every Prisma write to `device` (pair, rename, mode, revoke, wipe, hub,
 *   heartbeat) drops that device's entry (or all, when the write can't be
 *   pinned to one id), immediately and again shortly after (a write inside
 *   a transaction that hadn't committed yet), and other instances are told
 *   over the same Redis pub/sub (`SessionCacheSyncService`), so a revoke is
 *   refused everywhere on the next request while Redis is up; the TTL is the
 *   bound when it isn't, or for a write that bypasses Prisma;
 * - a lookup that started before an invalidation is not cached (epoch);
 * - a missing device is never cached (a fresh pairing must work at once).
 * Records are keyed by device id, the identity the signature proves; the
 * caller still verifies the signature against the cached key every time.
 */
export const DEVICE_CACHE_DEFAULT_TTL_MS = 30_000;
export const DEVICE_CACHE_REINVALIDATE_MS = 2_000;

export class DeviceRecordCache {
  private readonly entries = new Map<
    string,
    { value: DeviceAuthRecord; until: number }
  >();
  private epoch = 0;
  /** Called on every local invalidation so other instances can follow. */
  onInvalidate: ((deviceId: string | null) => void) | null = null;

  constructor(
    readonly ttlMs: number = DEVICE_CACHE_DEFAULT_TTL_MS,
    private readonly maxEntries = 20_000,
    private readonly now: () => number = Date.now,
  ) {}

  get enabled(): boolean {
    return this.ttlMs > 0;
  }

  currentEpoch(): number {
    return this.epoch;
  }

  get(id: string): DeviceAuthRecord | null {
    const e = this.entries.get(id);
    if (!e) return null;
    if (e.until <= this.now()) {
      this.entries.delete(id);
      return null;
    }
    return { ...e.value };
  }

  set(id: string, value: DeviceAuthRecord, epoch: number): void {
    if (!this.enabled || epoch !== this.epoch || value.id !== id) return;
    if (this.entries.size >= this.maxEntries && !this.entries.has(id)) {
      const oldest: string | undefined = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.delete(id);
    this.entries.set(id, {
      value: { ...value },
      until: this.now() + this.ttlMs,
    });
  }

  /** Drop one device (`id`) or every entry (`null`). */
  invalidate(id: string | null, propagate = true): void {
    this.epoch++;
    if (id === null) this.entries.clear();
    else this.entries.delete(id);
    if (propagate) this.onInvalidate?.(id);
  }

  /** The cached record, else `load()` (cached when found). */
  async remember(
    id: string,
    load: () => Promise<DeviceAuthRecord | null>,
  ): Promise<DeviceAuthRecord | null> {
    if (!this.enabled) return load();
    const hit = this.get(id);
    if (hit) return hit;
    const epoch = this.epoch;
    const value = await load();
    if (value) this.set(id, value, epoch);
    return value;
  }
}

function ttlFromEnv(): number {
  const raw = process.env.AUTH_DEVICE_CACHE_TTL_MS;
  if (raw === undefined || raw.trim() === '')
    return DEVICE_CACHE_DEFAULT_TTL_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : DEVICE_CACHE_DEFAULT_TTL_MS;
}

/** The process-wide device record cache. */
export const deviceRecordCache = new DeviceRecordCache(ttlFromEnv());

const WRITE_OPS = new Set([
  'create',
  'createMany',
  'createManyAndReturn',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'upsert',
  'delete',
  'deleteMany',
]);

/** The one device a write touches, or null for "can't tell". */
export function affectedDeviceId(args: unknown): string | null {
  const where = (args as { where?: { id?: unknown } } | null)?.where;
  return typeof where?.id === 'string' ? where.id : null;
}

interface AllOperationsParams {
  operation: string;
  args: unknown;
  query: (args: unknown) => Promise<unknown>;
}

/**
 * Prisma extension: every write to `device` drops the cached record(s),
 * immediately and again after `reinvalidateMs` (a revoke inside a
 * transaction that hadn't committed at the first drop). A failed write drops
 * everything (it may still commit as part of a larger transaction).
 */
export function createDeviceCacheInvalidationExtension(
  cache: DeviceRecordCache = deviceRecordCache,
  reinvalidateMs = DEVICE_CACHE_REINVALIDATE_MS,
) {
  const handle = async ({
    operation,
    args,
    query,
  }: AllOperationsParams): Promise<unknown> => {
    if (!WRITE_OPS.has(operation)) return query(args);
    try {
      const result = await query(args);
      // A new device has no entry to drop (misses are never cached).
      if (operation.startsWith('create')) return result;
      const id = affectedDeviceId(args);
      cache.invalidate(id);
      if (reinvalidateMs > 0) {
        setTimeout(() => cache.invalidate(id), reinvalidateMs).unref?.();
      }
      return result;
    } catch (err) {
      cache.invalidate(null);
      throw err;
    }
  };
  return Prisma.defineExtension({
    name: 'device-cache-invalidation',
    query: { device: { $allOperations: handle } },
  });
}

import type { SyncedEvent } from './replayer';

/**
 * Echo suppression (OFF-03b, offline-write-brief §5.5, read-layer-brief
 * §11 seam 6): the device's own synced commands come back to it as
 * `order:created` / `order:updated` socket events and as change-feed rows.
 * Refetching the open orders for those is wasted work (and, during a drain
 * of hundreds of commands, a refetch storm), because the outbox already
 * holds the result.
 *
 * A change is an echo when it is about an order this device just synced, its
 * server version (`updatedAt`) falls inside that batch's round trip (plus
 * a tolerance for clock skew), and, when the change carries the order, the
 * server figures match what the sync answer reported. Anything else (another
 * till touched the order, or our view is out of date) is not an echo and
 * goes through the normal refetch. Kept in memory only, for a few minutes.
 */

export interface EchoSuppressorOptions {
  /** Server − device clock offset estimate, ms (OFF-02c clock). */
  readonly skewMs?: () => number;
  readonly now?: () => number;
  /** How long a synced command is remembered (default 5 min). */
  readonly ttlMs?: number;
  /** Clock tolerance around a batch round trip (default 3 s). */
  readonly toleranceMs?: number;
}

/** What a socket payload or feed row tells us about an order. */
export interface OrderChangeLike {
  readonly entity?: string;
  /** Feed rows: `entityId`; socket payloads: `id`. */
  readonly entityId?: string;
  readonly id?: string;
  /** Feed: `order.updatedAt` epoch ms. */
  readonly version?: number | string;
  readonly updatedAt?: string;
  /** Feed rows carry the order (`toPersistedOrder`) as `data`. */
  readonly data?: unknown;
  readonly status?: string;
  readonly paymentStatus?: string;
  readonly balanceDue?: number | string;
  readonly pricing?: { total?: number };
}

interface Own {
  from: number;
  to: number;
  server?: SyncedEvent['server'];
  commandIds: Set<string>;
  expires: number;
}

export interface EchoSuppressor {
  /** Remember a synced command (wire to the replayer's `onSynced`). */
  noteSynced(event: SyncedEvent): void;
  /** True when this order change is the device's own write coming back. */
  isEcho(change: OrderChangeLike): boolean;
  /** Feed rows minus our own echoes (for `planFromChanges`). */
  filter<T extends OrderChangeLike>(changes: readonly T[]): T[];
  clear(): void;
}

const money = (v: unknown) => Math.round(Number(v) * 100) / 100;

export function createEchoSuppressor(opts: EchoSuppressorOptions = {}): EchoSuppressor {
  const now = opts.now ?? (() => Date.now());
  const skew = opts.skewMs ?? (() => 0);
  const ttl = opts.ttlMs ?? 5 * 60_000;
  const tol = opts.toleranceMs ?? 3_000;
  const own = new Map<string, Own>();

  const prune = () => {
    const t = now();
    for (const [k, v] of own) if (v.expires < t) own.delete(k);
  };

  function versionMs(c: OrderChangeLike, order: Record<string, unknown> | null): number | null {
    if (c.version !== undefined && c.version !== null) {
      const n = Number(c.version);
      if (Number.isFinite(n)) return n;
    }
    const at = c.updatedAt ?? (typeof order?.updatedAt === 'string' ? order.updatedAt : undefined);
    if (at) {
      const t = Date.parse(at);
      if (Number.isFinite(t)) return t;
    }
    return null;
  }

  const api: EchoSuppressor = {
    noteSynced(e) {
      if (!e.orderId) return;
      prune();
      const s = skew();
      const prev = own.get(e.orderId);
      const from = e.sentAt + s - tol;
      const to = e.answeredAt + s + tol;
      own.set(e.orderId, {
        from: prev && prev.expires >= now() ? Math.min(prev.from, from) : from,
        to: Math.max(prev?.to ?? to, to),
        server: e.server ?? prev?.server,
        commandIds: new Set([...(prev?.commandIds ?? []), e.commandId]),
        expires: now() + ttl,
      });
    },
    isEcho(c) {
      if (c.entity !== undefined && c.entity !== 'order') return false;
      const id = (c.entityId ?? c.id ?? '').toLowerCase();
      const mine = id ? own.get(id) : undefined;
      if (!mine || mine.expires < now()) return false;
      const order =
        c.data && typeof c.data === 'object'
          ? (c.data as Record<string, unknown>)
          : (c as Record<string, unknown>);
      const v = versionMs(c, order);
      if (v === null || v < mine.from || v > mine.to) return false;
      if (mine.server) {
        const status = order.status;
        const paymentStatus = order.paymentStatus;
        const balance = order.balanceDue;
        const total = (order.pricing as { total?: unknown } | undefined)?.total;
        if (status !== undefined && status !== mine.server.status) return false;
        if (paymentStatus !== undefined && paymentStatus !== mine.server.paymentStatus)
          return false;
        if (balance !== undefined && money(balance) !== money(mine.server.balanceDue)) return false;
        if (total !== undefined && money(total) !== money(mine.server.total)) return false;
      }
      return true;
    },
    filter(changes) {
      return changes.filter((c) => !api.isEcho(c));
    },
    clear() {
      own.clear();
    },
  };
  return api;
}

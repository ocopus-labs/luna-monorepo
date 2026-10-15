import type { BridgeStep, BridgeValue, NativeStoreBridge } from '../local/native-sql';

/**
 * The outbox tables of the native store (OFF-03b, offline-write-brief §3.9):
 * `outbox`, `device_seq`, `orders_local`, `local_refs`, reached only through
 * the named statements in `local-store/statements.json` (v2). Nothing here
 * builds SQL: every call is a statement id and typed parameters over the
 * same bridge the read cache uses (Tauri `ocopus-store`, Capacitor
 * `@ocopus/capacitor-store`, Node's SQLite in the tests).
 *
 * Writes that must land together (a capture: the command, the seq bump, the
 * projection and the local reference) go through one `batch`, which the
 * natives run in one SQLite transaction. The `UNIQUE (device_id, seq)`
 * constraint on `outbox` makes a raced capture fail the whole batch rather
 * than reuse a seq.
 */

export type OutboxStatus =
  /** Waiting to be sent (never sent, deferred, or answered `retry`). */
  | 'pending'
  /** A poison command (§3.7): skipped until the next stuck retry. */
  | 'stuck'
  /** The server finished it (`applied`, `applied_with_flags`, `replayed`). */
  | 'synced'
  /** Rejected by a business rule: Edit and resend, or Discard (manager). */
  | 'needs_review'
  /** Rejected for a reason that is a device bug (key reuse, seq replay, bad signature). */
  | 'failed'
  /** Discarded by a manager (an `audit.event` records it). */
  | 'discarded';

export const OUTBOX_UNFINISHED: readonly OutboxStatus[] = ['pending', 'stuck'];

export interface OutboxRow {
  readonly id: string;
  readonly seq: number;
  readonly kind: string;
  readonly orderId: string | null;
  readonly status: OutboxStatus;
  readonly dependsOn: readonly string[];
  /** The canonical JSON of the signed command, exactly as stored (never rebuilt). */
  readonly canonical: string;
  readonly hash: string;
  /** Answers received for it (any outcome). */
  readonly attempts: number;
  /** Server failures in a row (`retry` / 5xx). */
  readonly failures: number;
  /** The server has seen it (its chain head moved past it). */
  readonly seen: boolean;
  readonly lastCode: string | null;
  readonly createdAt: number;
}

export interface OutboxRowWithResult extends OutboxRow {
  readonly result: string | null;
}

export interface OutboxReviewRow {
  readonly id: string;
  readonly seq: number;
  readonly kind: string;
  readonly orderId: string | null;
  readonly status: OutboxStatus;
  readonly code: string | null;
  readonly message: string | null;
  readonly createdAt: number;
}

export interface OrdersLocalRecord {
  readonly orderId: string;
  readonly status: string;
  /** JSON text of the server copy wrapper, or null. */
  readonly server: string | null;
  /** JSON text of the projection wrapper. */
  readonly local: string;
  readonly pendingCount: number;
  readonly closedAt: number | null;
  readonly updatedAt: number;
}

// ── UTF-8 / base64 over the bridge ───────────────────────────────────────

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

export function textToBase64(text: string): string {
  const bytes = enc.encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function base64ToText(b64: string): string {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return dec.decode(out);
}

const s = (v: BridgeValue | undefined): string => (v === null || v === undefined ? '' : String(v));
const n = (v: BridgeValue | undefined): number => (v === null || v === undefined ? 0 : Number(v));
const sn = (v: BridgeValue | undefined): string | null => (v === null || v === undefined ? null : String(v));
const nn = (v: BridgeValue | undefined): number | null => (v === null || v === undefined ? null : Number(v));

function toRow(r: BridgeValue[]): OutboxRow {
  const [
    id,
    seq,
    kind,
    orderId,
    status,
    deps,
    canonical,
    hash,
    attempts,
    failures,
    seen,
    code,
    at,
  ] = r;
  let dependsOn: string[] = [];
  try {
    const parsed: unknown = JSON.parse(s(deps));
    if (Array.isArray(parsed)) dependsOn = parsed.map(String);
  } catch {
    dependsOn = [];
  }
  return {
    id: s(id),
    seq: n(seq),
    kind: s(kind),
    orderId: sn(orderId),
    status: s(status) as OutboxStatus,
    dependsOn,
    canonical: base64ToText(s(canonical)),
    hash: s(hash),
    attempts: n(attempts),
    failures: n(failures),
    seen: n(seen) > 0,
    lastCode: sn(code),
    createdAt: n(at),
  };
}

// ── Steps (for one atomic batch) ─────────────────────────────────────────

export interface EnqueueInput {
  readonly id: string;
  readonly businessId: string;
  readonly deviceId: string;
  readonly seq: number;
  readonly kind: string;
  readonly orderId: string | null;
  readonly dependsOn: readonly string[];
  readonly canonical: string;
  readonly hash: string;
  readonly now: number;
}

/** A row's owner: every outbox read and update is scoped to both. */
export interface OutboxScope {
  readonly businessId: string;
  readonly deviceId: string;
}

export interface MarkInput {
  readonly status: OutboxStatus;
  readonly code: string | null;
  /** JSON text of what the server answered (refs, server, flags, message). */
  readonly result: string | null;
  readonly seen: boolean;
  readonly failures: number;
  readonly syncedAt: number | null;
  readonly now: number;
}

export interface OrdersLocalInput {
  readonly businessId: string;
  readonly orderId: string;
  readonly status: string;
  readonly server: string | null;
  readonly local: string;
  readonly pendingCount: number;
  readonly closedAt: number | null;
  readonly now: number;
}

export const outboxSteps = {
  enqueue(e: EnqueueInput): BridgeStep {
    return {
      id: 'outbox.enqueue',
      params: [
        e.id,
        e.businessId,
        e.deviceId,
        e.seq,
        e.kind,
        e.orderId,
        JSON.stringify(e.dependsOn),
        textToBase64(e.canonical),
        e.hash,
        e.now,
        e.now,
      ],
    };
  },
  advanceSeq(deviceId: string, seq: number, hash: string): BridgeStep {
    return { id: 'seq.advance', params: [deviceId, seq, hash] };
  },
  /** Only ever touches a row of this business and device. */
  mark(id: string, scope: OutboxScope, m: MarkInput): BridgeStep {
    return {
      id: 'outbox.mark',
      params: [
        id,
        m.status,
        m.code,
        m.result,
        m.seen ? 1 : 0,
        m.failures,
        m.syncedAt,
        m.now,
        scope.businessId,
        scope.deviceId,
      ],
    };
  },
  setStatus(
    id: string,
    scope: OutboxScope,
    from: OutboxStatus,
    to: OutboxStatus,
    now: number,
    syncedAt: number | null,
  ): BridgeStep {
    return {
      id: 'outbox.set_status',
      params: [id, from, to, now, syncedAt, scope.businessId, scope.deviceId],
    };
  },
  putOrder(o: OrdersLocalInput): BridgeStep {
    return {
      id: 'orders_local.put',
      params: [
        o.businessId,
        o.orderId,
        o.status,
        o.server === null ? null : textToBase64(o.server),
        textToBase64(o.local),
        o.pendingCount,
        o.closedAt,
        o.now,
      ],
    };
  },
  deleteOrder(businessId: string, orderId: string): BridgeStep {
    return { id: 'orders_local.del', params: [businessId, orderId] };
  },
  putRefs(businessId: string, day: string, nextRef: number, nextCall: number): BridgeStep {
    return { id: 'refs.put', params: [businessId, day, nextRef, nextCall] };
  },
};

/** The outbox's typed view of the native store. */
export interface OutboxStore {
  /** The device this store is scoped to. */
  readonly deviceId: string;
  open(): Promise<void>;
  /** Several steps in one transaction (all or nothing). */
  batch(steps: readonly BridgeStep[]): Promise<void>;
  seq(deviceId: string): Promise<{ seq: number; lastHash: string }>;
  get(businessId: string, id: string): Promise<OutboxRowWithResult | null>;
  unfinished(businessId: string, limit: number): Promise<OutboxRow[]>;
  forOrder(businessId: string, orderId: string): Promise<OutboxRowWithResult[]>;
  counts(businessId: string): Promise<Record<string, { count: number; oldest: number }>>;
  review(businessId: string): Promise<OutboxReviewRow[]>;
  getOrder(businessId: string, orderId: string): Promise<OrdersLocalRecord | null>;
  listOpenOrders(businessId: string): Promise<OrdersLocalRecord[]>;
  refs(businessId: string, day: string): Promise<{ nextRef: number; nextCall: number }>;
  /** Housekeeping (§3.9): synced/discarded commands and closed orders older than `before`. */
  purge(before: number, beforeDay: string): Promise<void>;
}

function parseResult(raw: string | null): { code: string | null; message: string | null } {
  if (!raw) return { code: null, message: null };
  try {
    const r = JSON.parse(raw) as { code?: unknown; message?: unknown };
    return {
      code: typeof r.code === 'string' ? r.code : null,
      message: typeof r.message === 'string' ? r.message : null,
    };
  } catch {
    return { code: null, message: null };
  }
}

/**
 * The outbox store over a native bridge (shared with the read cache's
 * adapter), for one device: every outbox read is scoped to the business
 * passed in **and** this device id, so a store that also holds an earlier
 * pairing's rows (revoked, paired again: a new device id) never mixes the
 * two chains, and one business's runtime can't reach another's commands.
 */
export function createOutboxStore(bridge: NativeStoreBridge, deviceId: string): OutboxStore {
  let opened: Promise<void> | null = null;
  const ready = async () => {
    opened ??= bridge.open().catch((e: unknown) => {
      opened = null;
      throw e;
    });
    await opened;
  };

  const toOrder = (orderId: string, r: BridgeValue[]): OrdersLocalRecord => {
    const [status, server, local, pending, closed, updated] = r;
    return {
      orderId,
      status: s(status),
      server: server === null ? null : base64ToText(s(server)),
      local: base64ToText(s(local)),
      pendingCount: n(pending),
      closedAt: nn(closed),
      updatedAt: n(updated),
    };
  };

  return {
    deviceId,
    open: ready,
    async batch(steps) {
      if (steps.length === 0) return;
      await ready();
      await bridge.batch(steps);
    },
    async seq(deviceId) {
      await ready();
      const rows = await bridge.run('seq.get', [deviceId]);
      const r = rows[0];
      return r ? { seq: n(r[0]), lastHash: s(r[1]) } : { seq: 0, lastHash: '' };
    },
    async get(businessId, id) {
      await ready();
      const rows = await bridge.run('outbox.get', [id, businessId, deviceId]);
      const r = rows[0];
      if (!r) return null;
      return { ...toRow(r), result: sn(r[13] ?? null) };
    },
    async unfinished(businessId, limit) {
      await ready();
      return (await bridge.run('outbox.unfinished', [businessId, deviceId, limit])).map(toRow);
    },
    async forOrder(businessId, orderId) {
      await ready();
      const rows = await bridge.run('outbox.for_order', [businessId, deviceId, orderId]);
      return rows.map((r) => ({ ...toRow(r), result: sn(r[13] ?? null) }));
    },
    async counts(businessId) {
      await ready();
      const out: Record<string, { count: number; oldest: number }> = {};
      for (const [status, count, oldest] of await bridge.run('outbox.counts', [
        businessId,
        deviceId,
      ])) {
        out[s(status)] = { count: n(count), oldest: n(oldest) };
      }
      return out;
    },
    async review(businessId) {
      await ready();
      return (await bridge.run('outbox.list_review', [businessId, deviceId])).map((r) => {
        const [id, seq, kind, orderId, status, code, result, at] = r;
        const parsed = parseResult(sn(result));
        return {
          id: s(id),
          seq: n(seq),
          kind: s(kind),
          orderId: sn(orderId),
          status: s(status) as OutboxStatus,
          code: sn(code) ?? parsed.code,
          message: parsed.message,
          createdAt: n(at),
        };
      });
    },
    async getOrder(businessId, orderId) {
      await ready();
      const rows = await bridge.run('orders_local.get', [businessId, orderId]);
      return rows[0] ? toOrder(orderId, rows[0]) : null;
    },
    async listOpenOrders(businessId) {
      await ready();
      return (await bridge.run('orders_local.list_open', [businessId])).map((r) =>
        toOrder(s(r[0]), r.slice(1)),
      );
    },
    async refs(businessId, day) {
      await ready();
      const r = (await bridge.run('refs.get', [businessId, day]))[0];
      return r ? { nextRef: n(r[0]), nextCall: n(r[1]) } : { nextRef: 1, nextCall: 1 };
    },
    async purge(before, beforeDay) {
      await ready();
      await bridge.batch([
        { id: 'outbox.purge', params: [before] },
        { id: 'orders_local.purge', params: [before] },
        { id: 'refs.purge', params: [beforeDay] },
      ]);
    },
  };
}

import { ApiError, unwrap } from '@ocopus/contract';
import type { RiderCollectMethod, RiderFailReason, RiderTargetStatus } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';
import {
  STORAGE_KEYS,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
  type StorageKeyDef,
} from '../storage/registry';

/**
 * The rider page (`/r/<token>`, CX7, plan §4.9–§4.10, §6.2): its job, the
 * moves (with an offline retry queue: a status a rider taps in a lift is
 * kept and sent when the network is back, "Not sent yet — retrying"), and
 * the live location pings. The token is the only credential; nothing here
 * uses a session.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const point = (v: unknown): { lat: number; lng: number } | null => {
  const a = v ? obj(v) : null;
  const lat = a ? numOrNull(a.lat) : null;
  const lng = a ? numOrNull(a.lng) : null;
  return lat !== null && lng !== null ? { lat, lng } : null;
};

export interface RiderJob {
  readonly state: 'active' | 'ended';
  readonly status: string;
  readonly moves: readonly RiderTargetStatus[];
  readonly next: RiderTargetStatus | null;
  readonly linkExpiresAt: string | null;
  readonly eta: { readonly from: string; readonly to: string } | null;
  readonly order: {
    readonly callNumber: string;
    readonly lines: readonly { readonly name: string; readonly quantity: number }[];
    /** Cash or UPI to collect at the door, as the server's decimal string. */
    readonly collect: { readonly amount: number; readonly currency: string } | null;
  };
  readonly pickup: {
    readonly name: string;
    readonly address: string | null;
    readonly location: { readonly lat: number; readonly lng: number } | null;
    readonly phone: string | null;
  };
  readonly dropoff: {
    readonly name: string | null;
    readonly phone: string | null;
    readonly address: string;
    readonly location: { readonly lat: number; readonly lng: number } | null;
    readonly notes: string | null;
  } | null;
  readonly liveLocation: { readonly allowed: boolean; readonly accepting: boolean; readonly sharing: boolean };
  readonly business: { readonly name: string; readonly logo: string | null; readonly timezone: string };
}

const TARGETS = new Set(['picked_up', 'in_transit', 'delivered', 'failed']);
const target = (v: unknown): RiderTargetStatus | null =>
  typeof v === 'string' && TARGETS.has(v) ? (v as RiderTargetStatus) : null;

export function parseRiderJob(raw: unknown): RiderJob {
  const r = obj(raw);
  const o = obj(r.order);
  const p = obj(r.pickup);
  const d = r.dropoff ? obj(r.dropoff) : null;
  const l = obj(r.liveLocation);
  const b = obj(r.business);
  const collect = o.collect ? obj(o.collect) : null;
  const amount = collect ? numOrNull(collect.amount) : null;
  const from = r.eta ? strOrNull(obj(r.eta).from) : null;
  const to = r.eta ? strOrNull(obj(r.eta).to) : null;
  return {
    state: r.state === 'ended' ? 'ended' : 'active',
    status: str(r.status),
    moves: (Array.isArray(r.moves) ? r.moves : []).map(target).filter((m): m is RiderTargetStatus => !!m),
    next: target(r.next),
    linkExpiresAt: strOrNull(r.linkExpiresAt),
    eta: from && to ? { from, to } : null,
    order: {
      callNumber: str(o.callNumber),
      lines: (Array.isArray(o.lines) ? o.lines : [])
        .map((x) => ({ name: str(obj(x).name), quantity: numOrNull(obj(x).quantity) ?? 1 }))
        .filter((x) => x.name),
      collect: amount !== null && amount > 0 ? { amount, currency: str(collect!.currency, 'INR') } : null,
    },
    pickup: {
      name: str(p.name),
      address: strOrNull(p.address),
      location: point(p.location),
      phone: strOrNull(p.phone),
    },
    dropoff: d
      ? {
          name: strOrNull(d.name),
          phone: strOrNull(d.phone),
          address: str(d.address),
          location: point(d.location),
          notes: strOrNull(d.notes),
        }
      : null,
    liveLocation: { allowed: l.allowed === true, accepting: l.accepting === true, sharing: l.sharing === true },
    business: { name: str(b.name), logo: strOrNull(b.logo), timezone: str(b.timezone, 'Asia/Kolkata') },
  };
}

const tokenPath = (token: string) => ({ path: { token } });

export async function fetchRiderJob(c: PolicyClient, token: string): Promise<RiderJob> {
  return parseRiderJob(await unwrap(c.api.GET('/api/v1/public/rider/{token}', { params: tokenPath(token) })));
}

/**
 * QA-5: "Collected ₹X — Cash / UPI", sent with Delivered. The key is minted
 * once when the rider confirms and kept in the queue, so a resend after a
 * lost answer replays the same payment on the server.
 */
export interface RiderCollected {
  readonly method: RiderCollectMethod;
  /** Decimal string, 2 dp (pre-filled with the balance due). */
  readonly amount: string;
  readonly idempotencyKey: string;
}

export interface RiderMove {
  readonly status: RiderTargetStatus;
  readonly reason?: RiderFailReason;
  readonly note?: string;
  readonly collected?: RiderCollected;
}

const COLLECT_METHODS = new Set(['cash', 'upi']);
function collectedOf(v: unknown): RiderCollected | null {
  const c = v ? obj(v) : null;
  if (!c || !COLLECT_METHODS.has(str(c.method)) || !str(c.amount) || !str(c.idempotencyKey)) return null;
  return { method: str(c.method) as RiderCollectMethod, amount: str(c.amount), idempotencyKey: str(c.idempotencyKey) };
}

/** A fresh collection key (UUID; the server namespaces it per delivery). */
export function newCollectionKey(): string {
  return globalThis.crypto.randomUUID();
}

export async function sendRiderMove(c: PolicyClient, token: string, move: RiderMove): Promise<RiderJob> {
  return parseRiderJob(
    await unwrap(
      c.api.POST('/api/v1/public/rider/{token}/status', {
        params: tokenPath(token),
        body: {
          status: move.status,
          ...(move.reason && { reason: move.reason }),
          ...(move.note?.trim() && { note: move.note.trim() }),
          ...(move.collected && {
            collected: {
              method: move.collected.method,
              amount: move.collected.amount,
              idempotencyKey: move.collected.idempotencyKey,
            },
          }),
        },
      }),
    ),
  );
}

export async function sendRiderLocation(
  c: PolicyClient,
  token: string,
  at: { lat: number; lng: number; accuracy?: number },
): Promise<{ accepted: boolean; reason: string | null }> {
  const r = obj(
    await unwrap(
      c.api.POST('/api/v1/public/rider/{token}/location', {
        params: tokenPath(token),
        body: {
          lat: Math.round(at.lat * 1e6) / 1e6,
          lng: Math.round(at.lng * 1e6) / 1e6,
          ...(at.accuracy !== undefined && Number.isFinite(at.accuracy) && { accuracy: Math.round(at.accuracy) }),
        },
      }),
    ),
  );
  return { accepted: r.accepted === true, reason: strOrNull(r.reason) };
}

export async function stopRiderLocation(c: PolicyClient, token: string): Promise<void> {
  await unwrap(c.api.DELETE('/api/v1/public/rider/{token}/location', { params: tokenPath(token) }));
}

/** Google Maps directions to a pin (opens the Maps app on a phone). */
export function riderDirectionsUrl(to: { lat: number; lng: number }): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${to.lat},${to.lng}&travelmode=driving`;
}

// ── Offline retry queue ────────────────────────────────────────────────

export interface QueueStorage {
  read(): string | null;
  write(value: string): void;
  clear(): void;
}

export interface QueuedRiderMove extends RiderMove {
  /** When the rider tapped it (epoch ms). */
  readonly at: number;
  readonly tries: number;
}

export type RiderFlushOutcome =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sent'; readonly job: RiderJob }
  /** Not reachable (offline, 5xx, 429): kept, try again after `retryInMs`. */
  | { readonly kind: 'waiting'; readonly retryInMs: number }
  /** The server refused it for good (moved meanwhile, link gone): dropped. */
  | { readonly kind: 'refused'; readonly move: QueuedRiderMove; readonly error: ApiError };

/** Not worth keeping: the server answered and said no (anything 4xx but 408/429). */
export function isFinalRefusal(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

/** Wait before the next try: 2 s, 4 s, 8 s … capped at 30 s. */
export function riderRetryDelayMs(tries: number): number {
  return Math.min(30_000, 2_000 * 2 ** Math.max(0, tries - 1));
}

/**
 * The rider page's queue of status moves, kept in storage so a reload or a
 * closed tab doesn't lose a tapped "Delivered". Moves are sent in order;
 * one already queued for the same status isn't added twice. The server
 * treats a move that is already done as success (`riderMoveSettled`), so
 * resending after a lost answer is safe.
 */
export function createRiderQueue(opts: {
  storage: QueueStorage;
  send: (move: RiderMove) => Promise<RiderJob>;
  now?: () => number;
}) {
  const now = opts.now ?? Date.now;
  const read = (): QueuedRiderMove[] => {
    try {
      const raw = opts.storage.read();
      const list = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(list)
        ? list
            .map((x) => obj(x))
            .filter((x) => target(x.status))
            .map((x) => ({
              status: target(x.status)!,
              ...(typeof x.reason === 'string' && { reason: x.reason as RiderFailReason }),
              ...(typeof x.note === 'string' && { note: x.note }),
              ...(collectedOf(x.collected) && { collected: collectedOf(x.collected)! }),
              at: numOrNull(x.at) ?? now(),
              tries: numOrNull(x.tries) ?? 0,
            }))
        : [];
    } catch {
      return [];
    }
  };
  const write = (list: QueuedRiderMove[]) => {
    try {
      if (list.length) opts.storage.write(JSON.stringify(list));
      else opts.storage.clear();
    } catch {
      /* storage blocked: the queue lives for this page only */
    }
  };
  let memory: QueuedRiderMove[] | null = null;
  const list = () => (memory ??= read());
  let flushing: Promise<RiderFlushOutcome> | null = null;

  return {
    pending(): readonly QueuedRiderMove[] {
      return list();
    },
    enqueue(move: RiderMove): void {
      const current = list();
      if (current.some((m) => m.status === move.status)) return;
      memory = [...current, { ...move, at: now(), tries: 0 }];
      write(memory);
    },
    /** Send what is queued, oldest first; one flush at a time. */
    flush(): Promise<RiderFlushOutcome> {
      flushing ??= (async (): Promise<RiderFlushOutcome> => {
        let last: RiderFlushOutcome = { kind: 'idle' };
        while (list().length > 0) {
          const [head, ...rest] = list();
          try {
            const job = await opts.send(head!);
            memory = rest;
            write(memory);
            last = { kind: 'sent', job };
          } catch (err) {
            if (isFinalRefusal(err)) {
              memory = rest;
              write(memory);
              return { kind: 'refused', move: head!, error: err };
            }
            const tries = head!.tries + 1;
            memory = [{ ...head!, tries }, ...rest];
            write(memory);
            return { kind: 'waiting', retryInMs: riderRetryDelayMs(tries) };
          }
        }
        return last;
      })().finally(() => {
        flushing = null;
      });
      return flushing;
    },
    clear(): void {
      memory = [];
      write(memory);
    },
  };
}

export type RiderQueue = ReturnType<typeof createRiderQueue>;

/** A link's keys use only the token's first characters (never the whole credential). */
const forLink = (def: StorageKeyDef, token: string): StorageKeyDef => ({ ...def, name: `${def.name}:${token.slice(0, 10)}` });

/** The queue's storage for one rider link (`STORAGE_KEYS.riderQueue`). */
export function riderQueueStorage(areas: StorageAreas, token: string): QueueStorage {
  const def = forLink(STORAGE_KEYS.riderQueue, token);
  return {
    read: () => {
      const v = readStored<unknown>(areas, def);
      return v == null ? null : JSON.stringify(v);
    },
    write: (value) => writeStored(areas, def, JSON.parse(value) as unknown),
    clear: () => removeStored(areas, def),
  };
}

/** Whether the rider switched live location on for this link in this tab. */
export function riderShareFlag(areas: StorageAreas, token: string) {
  const def = forLink(STORAGE_KEYS.riderShare, token);
  return {
    read: (): boolean => readStored<boolean>(areas, def) === true,
    write: (on: boolean): void => (on ? writeStored(areas, def, true) : removeStored(areas, def)),
  };
}

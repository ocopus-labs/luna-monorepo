import {
  HUB_HELD_CODE,
  OFFLINE_FLAGS,
  OFFLINE_SYNC_LIMITS,
  einvoiceOfflineStage,
  isHubHeldAnswer,
  type EinvoiceOfflineStage,
  type OfflineFlag,
} from '@ocopus/domain/browser';
import type { BridgeStep } from '../local/native-sql';
import type { Outbox, StoredResult } from './outbox';
import { outboxSteps, type OutboxRow, type OutboxStatus, type OutboxStore } from './store';

/**
 * The replayer (OFF-03b, offline-write-brief §3.5–§3.7): sends the outbox to
 * `POST /api/v1/business/:businessId/sync/commands` and records each answer.
 *
 * - **Seq order, no gaps.** A batch is the unfinished commands in device
 *   `seq` order. The server's chain head moves on every command it sees
 *   (OFF-03a §3.10), so a command the server has never seen is never skipped:
 *   only commands it already saw (deferred, retried, stuck) may be held back.
 *   Dependencies ride on the same order: a parent always has a lower seq, so
 *   it is earlier in the same batch or already sent.
 * - **Bytes as stored.** The body is the stored canonical JSON joined into
 *   `{"commands":[…]}`; nothing is re-serialised (§3.2, F1).
 * - **≤ 50 commands, ≤ 1 MB** a batch; after two failed batches in a row,
 *   one command at a time until one succeeds (§3.7).
 * - **Backoff** 1 s → 60 s, full jitter, on a network error, a 5xx, a 429 or
 *   a batch that made no progress.
 * - **Answers:** `applied` / `applied_with_flags` / `replayed` → synced;
 *   `deferred` → wait (seen); `retry` → wait, `stuck` when the server says so
 *   (3 failures while others succeed); `rejected` → needs review (or failed,
 *   for a device-side bug: key reuse, seq replay, bad signature, id conflict).
 *   A stuck command is retried on every start and every hour.
 * - **Batch-level:** 401 pauses the whole outbox until `resume()` (sign-in
 *   over the POS, FND-FR-70); 403 for a revoked or ineligible device stops
 *   it; 426 pauses it (update after it drains, if the server still syncs).
 *
 * One replayer per device (§3.5 rule 5): the caller builds exactly one.
 * On Android a second sender exists, the background drain worker (NAT-12):
 * both take the same native lock (`lock`) around every pass, so a command is
 * never in flight from both. A pass that can't get it waits a few seconds
 * (the worker is sending) and reads the rows again.
 */

/** What the transport hands back: the HTTP status and the parsed body. */
export interface SyncHttpResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface SyncTransport {
  /** POST the raw JSON body; throws on a network error or timeout. */
  send(businessId: string, body: string): Promise<SyncHttpResponse>;
}

export type ReplayerState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'sending'; readonly count: number }
  | { readonly kind: 'backoff'; readonly until: number; readonly reason: string }
  | {
      readonly kind: 'paused';
      readonly reason: 'unauthorized' | 'client_too_old' | 'manual';
    }
  | { readonly kind: 'stopped'; readonly reason: 'device_revoked' | 'device_ineligible' };

/** The outbox status the POS indicator and sync sheet read (§12.2). */
export interface OutboxStatusSnapshot {
  readonly state: ReplayerState;
  /** Waiting to send (pending + stuck). */
  readonly pending: number;
  readonly stuck: number;
  readonly needsReview: number;
  readonly failed: number;
  /** Device time of the oldest unsynced command, or null. */
  readonly oldestPendingAt: number | null;
  readonly lastSyncAt: number | null;
  /** Server change-feed cursor from the last batch (echo suppression, §5.5). */
  readonly cursor: string | null;
  /**
   * LAN-02: of `pending`, how many the outlet hub holds for the cloud (it
   * was authority when they were sent). Counted on the last pass.
   */
  readonly held?: number;
  /**
   * TAX-3: device time of the oldest unsynced command on a B2B (e-invoice)
   * order, or null; `einvoice` is its stage: `warn` from day 3, `block`
   * (B2B sales refused offline) from day 20 (`EINVOICE_OFFLINE_POLICY`).
   */
  readonly oldestB2bPendingAt?: number | null;
  readonly einvoice?: EinvoiceOfflineStage;
}

export interface Readable<T> {
  get(): T;
  /** Svelte store contract: called at once and on every change. */
  subscribe(run: (value: T) => void): () => void;
}

/** One synced command, for echo suppression and the screens. */
export interface SyncedEvent {
  readonly commandId: string;
  readonly kind: string;
  readonly orderId: string | null;
  readonly outcome: string;
  readonly refs?: Record<string, unknown>;
  readonly server?: StoredResult['server'];
  readonly flags?: OfflineFlag[];
  /** Device time the batch went out and came back. */
  readonly sentAt: number;
  readonly answeredAt: number;
}

/**
 * A lock shared with another sender of the same outbox (the Android
 * background drain, NAT-12). `acquire` resolves false while the other side
 * holds it; it is a lease, so a page that dies holding it loses it.
 */
export interface ReplayerLock {
  acquire(): Promise<boolean>;
  release(): Promise<void>;
}

export interface ReplayerOptions {
  readonly store: OutboxStore;
  readonly outbox: Pick<Outbox, 'businessId' | 'refreshOrders'> &
    Partial<Pick<Outbox, 'oldestUnsyncedB2b'>>;
  readonly transport: SyncTransport;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  /** Called for every command the server finished (applied/replayed). */
  readonly onSynced?: (event: SyncedEvent) => void;
  /** Called when a command lands in review (rejected) or failed: ids and code only, never the payload. */
  readonly onRejected?: (rejected: {
    id: string;
    kind: string;
    orderId: string | null;
    code?: string;
  }) => void;
  /** The batch went through: the change-feed cursor after it. */
  readonly onCursor?: (cursor: string) => void;
  /** Telemetry: kind and code only, never the payload (§3.7). */
  readonly onTelemetry?: (event: { type: 'stuck' | 'failed'; kind: string; code?: string }) => void;
  /** Max commands per batch (tests); never above 50. */
  readonly maxBatch?: number;
  /** Taken around every pass when another sender shares the outbox (Android, NAT-12). */
  readonly lock?: ReplayerLock;
  /**
   * LAN-02: true while the outlet hub is authority (or draining) and this
   * device is connected to it: commands it already holds (`HUB_HELD`) are
   * not sent again. False (the hub handed back, or it was lost): they are
   * sent like any other, and come back `replayed` once the hub drained them.
   */
  readonly holdHeld?: () => boolean;
}

export interface Replayer {
  readonly status: Readable<OutboxStatusSnapshot>;
  /** Send now if idle (after a capture, on reconnect). Resolves when this pass ends. */
  kick(): Promise<void>;
  /** Run passes until nothing is sendable or the replayer waits (backoff, pause). */
  drain(): Promise<void>;
  /** Pause / resume (401 → sign-in → `resume()`). */
  pause(): void;
  resume(): void;
  /** Include stuck commands in the next pass (app start, hourly). */
  retryStuck(): void;
  /** The device came online / went offline. Offline skips network attempts. */
  setOnline(online: boolean): void;
  dispose(): void;
}

const BACKOFF_MIN_MS = 1_000;
/** How soon to look again when the other sender holds the lock. */
const LOCK_BUSY_RETRY_MS = 3_000;
const BACKOFF_MAX_MS = 60_000;
const STUCK_RETRY_MS = 60 * 60_000;
/** A whole-request 5xx counts against the one command it carried only if the server is otherwise up. */
const SERVER_UP_WINDOW_MS = 5 * 60_000;
/** Rejections that mean the device did something wrong, not the business rules. */
const DEVICE_BUG_CODES = new Set([
  'IDEMPOTENCY_KEY_REUSED',
  'OFFLINE_SEQ_REPLAYED',
  'OFFLINE_SIGNATURE_INVALID',
  'OFFLINE_ID_CONFLICT',
  'OFFLINE_COMMAND_INVALID',
]);
const FINISHED = new Set(['applied', 'applied_with_flags', 'replayed']);
const BATCH_OVERHEAD = '{"commands":[]}'.length;

interface ResultLike {
  id?: unknown;
  outcome?: unknown;
  code?: unknown;
  message?: unknown;
  refs?: unknown;
  server?: unknown;
  flags?: unknown;
  attempts?: unknown;
  stuck?: unknown;
}

const REF_KEYS = ['orderId', 'orderNumber', 'dailyNumber', 'paymentId', 'invoiceNumber'] as const;

function pickRefs(v: unknown): Record<string, unknown> | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of REF_KEYS) {
    if (typeof o[k] === 'string' || typeof o[k] === 'number') out[k] = o[k];
  }
  return Object.keys(out).length ? out : undefined;
}

function pickServer(v: unknown): StoredResult['server'] | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.total !== 'number' || typeof o.balanceDue !== 'number') return undefined;
  return {
    total: o.total,
    balanceDue: o.balanceDue,
    paymentStatus: String(o.paymentStatus ?? ''),
    status: String(o.status ?? ''),
  };
}

function store<T>(initial: T): Readable<T> & { set(v: T): void } {
  let value = initial;
  const subs = new Set<(v: T) => void>();
  return {
    get: () => value,
    set(v) {
      value = v;
      for (const s of subs) s(v);
    },
    subscribe(run) {
      subs.add(run);
      run(value);
      return () => subs.delete(run);
    },
  };
}

export function createReplayer(opts: ReplayerOptions): Replayer {
  const { store: db, outbox, transport } = opts;
  const businessId = outbox.businessId;
  const scope = { businessId, deviceId: db.deviceId };
  const now = opts.now ?? (() => Date.now());
  const random = opts.random ?? Math.random;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const maxBatch = Math.max(
    1,
    Math.min(OFFLINE_SYNC_LIMITS.maxCommands, opts.maxBatch ?? OFFLINE_SYNC_LIMITS.maxCommands),
  );

  let state: ReplayerState = { kind: 'idle' };
  let online = true;
  let disposed = false;
  let running: Promise<boolean> | null = null;
  let timer: unknown = null;
  let failedBatches = 0;
  let backoffStep = 0;
  let lastSuccessAt: number | null = null;
  let lastSyncAt: number | null = null;
  let cursor: string | null = null;
  let stuckWindow = true; // a fresh start retries stuck commands once
  let heldCount = 0;
  let stuckTimer: unknown = null;
  const armStuckRetry = () => {
    stuckTimer = setTimer(() => {
      if (disposed) return;
      stuckWindow = true;
      armStuckRetry();
      void kick();
    }, STUCK_RETRY_MS);
  };
  armStuckRetry();

  const status = store<OutboxStatusSnapshot>({
    state,
    pending: 0,
    stuck: 0,
    needsReview: 0,
    failed: 0,
    oldestPendingAt: null,
    lastSyncAt: null,
    cursor: null,
  });

  let lastB2b: number | null = null;
  async function publish(): Promise<void> {
    const counts = await db
      .counts(businessId)
      .catch(() => ({}) as Record<string, { count: number; oldest: number }>);
    const c = (s: OutboxStatus) => counts[s]?.count ?? 0;
    const oldest = [counts.pending?.oldest, counts.stuck?.oldest].filter((x): x is number => !!x);
    const unsynced = c('pending') + c('stuck') + c('needs_review') + c('failed');
    // TAX-3: the B2B age needs more reads; publish the counts at once with
    // the last known age, then refine it (never delays the state above).
    if (unsynced === 0) lastB2b = null;
    const oldestB2b = lastB2b;
    status.set({
      state,
      pending: c('pending') + c('stuck'),
      stuck: c('stuck'),
      needsReview: c('needs_review'),
      failed: c('failed'),
      oldestPendingAt: oldest.length ? Math.min(...oldest) : null,
      lastSyncAt,
      cursor,
      held: heldCount,
      oldestB2bPendingAt: oldestB2b,
      einvoice: einvoiceOfflineStage(oldestB2b, now()),
    });
    if (unsynced > 0 && outbox.oldestUnsyncedB2b) {
      const fresh = await outbox.oldestUnsyncedB2b().catch(() => lastB2b);
      lastB2b = fresh;
      const cur = status.get();
      const einvoice = einvoiceOfflineStage(fresh, now());
      if (cur.oldestB2bPendingAt !== fresh || cur.einvoice !== einvoice) {
        status.set({ ...cur, oldestB2bPendingAt: fresh, einvoice });
      }
    }
  }

  const setState = (s: ReplayerState) => {
    state = s;
    void publish();
  };

  function schedule(ms: number) {
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      if (state.kind === 'backoff') state = { kind: 'idle' };
      void kick();
    }, ms);
  }

  function backoff(reason: string) {
    backoffStep += 1;
    const cap = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (backoffStep - 1));
    const wait = Math.max(BACKOFF_MIN_MS, Math.floor(random() * cap));
    setState({ kind: 'backoff', until: now() + wait, reason });
    schedule(wait);
  }

  /** The next batch: seq order, never skipping a command the server hasn't seen. */
  async function nextBatch(): Promise<{ batch: OutboxRow[]; allStuckIncluded: boolean }> {
    const rows = await db.unfinished(businessId, 500);
    const size = failedBatches >= 2 ? 1 : maxBatch;
    const unfinished = new Set(rows.map((r) => r.id));
    const batch: OutboxRow[] = [];
    const inBatch = new Set<string>();
    let bytes = BATCH_OVERHEAD;
    const holdHeld = opts.holdHeld?.() === true;
    heldCount = rows.filter((r) => r.lastCode === HUB_HELD_CODE).length;
    for (const row of rows) {
      // LAN-02: already with the hub while it is authority.
      if (holdHeld && row.lastCode === HUB_HELD_CODE) continue;
      const hold =
        row.seen &&
        ((row.status === 'stuck' && !stuckWindow) ||
          // Seen and still waiting on a parent that isn't going out with it.
          row.dependsOn.some((d) => unfinished.has(d) && !inBatch.has(d)));
      if (hold) continue;
      const cost = row.canonical.length + 1;
      if (
        batch.length >= size ||
        (batch.length > 0 && bytes + cost > OFFLINE_SYNC_LIMITS.maxBatchBytes)
      ) {
        break;
      }
      batch.push(row);
      inBatch.add(row.id);
      bytes += cost;
    }
    const allStuckIncluded = rows.every((r) => r.status !== 'stuck' || inBatch.has(r.id));
    return { batch, allStuckIncluded };
  }

  async function handleResults(
    batch: OutboxRow[],
    results: ResultLike[],
    sentAt: number,
  ): Promise<boolean> {
    const answeredAt = now();
    const byId = new Map(batch.map((r) => [r.id, r]));
    const steps: BridgeStep[] = [];
    const touched = new Set<string>();
    const events: SyncedEvent[] = [];
    const rejected: [OutboxRow, string | undefined][] = [];
    let progress = false;
    const seenIds = new Set<string>();
    for (const res of results) {
      const id = typeof res.id === 'string' ? res.id.toLowerCase() : '';
      const row = byId.get(id);
      if (!row || seenIds.has(id)) continue;
      seenIds.add(id);
      const outcome = String(res.outcome ?? '');
      const code = typeof res.code === 'string' ? res.code : undefined;
      // Only the fields the device needs are kept (never anything else a
      // future server answer may carry).
      const flags = Array.isArray(res.flags)
        ? (res.flags as unknown[]).filter((f): f is OfflineFlag =>
            (OFFLINE_FLAGS as readonly unknown[]).includes(f),
          )
        : undefined;
      const refs = pickRefs(res.refs);
      const server = pickServer(res.server);
      const result: StoredResult = {
        outcome,
        at: answeredAt,
        ...(code && { code }),
        ...(typeof res.message === 'string' && { message: res.message.slice(0, 300) }),
        ...(refs && { refs }),
        ...(server && { server }),
        ...(flags?.length && { flags }),
      };
      if (row.orderId) touched.add(row.orderId);
      if (FINISHED.has(outcome)) {
        progress = true;
        steps.push(
          outboxSteps.mark(row.id, scope, {
            status: 'synced',
            code: code ?? null,
            result: JSON.stringify(result),
            seen: true,
            failures: 0,
            syncedAt: answeredAt,
            now: answeredAt,
          }),
        );
        events.push({
          commandId: row.id,
          kind: row.kind,
          orderId:
            (typeof refs?.orderId === 'string' ? refs.orderId.toLowerCase() : null) ?? row.orderId,
          outcome,
          ...(refs && { refs }),
          ...(server && { server }),
          ...(flags && { flags }),
          sentAt,
          answeredAt,
        });
      } else if (outcome === 'deferred') {
        steps.push(
          outboxSteps.mark(row.id, scope, {
            status: 'pending',
            code: code ?? 'DEPENDENCY_PENDING',
            result: null,
            seen: true,
            failures: row.failures,
            syncedAt: null,
            now: answeredAt,
          }),
        );
      } else if (outcome === 'retry') {
        const failures = typeof res.attempts === 'number' ? res.attempts : row.failures + 1;
        const stuck = res.stuck === true;
        if (stuck && row.status !== 'stuck')
          opts.onTelemetry?.({ type: 'stuck', kind: row.kind, ...(code && { code }) });
        steps.push(
          outboxSteps.mark(row.id, scope, {
            status: stuck ? 'stuck' : 'pending',
            code: code ?? 'OFFLINE_COMMAND_FAILED',
            result: null,
            seen: true,
            failures,
            syncedAt: null,
            now: answeredAt,
          }),
        );
      } else if (outcome === 'rejected') {
        progress = true;
        const bug = !!code && DEVICE_BUG_CODES.has(code);
        if (bug) opts.onTelemetry?.({ type: 'failed', kind: row.kind, ...(code && { code }) });
        steps.push(
          outboxSteps.mark(row.id, scope, {
            status: bug ? 'failed' : 'needs_review',
            code: code ?? 'OFFLINE_COMMAND_REJECTED',
            result: JSON.stringify(result),
            // Shape and signature refusals happen before the chain check.
            seen: !bug,
            failures: 0,
            syncedAt: null,
            now: answeredAt,
          }),
        );
        rejected.push([row, code]);
      }
      // Anything else (an unknown outcome) leaves the row as it was.
    }
    await db.batch(steps);
    if (touched.size) await outbox.refreshOrders(touched);
    for (const e of events) opts.onSynced?.(e);
    for (const [row, code] of rejected) {
      opts.onRejected?.({
        id: row.id,
        kind: row.kind,
        orderId: row.orderId,
        ...(code && { code }),
      });
    }
    if (progress) {
      lastSuccessAt = answeredAt;
      lastSyncAt = answeredAt;
    }
    return progress;
  }

  /** Record a whole-request server failure against a single-command batch (§3.7 poison). */
  async function countRequestFailure(batch: OutboxRow[]): Promise<void> {
    if (batch.length !== 1) return;
    const row = batch[0]!;
    if (lastSuccessAt === null || now() - lastSuccessAt > SERVER_UP_WINDOW_MS) return;
    const failures = row.failures + 1;
    const stuck = failures >= OFFLINE_SYNC_LIMITS.stuckAfterFailures;
    if (stuck) opts.onTelemetry?.({ type: 'stuck', kind: row.kind, code: 'HTTP_5XX' });
    await db.batch([
      outboxSteps.mark(row.id, scope, {
        status: stuck ? 'stuck' : row.status,
        code: 'OFFLINE_COMMAND_FAILED',
        result: null,
        seen: row.seen,
        failures,
        syncedAt: null,
        now: now(),
      }),
    ]);
  }

  /** One pass under the shared lock, when there is one. */
  async function pass(): Promise<boolean> {
    if (disposed || !online) return false;
    if (state.kind === 'paused' || state.kind === 'stopped') return false;
    if (state.kind === 'backoff' && state.until > now()) return false;
    const lock = opts.lock;
    if (!lock) return passUnlocked();
    if (!(await lock.acquire())) {
      // The background drain is sending these rows right now: look again
      // shortly (its answers land in the same table). Not a failure.
      setState({ kind: 'backoff', until: now() + LOCK_BUSY_RETRY_MS, reason: 'busy' });
      schedule(LOCK_BUSY_RETRY_MS);
      return false;
    }
    try {
      return await passUnlocked();
    } finally {
      await lock.release().catch(() => undefined);
    }
  }

  /** One pass: one batch. True when there may be more to send at once. */
  async function passUnlocked(): Promise<boolean> {
    const { batch, allStuckIncluded } = await nextBatch();
    // The stuck retry window closes once every stuck command went out once.
    if (allStuckIncluded) stuckWindow = false;
    if (batch.length === 0) {
      setState({ kind: 'idle' });
      return false;
    }
    setState({ kind: 'sending', count: batch.length });
    const body = `{"commands":[${batch.map((r) => r.canonical).join(',')}]}`;
    const sentAt = now();
    let res: SyncHttpResponse;
    try {
      res = await transport.send(businessId, body);
    } catch {
      failedBatches += 1;
      backoff('network');
      return false;
    }
    const code = (res.body as { code?: unknown } | null)?.code;
    if (res.status === 401) {
      setState({ kind: 'paused', reason: 'unauthorized' });
      return false;
    }
    if (
      res.status === 403 &&
      (code === 'DEVICE_REVOKED' || code === 'OFFLINE_SYNC_DEVICE_INELIGIBLE')
    ) {
      // A revoked device stops for good; an ineligible session (a support
      // session, another device's session) waits for the right sign-in.
      if (code === 'DEVICE_REVOKED') setState({ kind: 'stopped', reason: 'device_revoked' });
      else setState({ kind: 'paused', reason: 'unauthorized' });
      return false;
    }
    if (res.status === 426) {
      setState({ kind: 'paused', reason: 'client_too_old' });
      return false;
    }
    if (
      res.status === 202 &&
      isHubHeldAnswer(
        res.body,
        batch.map((r) => r.id),
      )
    ) {
      // LAN-02: the outlet hub is authority and holds them in its durable
      // outbox. Still pending here (not on the cloud): never synced, never
      // dropped; not sent again while the hub stays authority.
      const at = now();
      await db.batch(
        batch.map((row) =>
          outboxSteps.mark(row.id, scope, {
            status: row.status === 'stuck' ? 'pending' : row.status,
            code: HUB_HELD_CODE,
            result: null,
            seen: row.seen,
            failures: row.failures,
            syncedAt: null,
            now: at,
          }),
        ),
      );
      failedBatches = 0;
      backoffStep = 0;
      setState({ kind: 'idle' });
      return true;
    }
    if (res.status === 400 && code === 'OFFLINE_BATCH_INVALID') {
      if (batch.length > 1) {
        failedBatches = 2; // shrink to one command and try again
        return true;
      }
      // One command the server can't take even alone: a device bug. Park it
      // as failed so it doesn't block everything after it.
      const row = batch[0]!;
      opts.onTelemetry?.({ type: 'failed', kind: row.kind, code: 'OFFLINE_BATCH_INVALID' });
      await db.batch([
        outboxSteps.mark(row.id, scope, {
          status: 'failed',
          code: 'OFFLINE_BATCH_INVALID',
          result: JSON.stringify({ outcome: 'rejected', at: now(), code: 'OFFLINE_BATCH_INVALID' }),
          seen: false,
          failures: 0,
          syncedAt: null,
          now: now(),
        }),
      ]);
      opts.onRejected?.({
        id: row.id,
        kind: row.kind,
        orderId: row.orderId,
        code: 'OFFLINE_BATCH_INVALID',
      });
      failedBatches = 0;
      return true;
    }
    if (res.status !== 200 && res.status !== 201) {
      failedBatches += 1;
      if (res.status >= 500) await countRequestFailure(batch);
      backoff(res.status === 429 ? 'rate_limited' : `http_${res.status}`);
      return false;
    }
    const body200 = res.body as { results?: unknown; cursor?: unknown } | null;
    const results = Array.isArray(body200?.results) ? (body200!.results as ResultLike[]) : [];
    if (typeof body200?.cursor === 'string') {
      cursor = body200.cursor;
      opts.onCursor?.(cursor);
    }
    const progress = await handleResults(batch, results, sentAt);
    if (progress) {
      failedBatches = 0;
      backoffStep = 0;
      setState({ kind: 'idle' });
      return true;
    }
    // Everything deferred or retried: wait before asking again.
    failedBatches += results.some((r) => r.outcome === 'retry') ? 1 : 0;
    backoff('no_progress');
    return false;
  }

  function kick(): Promise<void> {
    if (running) return running.then(() => undefined);
    running = (async () => {
      let more = true;
      let guard = 0;
      try {
        while (more && guard++ < 1000) more = await pass();
      } catch {
        // A local store failure: try again later, never lose the rows.
        backoff('local_store');
      }
      return more;
    })().finally(() => {
      running = null;
      void publish();
    });
    return running.then(() => undefined);
  }

  return {
    status,
    kick,
    async drain() {
      await kick();
    },
    pause() {
      setState({ kind: 'paused', reason: 'manual' });
    },
    resume() {
      if (state.kind === 'stopped') return;
      backoffStep = 0;
      failedBatches = 0;
      setState({ kind: 'idle' });
      void kick();
    },
    retryStuck() {
      stuckWindow = true;
      void kick();
    },
    setOnline(next) {
      online = next;
      if (next) {
        if (state.kind === 'backoff') state = { kind: 'idle' };
        void kick();
      }
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimer(timer);
      if (stuckTimer !== null) clearTimer(stuckTimer);
      timer = null;
    },
  };
}

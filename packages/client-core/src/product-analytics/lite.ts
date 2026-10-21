import type { AnalyticsTransport, ProductGroupProps, ProductPersonProps } from './facade';
import type { CaptureLike } from './sanitize';

/**
 * The lite transport (PostHog plan §1.1, decision 2026-10-21): no SDK, no
 * storage, about a kilobyte. Events go in small batches to PostHog's capture
 * API (`POST <host>/batch/`, `{ api_key, batch: [{ event, distinct_id,
 * properties, timestamp }] }`) with `fetch(keepalive)`.
 *
 * The Android app uses it instead of posthog-js (the SDK's start-up and
 * timers cost too much on a low-end tablet; the full SDK loads there only
 * when the `replay_android` flag is on). Guest and marketing pages get it in
 * PR 5.
 *
 * - Every event goes through `sanitize` (the same `sanitizeEvent` as the
 *   SDK's `before_send`); a null drops it.
 * - Bounded: at most `maxQueue` events wait; a batch is at most `maxBatch`.
 *   Sent every `flushMs`, when a batch fills, and when the page hides.
 * - Offline (`online()` false at send time) a batch is dropped, not kept;
 *   a failed send is dropped too (no retries, no storage).
 * - Nothing without a person: events before `identify` are dropped.
 */

export interface LiteTransportOptions {
  /** The project key (`phc_…`). */
  readonly key: string;
  /** PostHog's capture origin (`https://eu.i.posthog.com`) or `<origin>/ingest`. */
  readonly host: string;
  readonly sanitize: (event: CaptureLike) => CaptureLike | null;
  readonly online: () => boolean;
  readonly fetch?: typeof fetch;
  readonly flushMs?: number;
  readonly maxBatch?: number;
  readonly maxQueue?: number;
  /** `$lib` on every event. */
  readonly lib?: string;
  /** Subscribe to "the page is hiding" (default: `visibilitychange` → hidden). */
  readonly onHidden?: (flush: () => void) => () => void;
  readonly random?: () => number;
  readonly now?: () => number;
}

export interface LiteTransport extends AnalyticsTransport {
  /** Send what is queued now. */
  flush(): Promise<void>;
  /** Events waiting (tests). */
  readonly queued: number;
  dispose(): void;
}

const SESSION_IDLE_MS = 30 * 60_000;

/** A UUIDv7 (PostHog's session and event ids are v7). */
export function uuidv7(now: number, random: () => number = Math.random): string {
  const hex = now.toString(16).padStart(12, '0').slice(-12);
  const r = (n: number) =>
    Array.from({ length: n }, () => Math.floor(random() * 16).toString(16)).join('');
  const variant = (8 + Math.floor(random() * 4)).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${r(3)}-${variant}${r(3)}-${r(12)}`;
}

function defaultOnHidden(flush: () => void): () => void {
  if (typeof document === 'undefined') return () => undefined;
  const listener = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
}

export function createLiteTransport(opts: LiteTransportOptions): LiteTransport {
  const send = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = opts.now ?? Date.now;
  const random = opts.random ?? Math.random;
  const flushMs = opts.flushMs ?? 10_000;
  const maxBatch = opts.maxBatch ?? 20;
  const maxQueue = opts.maxQueue ?? 100;
  const endpoint = `${opts.host.replace(/\/+$/, '')}/batch/`;

  let queue: CaptureLike[] = [];
  let distinctId: string | null = null;
  let groups: Record<string, string> | null = null;
  let stopped = false;
  let session = { id: uuidv7(now(), random), last: now() };
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sessionId = () => {
    const t = now();
    if (t - session.last > SESSION_IDLE_MS) session = { id: uuidv7(t, random), last: t };
    session.last = t;
    return session.id;
  };

  function enqueue(event: string, props: Record<string, unknown>, at: Date) {
    if (stopped || !distinctId) return;
    const loc = typeof location === 'undefined' ? null : location;
    const sanitized = opts.sanitize({
      event,
      timestamp: at.toISOString(),
      uuid: uuidv7(at.getTime(), random),
      properties: {
        ...props,
        distinct_id: distinctId,
        $lib: opts.lib ?? 'luna-lite',
        $session_id: sessionId(),
        $process_person_profile: true,
        ...(groups && { $groups: groups }),
        ...(loc && { $current_url: loc.href }),
      },
    });
    if (!sanitized) return;
    queue.push(sanitized);
    if (queue.length > maxQueue) queue = queue.slice(-maxQueue);
    if (queue.length >= maxBatch) void flush();
    else timer ??= setTimeout(() => void flush(), flushMs);
  }

  async function flush(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!queue.length) return;
    const pending = queue;
    queue = [];
    if (!opts.online()) return;
    for (let i = 0; i < pending.length; i += maxBatch) {
      const batch = pending.slice(i, i + maxBatch).map(({ uuid, ...e }) => ({
        ...e,
        ...(uuid && { uuid }),
        distinct_id: e.properties.distinct_id,
      }));
      try {
        await send(endpoint, {
          method: 'POST',
          keepalive: true,
          credentials: 'omit',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ api_key: opts.key, batch }),
        });
      } catch {
        // Dropped: product analytics never retries or stores.
      }
    }
  }

  const offHidden = (opts.onHidden ?? defaultOnHidden)(() => void flush());

  return {
    get queued() {
      return queue.length;
    },
    capture: enqueue,
    identify(userId: string, person: ProductPersonProps) {
      distinctId = userId;
      enqueue('$identify', { $set: { ...person } }, new Date(now()));
    },
    group(businessId: string, props: ProductGroupProps) {
      groups = { business: businessId };
      enqueue(
        '$groupidentify',
        { $group_type: 'business', $group_key: businessId, $group_set: { ...props } },
        new Date(now()),
      );
    },
    reset() {
      queue = [];
      distinctId = null;
      groups = null;
      session = { id: uuidv7(now(), random), last: now() };
    },
    optOut() {
      this.reset();
      stopped = true;
    },
    optIn() {
      stopped = false;
    },
    flush,
    dispose() {
      if (timer) clearTimeout(timer);
      timer = null;
      queue = [];
      offHidden();
    },
  };
}

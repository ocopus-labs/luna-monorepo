import type { QueryClient, QueryKey } from '@tanstack/query-core';
import { inventoryKeys } from '../inventory/api';
import { ordersKeys } from '../orders/api';
import { posKeys } from '../pos/api';
import { floorKeys, tablesKeys } from '../tables/api';
import type { ChangeFeedEntry } from './changes';
import { changeCursorUsable } from './changes';
import type { ReadFreshness } from './persist';
import type { SyncState, SyncStateDiff, TimedSyncState } from './sync-state';
import { diffSyncState } from './sync-state';
import { m } from '@ocopus/i18n/messages';
import { uiDateLocale } from '../format/date';

/**
 * Freshness (READ-04/05, read-layer-brief §5): what a device does when it
 * comes back (reconnect catch-up from `sync-state`), how often it checks in
 * the background (§5.7), and the honest "saved 10:42" label (§5.5).
 */

const S = 1000;
const M = 60 * S;
const H = 60 * M;

// ── Reconnect catch-up (§5.3) ─────────────────────────────────────────────

export interface CatchUpStep {
  readonly key: QueryKey;
  /** Why it is in the plan (tests, logging). */
  readonly reason: 'volatile' | 'menu' | 'stock' | 'floor' | 'stations' | 'settings' | 'feed';
}

/**
 * The refetch plan after a reconnect, in priority order: the volatile
 * families (open orders, KDS boards, tables) always — they change too fast
 * for a version to save anything — then only the stable families whose
 * version moved. Settings and capability moves are handled by the caller
 * (the context reload); `posKeys.settings` (the tender list) joins the plan
 * when `paymentMethods` moved.
 */
export function planCatchUp(businessId: string, diff: SyncStateDiff): CatchUpStep[] {
  const steps: CatchUpStep[] = [
    { key: posKeys.openOrders(businessId), reason: 'volatile' },
    { key: ['biz', businessId, 'orders', 'kds'], reason: 'volatile' },
    { key: posKeys.tables(businessId), reason: 'volatile' },
    { key: tablesKeys.list(businessId), reason: 'volatile' },
  ];
  if (diff.menu) steps.push({ key: posKeys.menu(businessId), reason: 'menu' });
  steps.push({ key: inventoryKeys.stockStates(businessId), reason: 'stock' });
  if (diff.floorAreas.length) steps.push({ key: floorKeys.areas(businessId), reason: 'floor' });
  if (diff.stations) steps.push({ key: ordersKeys.stations(businessId), reason: 'stations' });
  if (diff.settings.includes('paymentMethods')) {
    steps.push({ key: posKeys.settings(businessId), reason: 'settings' });
  }
  return steps;
}

/**
 * The refetch plan from the change feed (OFF-02c, offline-write-brief §5.5):
 * instead of refetching every volatile family after a reconnect, only the
 * families the feed says moved, plus whatever the versions say (menu, floor,
 * stations, tender settings). A device back from two hours offline with
 * nothing changed makes one feed read and no refetch.
 */
export function planFromChanges(
  businessId: string,
  changes: readonly Pick<ChangeFeedEntry, 'entity'>[],
  diff: SyncStateDiff,
): CatchUpStep[] {
  const moved = new Set(changes.map((c) => c.entity));
  const steps: CatchUpStep[] = [];
  if (moved.has('order')) {
    steps.push({ key: posKeys.openOrders(businessId), reason: 'feed' });
    steps.push({ key: ['biz', businessId, 'orders', 'kds'], reason: 'feed' });
  }
  if (moved.has('table')) {
    steps.push({ key: posKeys.tables(businessId), reason: 'feed' });
    steps.push({ key: tablesKeys.list(businessId), reason: 'feed' });
  }
  if (diff.menu || moved.has('menu')) steps.push({ key: posKeys.menu(businessId), reason: 'menu' });
  if (moved.has('stock'))
    steps.push({ key: inventoryKeys.stockStates(businessId), reason: 'stock' });
  if (diff.floorAreas.length || moved.has('floor')) {
    steps.push({ key: floorKeys.areas(businessId), reason: 'floor' });
  }
  if (diff.stations) steps.push({ key: ordersKeys.stations(businessId), reason: 'stations' });
  if (diff.settings.includes('paymentMethods')) {
    steps.push({ key: posKeys.settings(businessId), reason: 'settings' });
  }
  return steps;
}

/**
 * Run a plan: active queries refetch, at most `concurrency` at a time in
 * plan order; inactive ones are only marked stale (they refetch on next
 * use). Resolves with the number of requests made.
 */
export async function runCatchUp(
  queryClient: QueryClient,
  steps: readonly CatchUpStep[],
  concurrency = 3,
): Promise<number> {
  const jobs: (() => Promise<void>)[] = [];
  let requests = 0;
  for (const step of steps) {
    const active = queryClient.getQueryCache().findAll({ queryKey: step.key, type: 'active' });
    if (active.length === 0) {
      void queryClient.invalidateQueries({ queryKey: step.key, refetchType: 'none' });
      continue;
    }
    for (const q of active) {
      jobs.push(async () => {
        requests += 1;
        await queryClient
          .refetchQueries({ queryKey: q.queryKey, exact: true, type: 'active' })
          .catch(() => undefined);
      });
    }
  }
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++]!;
      await job();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, worker));
  return requests;
}

/** 0–3 s, plus 0–2 s more in a hidden tab: ten tills behind one NAT don't stampede (§5.3). */
export function catchUpJitterMs(hidden: boolean, random: () => number = Math.random): number {
  return Math.floor(random() * 3 * S + (hidden ? random() * 2 * S : 0));
}

// ── The background controller (§5.3, §5.7) ────────────────────────────────

export type LiveState = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'offline' | 'refused';

export interface FreshnessOptions {
  readonly queryClient: QueryClient;
  readonly businessId: () => string | null;
  readonly fetchSyncState: (businessId: string) => Promise<TimedSyncState>;
  /** Server − device clock (the read cache's skew). */
  readonly onSkew?: (ms: number) => void;
  /** Settings sections moved (the context reload, open forms). */
  readonly onSettingsMoved?: (sections: readonly string[]) => void;
  /** The caller's capability set moved: reload the context (its reconcile wipes). */
  readonly onCapabilitiesMoved?: () => void;
  /** An old cached shell must reload (`client.minVersion`). */
  readonly onClientTooOld?: (minVersion: string) => void;
  readonly hidden?: () => boolean;
  readonly random?: () => number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly now?: () => number;
  /**
   * The change feed (OFF-02c): where this device's cursor stands per
   * business, and how to read the feed. Without it a reconnect refetches
   * every volatile family as before.
   */
  readonly changes?: ChangeFeedPort;
}

export interface ChangeFeedPort {
  /** The cursor this device last caught up to for the business, or null. */
  read(businessId: string): Promise<string | null>;
  write(businessId: string, cursor: string): Promise<void>;
  /** `drainChanges` bound to the client. */
  drain(
    businessId: string,
    since: string,
  ): Promise<
    | {
        readonly kind: 'done';
        readonly cursor: string;
        readonly changes: readonly ChangeFeedEntry[];
        readonly more: boolean;
      }
    | { readonly kind: 'expired' }
  >;
}

/** §5.7: stable families are checked this often while live, and while not. */
export const SYNC_CHECK_LIVE_MS = 30 * M;
export const SYNC_CHECK_NOT_LIVE_MS = 60 * S;
/** Focus after this long hidden runs a check. */
export const SYNC_CHECK_AFTER_HIDDEN_MS = 10 * M;

export interface FreshnessController {
  /** Feed the socket state; a move back to `live` runs the catch-up. */
  setLive(state: LiveState): void;
  /** The browser came back online. */
  online(): void;
  /** Visibility changed (`document.visibilityState`). */
  visibility(visible: boolean): void;
  /** Check now (boot): baseline + skew, refetching what moved since the last look. */
  check(reason?: 'boot' | 'reconnect' | 'cadence' | 'focus'): Promise<CatchUpResult | null>;
  /** The business changed or the shell unmounted. */
  reset(): void;
  dispose(): void;
}

export interface CatchUpResult {
  readonly diff: SyncStateDiff;
  readonly requests: number;
  /** How the volatile families were caught up on a reconnect. */
  readonly via?: 'feed' | 'refetch';
}

export function createFreshness(opts: FreshnessOptions): FreshnessController {
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const now = opts.now ?? Date.now;
  let last: { businessId: string; state: SyncState } | null = null;
  let live: LiveState = 'idle';
  let cadence: unknown = null;
  let jitter: unknown = null;
  let hiddenAt: number | null = null;
  let running: Promise<CatchUpResult | null> | null = null;
  let disposed = false;

  const schedule = () => {
    if (cadence !== null) clearTimer(cadence);
    if (disposed) return;
    cadence = setTimer(
      () => {
        cadence = null;
        void check('cadence').finally(schedule);
      },
      live === 'live' ? SYNC_CHECK_LIVE_MS : SYNC_CHECK_NOT_LIVE_MS,
    );
  };

  const check = (reason: 'boot' | 'reconnect' | 'cadence' | 'focus' = 'boot') => {
    if (running) return running;
    const businessId = opts.businessId();
    if (!businessId || disposed) return Promise.resolve(null);
    running = (async (): Promise<CatchUpResult | null> => {
      try {
        const { state, skewMs } = await opts.fetchSyncState(businessId);
        opts.onSkew?.(skewMs);
        if (opts.businessId() !== businessId) return null;
        if (state.client?.minVersion) opts.onClientTooOld?.(state.client.minVersion);
        const prev = last && last.businessId === businessId ? last.state : null;
        last = { businessId, state };
        const feed = opts.changes;
        const head = state.changes;
        // First look this session: restored queries already refetch on their
        // own (persistentQuery), so only a reconnect plans the volatile set.
        // The feed cursor starts from here (taken before those refetches land).
        if (!prev && reason !== 'reconnect') {
          if (feed && head) await feed.write(businessId, head.cursor).catch(() => undefined);
          return { diff: diffSyncState(state, state), requests: 0 };
        }
        const diff = diffSyncState(prev, state);
        if (diff.capabilities && prev) opts.onCapabilitiesMoved?.();
        if (diff.settings.length && prev) opts.onSettingsMoved?.(diff.settings);
        // A cadence/focus check (not a reconnect) only follows versions.
        if (reason === 'cadence' || reason === 'focus') {
          const steps = planCatchUp(businessId, diff).filter(
            (s) => s.reason !== 'volatile' && s.reason !== 'stock',
          );
          const requests = await runCatchUp(opts.queryClient, steps);
          return { diff, requests };
        }
        // A reconnect: through the feed when this device's cursor is still
        // served (§5.5), else refetch every volatile family and restart the
        // cursor from this sync-state (taken before the refetch).
        if (feed && head) {
          const stored = await feed.read(businessId).catch(() => null);
          if (changeCursorUsable(stored, head.minCursor)) {
            const drained = await feed.drain(businessId, stored!).catch(() => null);
            if (drained?.kind === 'done' && !drained.more) {
              if (opts.businessId() !== businessId) return null;
              const requests = await runCatchUp(
                opts.queryClient,
                planFromChanges(businessId, drained.changes, diff),
              );
              await feed.write(businessId, drained.cursor).catch(() => undefined);
              return { diff, requests, via: 'feed' };
            }
          }
          const requests = await runCatchUp(opts.queryClient, planCatchUp(businessId, diff));
          await feed.write(businessId, head.cursor).catch(() => undefined);
          return { diff, requests, via: 'refetch' };
        }
        const requests = await runCatchUp(opts.queryClient, planCatchUp(businessId, diff));
        return { diff, requests, via: 'refetch' };
      } catch {
        return null;
      } finally {
        running = null;
      }
    })();
    return running;
  };

  const reconnect = () => {
    if (jitter !== null || disposed) return;
    jitter = setTimer(
      () => {
        jitter = null;
        void check('reconnect');
      },
      catchUpJitterMs(opts.hidden?.() ?? false, opts.random),
    );
  };

  return {
    setLive(state) {
      const was = live;
      live = state;
      if (state === 'live' && (was === 'reconnecting' || was === 'offline')) reconnect();
      if ((state === 'live') !== (was === 'live')) schedule();
    },
    online() {
      reconnect();
    },
    visibility(visible) {
      if (!visible) {
        hiddenAt = now();
        return;
      }
      const away = hiddenAt === null ? 0 : now() - hiddenAt;
      hiddenAt = null;
      if (away > SYNC_CHECK_AFTER_HIDDEN_MS) void check('focus');
    },
    check,
    reset() {
      last = null;
      if (jitter !== null) clearTimer(jitter);
      jitter = null;
    },
    dispose() {
      disposed = true;
      if (cadence !== null) clearTimer(cadence);
      if (jitter !== null) clearTimer(jitter);
      cadence = jitter = null;
    },
  };
}

// ── The "saved 10:42" label (§5.5, D-R9) ──────────────────────────────────

/** A visible class-A family on a screen. */
export interface VisibleFamily {
  readonly volatile: boolean;
  readonly freshness?: ReadFreshness;
  /** The last refetch failed (data still shown). */
  readonly failed?: boolean;
}

export interface SavedLabelInput {
  readonly live: boolean;
  readonly families: readonly VisibleFamily[];
  /** When this screen booted (tab-local ms). */
  readonly bootAt: number;
  /** Tab-local now. */
  readonly now: number;
  /** Server − device ms (freshness times are server-adjusted). */
  readonly skewMs?: number;
  readonly timeZone: string;
}

export interface SavedLabel {
  /** For the connection indicator: "Offline · saved 10:42". */
  readonly text: string;
  /** Escalated to a quiet inline note above the section (§5.5). */
  readonly note: string | null;
}

export const SAVED_GRACE_MS = 2_500;
const QUIET = { volatile: 60 * S, stable: 10 * M } as const;
const ESCALATE = { volatile: 30 * M, stable: 6 * H } as const;

function clock(at: number, now: number, timeZone: string): string {
  const fmt = (d: number, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat('en-IN', { timeZone, ...o }).format(d);
  const time = fmt(at, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const day = (d: number) => fmt(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
  if (day(at) === day(now)) return time;
  if (day(at) === day(now - 24 * H)) return m.offline_cc_saved_yesterday({ time });
  const date = new Intl.DateTimeFormat(uiDateLocale(), { timeZone, day: 'numeric', month: 'short' });
  return `${date.format(at)} ${time}`;
}

/** The label for the screen's connection indicator, or null for none. */
export function savedLabel(input: SavedLabelInput): SavedLabel | null {
  const skew = input.skewMs ?? 0;
  const serverNow = input.now + skew;
  const loaded = input.families.filter((f) => f.freshness);
  if (loaded.length === 0) return null;
  const anyFailed = loaded.some((f) => f.failed);
  const anyPersisted = loaded.some((f) => f.freshness!.source === 'persisted');
  if (input.live && !anyFailed && !anyPersisted) return null;
  // Boot grace: a normal warm boot never flashes a label.
  if (input.now - input.bootAt < SAVED_GRACE_MS && !anyFailed) return null;

  let unknown = false;
  let oldest: { at: number; volatile: boolean } | null = null;
  let quiet = false;
  let escalate = false;
  for (const f of loaded) {
    const fr = f.freshness!;
    if (fr.unknownAge) {
      unknown = true;
      quiet = true;
      continue;
    }
    const age = serverNow - fr.at;
    const kind = f.volatile ? 'volatile' : 'stable';
    if (age > QUIET[kind]) quiet = true;
    if (age > ESCALATE[kind]) escalate = true;
    if (!oldest || fr.at < oldest.at) oldest = { at: fr.at, volatile: f.volatile };
  }
  if (!quiet) return null;
  if (input.live && !anyFailed && !anyPersisted) return null;
  const when = unknown || !oldest ? null : clock(oldest.at, serverNow, input.timeZone);
  const text = input.live
    ? when
      ? m.offline_cc_saved_not_updated({ when })
      : m.offline_cc_saved_not_updated_earlier()
    : when
      ? m.offline_cc_saved_offline({ when })
      : m.offline_cc_saved_offline_earlier();
  const note = escalate
    ? when
      ? m.offline_cc_saved_note({ when })
      : m.offline_cc_saved_note_earlier()
    : null;
  return { text, note };
}

/**
 * The order board's client logic (public-display-tracking-brief §4.1),
 * framework-free so it is unit-tested with an injected clock:
 *
 * - the ready window on the screen's own clock, corrected by `serverTime`;
 * - the ready takeover queue (6 s, then 4 s each, at most 3, bursts skipped);
 * - freshness thresholds (stale at 30 s, very stale at 2 min);
 * - ping coalescing (many `display:changed` → one refetch);
 * - jittered backoff and the daily kiosk reload.
 */

import { ApiError } from '@ocopus/contract';
import { readStored, writeStored, STORAGE_KEYS, type StorageAreas } from '../storage/registry';
import type { DisplayQueueOrder } from './model';

// ── Why a board can't show numbers (§4.1.6) ─────────────────────────────

/**
 * `not-found`: unknown slug or the public board is off (indistinguishable,
 * BE-PUB-01); `unavailable`: suspended or deleted; `maintenance`: platform
 * maintenance (D16). Anything else is a failed poll: keep the last numbers
 * and try again at the next interval.
 */
export type BoardBlock = 'not-found' | 'unavailable' | 'maintenance';

export function boardBlockOfError(err: unknown): BoardBlock | null {
  if (!(err instanceof ApiError)) return null;
  if (err.status === 503 && err.code === 'MAINTENANCE') return 'maintenance';
  if (err.code === 'BUSINESS_SUSPENDED' || err.code === 'BUSINESS_DELETED') return 'unavailable';
  if (err.status === 404) return 'not-found';
  return null;
}

/** The same, from a `join:display` refusal or a handshake error. */
export function boardBlockOfSocket(
  refusal: string | null,
  connectError: string | null,
): BoardBlock | null {
  if (connectError === 'MAINTENANCE' || refusal === 'MAINTENANCE') return 'maintenance';
  if (refusal === 'NOT_FOUND') return 'not-found';
  if (refusal === 'BUSINESS_SUSPENDED' || refusal === 'BUSINESS_DELETED') return 'unavailable';
  return null;
}

/** How often a blocked board looks again: the owner may be turning it on. */
export function boardBlockRetryMs(block: BoardBlock): number {
  return block === 'unavailable' ? 5 * 60_000 : 60_000;
}

// ── Clock and ready window ───────────────────────────────────────────────

/**
 * How far the screen's clock is behind the server's, in ms (positive = the
 * screen is slow). `receivedAt` is the screen's clock when the response
 * arrived. Zero when the server time is missing or unreadable.
 */
export function clockOffset(serverTime: string | null, receivedAt: number): number {
  if (!serverTime) return 0;
  const server = Date.parse(serverTime);
  return Number.isNaN(server) ? 0 : server - receivedAt;
}

const READY = new Set(['ready', 'serving']);
const PREPARING = new Set(['active', 'preparing']);

export function isReadyStatus(status: string): boolean {
  return READY.has(status);
}
export function isPreparingStatus(status: string): boolean {
  return PREPARING.has(status);
}

/**
 * Still on the public board? The server already filtered at fetch time
 * (BE-PUB-03); between fetches the screen drops an order on its own clock,
 * corrected by `offsetMs`, so it leaves on time even on a TV whose clock is
 * hours out.
 */
export function inReadyWindow(
  order: Pick<DisplayQueueOrder, 'status' | 'readyAt'>,
  windowMinutes: number,
  screenNow: number,
  offsetMs: number,
): boolean {
  if (!isReadyStatus(order.status)) return false;
  if (!order.readyAt) return true;
  const readyAt = Date.parse(order.readyAt);
  if (Number.isNaN(readyAt)) return true;
  return screenNow + offsetMs - readyAt < windowMinutes * 60_000;
}

/** Preparing oldest first (they're next); Ready newest first (brief §4.1.2). */
export function boardColumns(
  orders: readonly DisplayQueueOrder[],
  opts: { windowMinutes: number | null; screenNow: number; offsetMs: number },
): { preparing: DisplayQueueOrder[]; ready: DisplayQueueOrder[] } {
  const time = (v: string | null) => (v ? Date.parse(v) || 0 : 0);
  const preparing = orders
    .filter((o) => isPreparingStatus(o.status))
    .sort((a, b) => time(a.createdAt) - time(b.createdAt));
  const ready = orders
    .filter((o) =>
      opts.windowMinutes === null
        ? isReadyStatus(o.status)
        : inReadyWindow(o, opts.windowMinutes, opts.screenNow, opts.offsetMs),
    )
    .sort((a, b) => time(b.readyAt ?? b.updatedAt) - time(a.readyAt ?? a.updatedAt));
  return { preparing, ready };
}

// ── Ready takeover (D8) ─────────────────────────────────────────────────

export const TAKEOVER_FIRST_MS = 6_000;
export const TAKEOVER_NEXT_MS = 4_000;
export const TAKEOVER_MAX_QUEUED = 3;
export const TAKEOVER_BURST_MS = 10_000;

interface TakeoverSlot {
  readonly id: string;
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

export interface TakeoverQueue {
  /**
   * A number just became ready. Returns false when it gets no takeover (more
   * than three arrived within 10 s, or three are already queued): it still
   * pulses in the grid.
   */
  push(id: string, label: string, now: number): boolean;
  /** The number on the band now, if any. */
  current(now: number): { id: string; label: string } | null;
  /** When the band next changes (to schedule a re-render), or null. */
  nextChangeAt(now: number): number | null;
  /** True while a takeover is showing or queued (the kiosk won't reload). */
  busy(now: number): boolean;
}

export function createTakeoverQueue(): TakeoverQueue {
  let slots: TakeoverSlot[] = [];
  let arrivals: number[] = [];
  const prune = (now: number) => {
    slots = slots.filter((s) => s.end > now);
    arrivals = arrivals.filter((t) => now - t < TAKEOVER_BURST_MS);
  };
  return {
    push(id, label, now) {
      prune(now);
      arrivals.push(now);
      if (arrivals.length > TAKEOVER_MAX_QUEUED) return false;
      if (slots.length >= TAKEOVER_MAX_QUEUED) return false;
      if (slots.some((s) => s.id === id)) return false;
      const last = slots.at(-1);
      const start = last ? last.end : now;
      const end = start + (last ? TAKEOVER_NEXT_MS : TAKEOVER_FIRST_MS);
      slots.push({ id, label, start, end });
      return true;
    },
    current(now) {
      prune(now);
      const s = slots.find((x) => x.start <= now && now < x.end);
      return s ? { id: s.id, label: s.label } : null;
    },
    nextChangeAt(now) {
      prune(now);
      const s = slots[0];
      if (!s) return null;
      return s.start > now ? s.start : s.end;
    },
    busy(now) {
      prune(now);
      return slots.length > 0;
    },
  };
}

// ── Freshness (§4.1.6) ──────────────────────────────────────────────────

export const BOARD_STALE_MS = 30_000;
export const BOARD_VERY_STALE_MS = 120_000;

export type BoardFreshness = 'fresh' | 'stale' | 'very-stale';

/** `fresh` until 30 s without a successful fetch, then `stale`, then `very-stale` at 2 min. */
export function boardFreshness(lastSuccessAt: number | null, now: number): BoardFreshness {
  if (lastSuccessAt === null) return 'fresh';
  const age = now - lastSuccessAt;
  if (age >= BOARD_VERY_STALE_MS) return 'very-stale';
  if (age >= BOARD_STALE_MS) return 'stale';
  return 'fresh';
}

/** Safety poll: 60 s while the room is live, 10 s while it isn't (PUB-FR-17). */
export function boardPollInterval(live: boolean): number {
  return live ? 60_000 : 10_000;
}

// ── Coalescing and backoff ──────────────────────────────────────────────

export interface Timers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Many calls inside `ms` → one `fn` at the end of the window (pings →
 * one refetch, brief §4.1.6: 500 ms). `cancel` drops a pending call.
 */
export function createCoalescer(
  fn: () => void,
  ms = 500,
  timers: Timers = realTimers,
): { call(): void; cancel(): void } {
  let handle: unknown = null;
  return {
    call() {
      if (handle !== null) return;
      handle = timers.set(() => {
        handle = null;
        fn();
      }, ms);
    },
    cancel() {
      if (handle !== null) timers.clear(handle);
      handle = null;
    },
  };
}

/** `ms` ± 20 % (so many screens don't re-check in the same second). */
export function jitter(ms: number, random: () => number = Math.random): number {
  return Math.round(ms * (0.8 + 0.4 * random()));
}

// ── Kiosk reload (D20) ──────────────────────────────────────────────────

export const KIOSK_MIN_UPTIME_MS = 12 * 60 * 60_000;

/**
 * A deploy waiting when the screen opens isn't applied for this long
 * (perf-plan §2.2): opening the kitchen display must not reload it under
 * the person who just tapped it. After that the next quiet minute applies it.
 */
export const KIOSK_DEPLOY_GRACE_MS = 10 * 60_000;

/** The hour (0–23) in `timeZone` at `at`. */
export function hourIn(timeZone: string, at: number): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(at));
  return Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
}

/**
 * Reload the kiosk now? Once a day at 04:00 business time when the page has
 * been open more than 12 h, or after a new deploy once the screen has been
 * open {@link KIOSK_DEPLOY_GRACE_MS}; never while a takeover is on screen
 * (`busy`).
 */
export function shouldReloadKiosk(opts: {
  openedAt: number;
  now: number;
  timeZone: string;
  deployed: boolean;
  busy: boolean;
}): boolean {
  if (opts.busy) return false;
  if (opts.deployed && opts.now - opts.openedAt >= KIOSK_DEPLOY_GRACE_MS) return true;
  return opts.now - opts.openedAt > KIOSK_MIN_UPTIME_MS && hourIn(opts.timeZone, opts.now) === 4;
}

// ── Per-device throttle id ────────────────────────────────────────────────

/**
 * A random id. `crypto.randomUUID` exists only in secure contexts, and a TV
 * may open the board over plain `http://<LAN address>`: fall back to
 * `getRandomValues` (always there), else `Math.random`. Never throws.
 */
function mintDeviceId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  try {
    if (c?.randomUUID) return c.randomUUID();
  } catch {
    // Not a secure context.
  }
  const bytes = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The header the board sends; the API keys its board limits on IP + slug + this. */
export const BOARD_DEVICE_HEADER = 'x-board-device';

/**
 * This screen's random id, minted once and kept in localStorage, so two TVs
 * of one restaurant behind one address each get their own rate-limit budget
 * (the API falls back to IP + slug without it). Not a credential.
 */
export function boardDeviceId(areas: StorageAreas, mint: () => string = mintDeviceId): string {
  const existing = readStored<string>(areas, STORAGE_KEYS.boardDevice);
  if (existing) return existing;
  const id = mint();
  writeStored(areas, STORAGE_KEYS.boardDevice, id);
  return id;
}

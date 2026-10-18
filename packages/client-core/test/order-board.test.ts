import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@ocopus/contract';
import {
  BOARD_STALE_MS,
  boardBlockOfError,
  boardBlockOfSocket,
  boardBlockRetryMs,
  BOARD_VERY_STALE_MS,
  boardColumns,
  boardFreshness,
  boardPollInterval,
  clockOffset,
  createCoalescer,
  createTakeoverQueue,
  hourIn,
  inReadyWindow,
  jitter,
  shouldReloadKiosk,
  KIOSK_DEPLOY_GRACE_MS,
  type DisplayQueueOrder,
  type Timers,
} from '../src';

const T0 = Date.parse('2026-10-11T14:00:00.000Z');
const order = (over: Partial<DisplayQueueOrder>): DisplayQueueOrder => ({
  id: 'o',
  orderNumber: 'ORD-1-AB12',
  dailyNumber: null,
  callNumber: 'AB12',
  status: 'preparing',
  orderType: 'takeaway',
  createdAt: null,
  updatedAt: null,
  readyAt: null,
  completedAt: null,
  ...over,
});

describe('ready window on the screen clock (BE-PUB-03, client side)', () => {
  it('reads the skew from serverTime', () => {
    expect(clockOffset(new Date(T0 + 90_000).toISOString(), T0)).toBe(90_000);
    expect(clockOffset(null, T0)).toBe(0);
    expect(clockOffset('nonsense', T0)).toBe(0);
  });

  it('drops a ready order on time on a TV whose clock is 2 h slow', () => {
    const readyAt = new Date(T0 - 4 * 60_000).toISOString(); // ready 4 min ago (server)
    const tvNow = T0 - 2 * 3_600_000; // the TV thinks it is 2 h earlier
    const offset = clockOffset(new Date(T0).toISOString(), tvNow);
    const o = order({ status: 'ready', readyAt });
    expect(inReadyWindow(o, 5, tvNow, offset)).toBe(true);
    // 61 s later on the TV is 5 min 1 s on the server clock.
    expect(inReadyWindow(o, 5, tvNow + 61_000, offset)).toBe(false);
    // Uncorrected, the TV would keep it for two more hours.
    expect(inReadyWindow(o, 5, tvNow + 61_000, 0)).toBe(true);
  });

  it('keeps ready orders without a readyAt and never puts preparing in Ready', () => {
    expect(inReadyWindow(order({ status: 'serving' }), 5, T0, 0)).toBe(true);
    expect(inReadyWindow(order({ status: 'preparing' }), 5, T0, 0)).toBe(false);
  });

  it('orders Preparing oldest first and Ready newest first', () => {
    const at = (ms: number) => new Date(T0 - ms).toISOString();
    const cols = boardColumns(
      [
        order({ id: 'p2', createdAt: at(1_000) }),
        order({ id: 'p1', createdAt: at(9_000) }),
        order({ id: 'r1', status: 'ready', readyAt: at(60_000) }),
        order({ id: 'r2', status: 'ready', readyAt: at(5_000) }),
        order({ id: 'gone', status: 'ready', readyAt: at(600_000) }),
        order({ id: 'done', status: 'completed' }),
      ],
      { windowMinutes: 5, screenNow: T0, offsetMs: 0 },
    );
    expect(cols.preparing.map((o) => o.id)).toEqual(['p1', 'p2']);
    expect(cols.ready.map((o) => o.id)).toEqual(['r2', 'r1']);
  });

  it('applies no window on the staff board', () => {
    const cols = boardColumns(
      [order({ id: 'old', status: 'ready', readyAt: new Date(T0 - 3_600_000).toISOString() })],
      { windowMinutes: null, screenNow: T0, offsetMs: 0 },
    );
    expect(cols.ready).toHaveLength(1);
  });
});

describe('ready takeover (D8)', () => {
  it('shows the first for 6 s, then a queued one for 4 s', () => {
    const q = createTakeoverQueue();
    expect(q.push('a', '41', T0)).toBe(true);
    expect(q.push('b', '42', T0 + 1_000)).toBe(true);
    expect(q.current(T0)?.label).toBe('41');
    expect(q.current(T0 + 5_999)?.label).toBe('41');
    expect(q.current(T0 + 6_000)?.label).toBe('42');
    expect(q.current(T0 + 9_999)?.label).toBe('42');
    expect(q.current(T0 + 10_000)).toBeNull();
    expect(q.busy(T0 + 10_000)).toBe(false);
  });

  it('queues at most three', () => {
    const q = createTakeoverQueue();
    expect(q.push('a', '1', T0)).toBe(true);
    expect(q.push('b', '2', T0 + 100)).toBe(true);
    expect(q.push('c', '3', T0 + 200)).toBe(true);
    expect(q.push('d', '4', T0 + 300)).toBe(false);
  });

  it('skips the takeover once more than three arrive within 10 s', () => {
    const q = createTakeoverQueue();
    q.push('a', '1', T0);
    q.push('b', '2', T0 + 7_000);
    q.push('c', '3', T0 + 8_000);
    // A fourth inside the burst window gets no band, though a slot is free.
    expect(q.push('d', '4', T0 + 9_500)).toBe(false);
    // After the burst window, takeovers resume.
    expect(q.push('e', '5', T0 + 30_000)).toBe(true);
  });

  it('never queues the same order twice', () => {
    const q = createTakeoverQueue();
    expect(q.push('a', '1', T0)).toBe(true);
    expect(q.push('a', '1', T0 + 10)).toBe(false);
  });

  it('reports when the band next changes', () => {
    const q = createTakeoverQueue();
    q.push('a', '1', T0);
    expect(q.nextChangeAt(T0)).toBe(T0 + 6_000);
    expect(q.nextChangeAt(T0 + 7_000)).toBeNull();
  });
});

describe('freshness and polling (§4.1.6)', () => {
  it('goes stale at 30 s and very stale at 2 min', () => {
    expect(boardFreshness(null, T0)).toBe('fresh');
    expect(boardFreshness(T0, T0 + BOARD_STALE_MS - 1)).toBe('fresh');
    expect(boardFreshness(T0, T0 + BOARD_STALE_MS)).toBe('stale');
    expect(boardFreshness(T0, T0 + BOARD_VERY_STALE_MS - 1)).toBe('stale');
    expect(boardFreshness(T0, T0 + BOARD_VERY_STALE_MS)).toBe('very-stale');
  });

  it('polls every 60 s while live and every 10 s while not', () => {
    expect(boardPollInterval(true)).toBe(60_000);
    expect(boardPollInterval(false)).toBe(10_000);
  });
});

describe('ping coalescing', () => {
  const fakeTimers = () => {
    const pending: { fn: () => void; ms: number }[] = [];
    const timers: Timers = {
      set: (fn, ms) => {
        const t = { fn, ms };
        pending.push(t);
        return t;
      },
      clear: (h) => {
        const i = pending.indexOf(h as { fn: () => void; ms: number });
        if (i >= 0) pending.splice(i, 1);
      },
    };
    return { pending, timers };
  };

  it('turns 10 pings inside 500 ms into one refetch', () => {
    const { pending, timers } = fakeTimers();
    const fn = vi.fn();
    const c = createCoalescer(fn, 500, timers);
    for (let i = 0; i < 10; i++) c.call();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.ms).toBe(500);
    pending.shift()!.fn();
    expect(fn).toHaveBeenCalledTimes(1);
    c.call();
    expect(pending).toHaveLength(1);
  });

  it('cancel drops the pending refetch', () => {
    const { pending, timers } = fakeTimers();
    const c = createCoalescer(vi.fn(), 500, timers);
    c.call();
    c.cancel();
    expect(pending).toHaveLength(0);
  });
});

describe('jitter', () => {
  it('stays within plus or minus 20 %', () => {
    expect(jitter(60_000, () => 0)).toBe(48_000);
    expect(jitter(60_000, () => 1)).toBe(72_000);
    expect(jitter(60_000, () => 0.5)).toBe(60_000);
    for (let i = 0; i < 100; i++) {
      const v = jitter(10_000);
      expect(v).toBeGreaterThanOrEqual(8_000);
      expect(v).toBeLessThanOrEqual(12_000);
    }
  });
});

describe('kiosk reload (D20)', () => {
  // 22:30 UTC is 04:00 IST.
  const fourAmIst = Date.parse('2026-10-11T22:30:00.000Z');

  it('reads the hour in the business zone', () => {
    expect(hourIn('Asia/Kolkata', fourAmIst)).toBe(4);
    expect(hourIn('UTC', fourAmIst)).toBe(22);
  });

  it('reloads at 04:00 business time after 12 h open', () => {
    const base = { now: fourAmIst, timeZone: 'Asia/Kolkata', deployed: false, busy: false };
    expect(shouldReloadKiosk({ ...base, openedAt: fourAmIst - 13 * 3_600_000 })).toBe(true);
    expect(shouldReloadKiosk({ ...base, openedAt: fourAmIst - 10 * 3_600_000 })).toBe(false);
    expect(shouldReloadKiosk({ ...base, openedAt: 0, now: fourAmIst + 3_600_000 })).toBe(false);
  });

  it('reloads after a deploy, but never during a takeover', () => {
    const base = { openedAt: T0, now: T0 + KIOSK_DEPLOY_GRACE_MS, timeZone: 'Asia/Kolkata' };
    expect(shouldReloadKiosk({ ...base, deployed: true, busy: false })).toBe(true);
    expect(shouldReloadKiosk({ ...base, deployed: true, busy: true })).toBe(false);
  });

  it('never applies a deploy in the first 10 minutes after the screen opens (perf §2.2)', () => {
    const base = { openedAt: T0, timeZone: 'Asia/Kolkata', deployed: true, busy: false };
    expect(shouldReloadKiosk({ ...base, now: T0 + 60_000 })).toBe(false);
    expect(shouldReloadKiosk({ ...base, now: T0 + KIOSK_DEPLOY_GRACE_MS - 1 })).toBe(false);
    expect(shouldReloadKiosk({ ...base, now: T0 + KIOSK_DEPLOY_GRACE_MS })).toBe(true);
  });
});

describe('blocked boards (§4.1.6)', () => {
  const err = (status: number, code?: string) => new ApiError({ status, message: 'x', code });

  it('maps API errors', () => {
    expect(boardBlockOfError(err(404, 'BUSINESS_NOT_FOUND'))).toBe('not-found');
    expect(boardBlockOfError(err(403, 'BUSINESS_SUSPENDED'))).toBe('unavailable');
    expect(boardBlockOfError(err(404, 'BUSINESS_DELETED'))).toBe('unavailable');
    expect(boardBlockOfError(err(503, 'MAINTENANCE'))).toBe('maintenance');
    // A rate limit or a network blip is one failed poll, not a state.
    expect(boardBlockOfError(err(429, 'RATE_LIMITED'))).toBeNull();
    expect(boardBlockOfError(err(0))).toBeNull();
    expect(boardBlockOfError(new Error('x'))).toBeNull();
  });

  it('maps socket refusals and handshake errors', () => {
    expect(boardBlockOfSocket('NOT_FOUND', null)).toBe('not-found');
    expect(boardBlockOfSocket('BUSINESS_SUSPENDED', null)).toBe('unavailable');
    expect(boardBlockOfSocket(null, 'MAINTENANCE')).toBe('maintenance');
    expect(boardBlockOfSocket('RATE_LIMITED', null)).toBeNull();
    expect(boardBlockOfSocket(null, null)).toBeNull();
  });

  it('looks again every minute, or every 5 min when suspended', () => {
    expect(boardBlockRetryMs('not-found')).toBe(60_000);
    expect(boardBlockRetryMs('unavailable')).toBe(300_000);
  });
});

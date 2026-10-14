import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';
import {
  SAVED_GRACE_MS,
  catchUpJitterMs,
  createFreshness,
  planCatchUp,
  runCatchUp,
  savedLabel,
} from '../src/read/freshness';
import { diffSyncState, type SyncState } from '../src/read/sync-state';
import { businessSignalHandlers } from '../src/read/events';
import { posKeys } from '../src/pos/api';

const M = 60_000;
const H = 60 * M;

const state = (over: Partial<SyncState> = {}): SyncState =>
  ({
    serverTime: '2026-10-14T10:00:00.000Z',
    menu: { revision: 10, publishedVersion: 1 },
    settings: { paymentMethods: 1, tax: 1 },
    floor: { areas: { a1: 1 } },
    stations: { version: 's1' },
    capabilities: { hash: 'h1' },
    client: { minVersion: null },
    ...over,
  }) as unknown as SyncState;

describe('reconnect catch-up (§5.3)', () => {
  it('plans the volatile families always and only the stable families whose version moved', () => {
    const quiet = planCatchUp('b1', diffSyncState(state(), state()));
    expect(quiet.map((s) => s.reason)).toEqual([
      'volatile',
      'volatile',
      'volatile',
      'volatile',
      'stock',
    ]);
    const moved = planCatchUp(
      'b1',
      diffSyncState(
        state(),
        state({
          menu: { revision: 11, publishedVersion: 1 },
          settings: { paymentMethods: 2, tax: 1 },
        } as never),
      ),
    );
    expect(moved.map((s) => s.reason)).toContain('menu');
    expect(moved.map((s) => s.reason)).toContain('settings');
    expect(moved.map((s) => s.reason)).not.toContain('floor');
    expect(moved.map((s) => s.reason)).not.toContain('stations');
  });

  it('refetches only active queries, at most 3 at a time, and only marks the rest stale', async () => {
    const qc = new QueryClient();
    let inFlight = 0;
    let peak = 0;
    const calls: string[] = [];
    const slow = (name: string) => async () => {
      calls.push(name);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return name;
    };
    const keys = [
      posKeys.openOrders('b1'),
      ['biz', 'b1', 'orders', 'kds', 'all'],
      ['biz', 'b1', 'orders', 'kds', 'grill'],
      posKeys.tables('b1'),
      posKeys.menu('b1'),
    ];
    const stops = keys.map((k) => {
      const o = new QueryObserver(qc, {
        queryKey: k,
        queryFn: slow(JSON.stringify(k)),
        staleTime: Infinity,
      });
      return o.subscribe(() => {});
    });
    await new Promise((r) => setTimeout(r, 20));
    calls.length = 0;
    peak = 0;
    // An inactive stock query: marked stale, not fetched.
    qc.setQueryData(['biz', 'b1', 'inventory', 'stock-states'], []);
    const requests = await runCatchUp(qc, planCatchUp('b1', diffSyncState(state(), state())));
    expect(requests).toBe(4); // open orders, two KDS boards, tables; the menu didn't move
    expect(calls).not.toContain(JSON.stringify(posKeys.menu('b1')));
    expect(peak).toBeLessThanOrEqual(3);
    expect(qc.getQueryState(['biz', 'b1', 'inventory', 'stock-states'])?.isInvalidated).toBe(true);
    stops.forEach((s) => s());
  });

  it('jitter is 0–3 s, plus up to 2 s in a hidden tab', () => {
    expect(catchUpJitterMs(false, () => 0.999)).toBeLessThan(3000);
    expect(catchUpJitterMs(true, () => 0.999)).toBeGreaterThan(4900);
    expect(catchUpJitterMs(true, () => 0)).toBe(0);
  });

  it('the controller: boot is a baseline, a return to live waits the jitter then refetches what moved', async () => {
    const qc = new QueryClient();
    const timers: { fn: () => void; ms: number }[] = [];
    let current = state();
    const fetched: string[] = [];
    const moved: string[][] = [];
    const ctrl = createFreshness({
      queryClient: qc,
      businessId: () => 'b1',
      fetchSyncState: async () => {
        fetched.push('sync');
        return { state: current, skewMs: 1234 };
      },
      onSkew: (ms) => fetched.push(`skew:${ms}`),
      onSettingsMoved: (s) => moved.push([...s]),
      random: () => 0.5,
      setTimer: (fn, ms) => {
        timers.push({ fn, ms });
        return timers.length;
      },
      clearTimer: () => undefined,
    });
    const boot = await ctrl.check('boot');
    expect(boot?.requests).toBe(0);
    expect(fetched).toEqual(['sync', 'skew:1234']);
    ctrl.setLive('live');
    ctrl.setLive('reconnecting');
    current = state({ settings: { paymentMethods: 2, tax: 1 } } as never);
    ctrl.setLive('live');
    const jitter = timers.find((t) => t.ms === 1500);
    expect(jitter).toBeDefined();
    jitter!.fn();
    await new Promise((r) => setTimeout(r, 10));
    expect(moved).toEqual([['paymentMethods']]);
    ctrl.dispose();
  });
});

describe('settings:changed (BE-READ-03)', () => {
  it('refetches the tender list only when paymentMethods moved, and tells the shell', () => {
    const qc = new QueryClient();
    const invalidated: unknown[] = [];
    qc.invalidateQueries = (async (f: { queryKey: unknown }) => {
      invalidated.push(f.queryKey);
    }) as never;
    const changes: string[][] = [];
    const s = businessSignalHandlers({
      queryClient: qc,
      businessId: () => 'b1',
      onSettingsChanged: (c) => changes.push([...c.sections]),
    });
    const handler = s.handlers['settings:changed']!;
    handler({ businessId: 'b1', versions: { tax: 3 }, sections: ['tax'] });
    expect(invalidated).toEqual([]);
    handler({ businessId: 'b1', versions: { paymentMethods: 5 }, sections: ['paymentMethods'] });
    expect(invalidated).toEqual([posKeys.settings('b1')]);
    handler({ businessId: 'other', versions: {}, sections: ['paymentMethods'] });
    expect(changes).toEqual([['tax'], ['paymentMethods']]);
    s.dispose();
  });
});

describe('the "saved 10:42" label (§5.5, D-R9)', () => {
  const at = Date.parse('2026-10-14T05:12:00.000Z'); // 10:42 IST
  const tz = 'Asia/Kolkata';

  it('nothing while live and fresh, nothing during the boot grace', () => {
    expect(
      savedLabel({
        live: true,
        families: [{ volatile: true, freshness: { source: 'server', at } }],
        bootAt: at,
        now: at + 10 * M,
        timeZone: tz,
      }),
    ).toBeNull();
    expect(
      savedLabel({
        live: false,
        families: [{ volatile: true, freshness: { source: 'persisted', at: at - H } }],
        bootAt: at,
        now: at + SAVED_GRACE_MS - 1,
        timeZone: tz,
      }),
    ).toBeNull();
  });

  it('offline past the quiet threshold says when the data was saved, in the business time zone', () => {
    const label = savedLabel({
      live: false,
      families: [{ volatile: true, freshness: { source: 'server', at } }],
      bootAt: at - H,
      now: at + 2 * M,
      timeZone: tz,
    });
    expect(label).toEqual({ text: 'Offline · saved 10:42', note: null });
    // A stable family is quiet for 10 minutes.
    expect(
      savedLabel({
        live: false,
        families: [{ volatile: false, freshness: { source: 'server', at } }],
        bootAt: at - H,
        now: at + 5 * M,
        timeZone: tz,
      }),
    ).toBeNull();
  });

  it('escalates to an inline note after 30 min (volatile), and handles an unknown age', () => {
    const late = savedLabel({
      live: false,
      families: [{ volatile: true, freshness: { source: 'persisted', at } }],
      bootAt: at,
      now: at + 31 * M,
      timeZone: tz,
    });
    expect(late?.note).toBe(
      'Showing saved data from 10:42. Orders from other devices may be missing.',
    );
    const unknown = savedLabel({
      live: false,
      families: [{ volatile: true, freshness: { source: 'persisted', at: 0, unknownAge: true } }],
      bootAt: at,
      now: at + 5 * M,
      timeZone: tz,
    });
    expect(unknown?.text).toBe('Offline · saved earlier');
  });

  it('across midnight it says yesterday', () => {
    const lastNight = Date.parse('2026-10-13T16:40:00.000Z'); // 22:10 IST
    const label = savedLabel({
      live: false,
      families: [{ volatile: false, freshness: { source: 'persisted', at: lastNight } }],
      bootAt: lastNight,
      now: Date.parse('2026-10-14T03:00:00.000Z'),
      timeZone: tz,
    });
    expect(label?.text).toBe('Offline · saved yesterday 22:10');
  });
});

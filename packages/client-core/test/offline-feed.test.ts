import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';
import { createFreshness, planFromChanges, type ChangeFeedPort } from '../src/read/freshness';
import { diffSyncState, type SyncState } from '../src/read/sync-state';
import { posKeys } from '../src/pos/api';

// OFF-02c: a reconnect catches up through the change feed (offline-write-brief
// §5.5) instead of refetching every volatile family.

const state = (cursor: string, minCursor = 'c000', over: Partial<SyncState> = {}): SyncState =>
  ({
    serverTime: '2026-10-15T10:00:00.000Z',
    menu: { revision: 10, publishedVersion: 1 },
    settings: { paymentMethods: 1 },
    floor: { areas: { a1: 1 } },
    stations: { version: 's1' },
    capabilities: { hash: 'h1' },
    client: { minVersion: null },
    changes: { cursor, minCursor },
    ...over,
  }) as unknown as SyncState;

function rig(feedChanges: { entity: string }[] | 'expired', stored: string | null) {
  const qc = new QueryClient();
  const fetched: string[] = [];
  const keys = [
    posKeys.openOrders('b1'),
    ['biz', 'b1', 'orders', 'kds', 'all'],
    posKeys.tables('b1'),
  ];
  const stops = keys.map((k) =>
    new QueryObserver(qc, {
      queryKey: k,
      queryFn: async () => {
        fetched.push(JSON.stringify(k));
        return 1;
      },
      staleTime: Infinity,
    }).subscribe(() => {}),
  );
  const cursors = new Map<string, string>();
  if (stored) cursors.set('b1', stored);
  const drains: string[] = [];
  const feed: ChangeFeedPort = {
    read: async (id) => cursors.get(id) ?? null,
    write: async (id, c) => void cursors.set(id, c),
    drain: async (_id, since) => {
      drains.push(since);
      if (feedChanges === 'expired') return { kind: 'expired' };
      return { kind: 'done', cursor: 'c900', changes: feedChanges as never, more: false };
    },
  };
  let current = state('c500');
  const timers: (() => void)[] = [];
  const ctrl = createFreshness({
    queryClient: qc,
    businessId: () => 'b1',
    fetchSyncState: async () => ({ state: current, skewMs: 0 }),
    changes: feed,
    random: () => 0,
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => undefined,
  });
  return {
    qc,
    ctrl,
    fetched,
    cursors,
    drains,
    setState: (s: SyncState) => (current = s),
    stop: () => {
      stops.forEach((s) => s());
      ctrl.dispose();
    },
  };
}

describe('feed catch-up (OFF-02c)', () => {
  it('plans only the families the feed says moved', () => {
    const quiet = diffSyncState(state('a'), state('a'));
    expect(planFromChanges('b1', [], quiet)).toEqual([]);
    expect(planFromChanges('b1', [{ entity: 'order' }], quiet).map((s) => s.key)).toEqual([
      posKeys.openOrders('b1'),
      ['biz', 'b1', 'orders', 'kds'],
    ]);
    expect(planFromChanges('b1', [{ entity: 'table' }, { entity: 'stock' }], quiet)).toHaveLength(
      3,
    );
    const menuMoved = diffSyncState(
      state('a'),
      state('a', 'c000', { menu: { revision: 11 } } as never),
    );
    expect(planFromChanges('b1', [], menuMoved).map((s) => s.reason)).toEqual(['menu']);
  });

  it('boot takes the cursor; a quiet reconnect reads the feed once and refetches nothing', async () => {
    const r = rig([], null);
    await new Promise((res) => setTimeout(res, 10));
    r.fetched.length = 0;
    await r.ctrl.check('boot');
    expect(r.cursors.get('b1')).toBe('c500');
    const res = await r.ctrl.check('reconnect');
    expect(res?.via).toBe('feed');
    expect(res?.requests).toBe(0);
    expect(r.drains).toEqual(['c500']);
    expect(r.fetched).toEqual([]);
    expect(r.cursors.get('b1')).toBe('c900');
    r.stop();
  });

  it('an order change refetches the open orders and the KDS board, not the tables', async () => {
    const r = rig([{ entity: 'order' }, { entity: 'order' }], 'c400');
    await new Promise((res) => setTimeout(res, 10));
    r.fetched.length = 0;
    const res = await r.ctrl.check('reconnect');
    expect(res?.via).toBe('feed');
    expect(r.fetched.sort()).toEqual(
      [
        JSON.stringify(posKeys.openOrders('b1')),
        JSON.stringify(['biz', 'b1', 'orders', 'kds', 'all']),
      ].sort(),
    );
    r.stop();
  });

  it('a cursor older than the feed keeps (410 or below minCursor) refetches everything and restarts', async () => {
    const r = rig('expired', 'c400');
    await new Promise((res) => setTimeout(res, 10));
    r.fetched.length = 0;
    let res = await r.ctrl.check('reconnect');
    expect(res?.via).toBe('refetch');
    expect(r.fetched).toHaveLength(3);
    expect(r.cursors.get('b1')).toBe('c500');
    // Below minCursor: the feed isn't even asked.
    r.cursors.set('b1', 'c100');
    r.setState(state('c600', 'c200'));
    r.drains.length = 0;
    res = await r.ctrl.check('reconnect');
    expect(res?.via).toBe('refetch');
    expect(r.drains).toEqual([]);
    expect(r.cursors.get('b1')).toBe('c600');
    r.stop();
  });
});

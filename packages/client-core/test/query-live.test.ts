import { describe, expect, it, vi } from 'vitest';
import { QueryObserver, type QueryClient } from '@tanstack/query-core';
import {
  affectsApprovals,
  batchAffectsApprovals,
  createQueryClient,
  eventOrderStatus,
  invalidateLive,
  ordersKeys,
} from '../src';

/** A query with an observer (on screen) whose fetches resolve when told to. */
function watched(client: QueryClient, queryKey: readonly unknown[]) {
  const pending: ((v: number) => void)[] = [];
  let calls = 0;
  const signals: AbortSignal[] = [];
  const observer = new QueryObserver(client, {
    queryKey,
    queryFn: ({ signal }) => {
      calls++;
      signals.push(signal);
      return new Promise<number>((resolve) => pending.push(resolve));
    },
  });
  const unsubscribe = observer.subscribe(() => undefined);
  return {
    get calls() {
      return calls;
    },
    signals,
    settle: (v = 1) => pending.splice(0).forEach((r) => r(v)),
    unsubscribe,
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('invalidateLive (perf §2.3)', () => {
  it('refetches a settled query once', async () => {
    const client = createQueryClient();
    const q = watched(client, ['biz', 'b', 'orders', 'active', 'all']);
    q.settle();
    await tick();
    expect(q.calls).toBe(1);
    void invalidateLive(client, { queryKey: ordersKeys.all('b') }, Date.now() + 1);
    await tick();
    expect(q.calls).toBe(2);
    q.unsubscribe();
  });

  it('leaves alone a fetch that started after the event (no duplicate, nothing cancelled)', async () => {
    const client = createQueryClient();
    const since = Date.now();
    const q = watched(client, ordersKeys.counts('b'));
    // The mount fetch is in flight and began after the change.
    await invalidateLive(client, { queryKey: ordersKeys.all('b') }, since);
    expect(q.calls).toBe(1);
    expect(q.signals[0]!.aborted).toBe(false);
    q.settle();
    await tick();
    expect(q.calls).toBe(1);
    q.unsubscribe();
  });

  it('a fetch from before the event finishes, then runs once more', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const client = createQueryClient();
      vi.setSystemTime(1_000);
      const q = watched(client, ordersKeys.active('b'));
      vi.setSystemTime(2_000);
      // Two events in the same window and a second screen asking: still one follow-up.
      void invalidateLive(client, { queryKey: ordersKeys.all('b') }, 2_000);
      void invalidateLive(client, { queryKey: ordersKeys.all('b') }, 2_000);
      expect(q.calls).toBe(1);
      expect(q.signals[0]!.aborted).toBe(false);
      vi.setSystemTime(2_500);
      q.settle();
      await tick();
      await tick();
      expect(q.calls).toBe(2);
      q.settle();
      await tick();
      expect(q.calls).toBe(2);
      q.unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a fetch from before the event that fails is not repeated (its error stays on screen)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const client = createQueryClient({ defaultOptions: { queries: { retry: false } } });
      vi.setSystemTime(1_000);
      let reject: (e: Error) => void = () => undefined;
      let calls = 0;
      const observer = new QueryObserver(client, {
        queryKey: ordersKeys.active('b'),
        queryFn: () => {
          calls++;
          return new Promise<number>((_, r) => (reject = r));
        },
      });
      const unsubscribe = observer.subscribe(() => undefined);
      vi.setSystemTime(2_000);
      void invalidateLive(client, { queryKey: ordersKeys.all('b') }, 2_000);
      reject(new Error('boom'));
      await tick();
      await tick();
      expect(calls).toBe(1);
      expect(observer.getCurrentResult().status).toBe('error');
      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it('honours the predicate and marks off-screen queries stale without fetching', async () => {
    const client = createQueryClient();
    const a = watched(client, ordersKeys.active('b'));
    const past = watched(client, [...ordersKeys.summary('b', { limit: 1, offset: 0 }), 'past']);
    a.settle();
    past.settle();
    await tick();
    client.setQueryData(ordersKeys.counts('b'), { pendingApproval: 0 });
    void invalidateLive(
      client,
      {
        queryKey: ordersKeys.all('b'),
        predicate: (q) => q.queryKey[q.queryKey.length - 1] !== 'past',
      },
      Date.now() + 1,
    );
    await tick();
    expect(a.calls).toBe(2);
    expect(past.calls).toBe(1);
    expect(client.getQueryState(ordersKeys.counts('b'))?.isInvalidated).toBe(true);
    a.unsubscribe();
    past.unsubscribe();
  });
});

describe('which events move the approval count', () => {
  const ev = (name: string, status?: string) => ({
    name,
    payload: status ? { id: 'o1', status } : { orderId: 'o1' },
  });

  it('reads the status from the order or the nested order', () => {
    expect(eventOrderStatus({ status: 'active' })).toBe('active');
    expect(eventOrderStatus({ itemId: 'i', order: { status: 'ready' } })).toBe('ready');
    expect(eventOrderStatus(null)).toBeNull();
  });

  it('a till order, an item bump or a completion never does', () => {
    expect(affectsApprovals(ev('order:created', 'active'), 3)).toBe(false);
    expect(affectsApprovals(ev('item:status', 'preparing'), 3)).toBe(false);
    expect(affectsApprovals(ev('order:completed'), 3)).toBe(false);
  });

  it('a waiting QR order does', () => {
    expect(affectsApprovals(ev('order:created', 'pending_approval'), 0)).toBe(true);
  });

  it('an update does while anything waits (it may be the accept), not when nothing does', () => {
    expect(affectsApprovals(ev('order:updated', 'active'), 2)).toBe(true);
    expect(affectsApprovals(ev('order:updated', 'active'), null)).toBe(true);
    expect(affectsApprovals(ev('order:updated', 'active'), 0)).toBe(false);
    expect(affectsApprovals(ev('order:updated', 'pending_approval'), 0)).toBe(true);
  });

  it('a reconnect or a refresh with no batch (a write on this screen) always does', () => {
    expect(batchAffectsApprovals(undefined, 0)).toBe(true);
    expect(batchAffectsApprovals({ since: 0, events: [], reconnect: true }, 0)).toBe(true);
    expect(
      batchAffectsApprovals(
        { since: 0, events: [ev('item:status', 'ready')], reconnect: false },
        4,
      ),
    ).toBe(false);
  });
});

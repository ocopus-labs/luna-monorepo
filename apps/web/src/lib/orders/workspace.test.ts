import { QueryClient } from '@tanstack/svelte-query';
import { ordersKeys, type OrderEventBatch } from '@ocopus/client-core';
import { describe, expect, it } from 'vitest';
import { liveOrdersPredicate, refreshLive } from './workspace';

/**
 * Perf PR 4 (perf-plan §2.3): which Orders views an order event refreshes.
 * An order event must still update the queue and today's figures; the
 * approval views follow only events that can move them, and yesterday never.
 */

const B = 'biz-1';
const day = (key: string) => ({ from: key, to: key, limit: 1, offset: 0 });
const today = [...ordersKeys.summary(B, day('2026-10-18')), 'day'];
const yesterday = [...ordersKeys.summary(B, day('2026-10-17')), 'past'];
const batch = (...events: [string, string?][]): OrderEventBatch => ({
  since: Date.now(),
  reconnect: false,
  events: events.map(([name, status]) => ({
    name,
    payload: status ? { id: 'o', status } : { orderId: 'o' },
  })),
});

describe('liveOrdersPredicate', () => {
  it('a till order refreshes the queue and today, never yesterday or the approval views', () => {
    const keep = liveOrdersPredicate(batch(['order:created', 'active']), 0);
    expect(keep(ordersKeys.active(B))).toBe(true);
    expect(keep(today)).toBe(true);
    expect(keep(['biz', B, 'orders', 'kds', 'all'])).toBe(true);
    expect(keep(yesterday)).toBe(false);
    expect(keep(ordersKeys.counts(B))).toBe(false);
    expect(keep(ordersKeys.approvals(B, 0, 5))).toBe(false);
  });

  it('a waiting QR order refreshes the approval views too', () => {
    const keep = liveOrdersPredicate(batch(['order:created', 'pending_approval']), 0);
    expect(keep(ordersKeys.counts(B))).toBe(true);
    expect(keep(ordersKeys.approvals(B, 0, 5))).toBe(true);
  });

  it('a write on this screen (no batch) or a reconnect refreshes every live view', () => {
    for (const keep of [
      liveOrdersPredicate(undefined, 0),
      liveOrdersPredicate({ since: 0, events: [], reconnect: true }, 0),
    ]) {
      expect(keep(ordersKeys.counts(B))).toBe(true);
      expect(keep(ordersKeys.active(B))).toBe(true);
      expect(keep(yesterday)).toBe(false);
    }
  });

  it('history follows events only for completion-time lists', () => {
    const keep = liveOrdersPredicate(batch(['order:completed']), 0);
    expect(keep(ordersKeys.list(B, { by: 'completed', limit: 20, offset: 0 }))).toBe(true);
    expect(
      keep(ordersKeys.list(B, { from: '2026-10-01', to: '2026-10-07', limit: 20, offset: 0 })),
    ).toBe(false);
  });
});

describe('refreshLive', () => {
  it('reads the waiting count from the shared counts key to judge an update', async () => {
    const client = new QueryClient();
    client.setQueryData(ordersKeys.counts(B), { pendingApproval: 0, open: 2, offlineReview: null });
    client.setQueryData(ordersKeys.approvals(B, 0, 5), { orders: [], total: 0 });
    client.setQueryData(ordersKeys.active(B), []);
    await refreshLive(client, B, batch(['order:updated', 'ready']));
    expect(client.getQueryState(ordersKeys.active(B))?.isInvalidated).toBe(true);
    // Nothing was waiting, so an update can't be an accept.
    expect(client.getQueryState(ordersKeys.approvals(B, 0, 5))?.isInvalidated).toBe(false);
    client.setQueryData(ordersKeys.counts(B), { pendingApproval: 1, open: 2, offlineReview: null });
    await refreshLive(client, B, batch(['order:updated', 'active']));
    expect(client.getQueryState(ordersKeys.approvals(B, 0, 5))?.isInvalidated).toBe(true);
  });
});

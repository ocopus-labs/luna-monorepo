import { describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/query-core';
import { businessSignalHandlers, SIGNAL_COALESCE_MS } from '../src/read/events';
import { clockSkewMs, diffSyncState, type SyncState } from '../src/read/sync-state';
import { posKeys } from '../src/pos/api';
import { catalogKeys } from '../src/catalog/api';
import { billingKeys } from '../src/billing/business-billing';

function setup(businessId: string | null = 'biz-1') {
  const queryClient = new QueryClient();
  const invalidated: unknown[][] = [];
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async (filters) => {
    invalidated.push([...((filters as { queryKey: unknown[] }).queryKey ?? [])]);
  });
  const timers: (() => void)[] = [];
  const onPlanChanged = vi.fn();
  const onMenuChanged = vi.fn();
  const signals = businessSignalHandlers({
    queryClient,
    businessId: () => businessId,
    onPlanChanged,
    onMenuChanged,
    setTimer: (fn, ms) => {
      expect(ms).toBe(SIGNAL_COALESCE_MS);
      timers.push(fn);
      return timers.length;
    },
    clearTimer: () => undefined,
  });
  const flush = () => timers.splice(0).forEach((fn) => fn());
  return { queryClient, invalidated, signals, flush, onPlanChanged, onMenuChanged };
}

describe('business room signals (BE-READ-02, FND-FR-63)', () => {
  it('menu:published invalidates the menu, the catalog lists and favorites, once per burst', () => {
    const { signals, invalidated, flush, onMenuChanged } = setup();
    signals.handlers['menu:published']({ businessId: 'biz-1' });
    signals.handlers['menu:published']({ businessId: 'biz-1' });
    expect(invalidated).toEqual([]);
    flush();
    expect(invalidated).toEqual([
      [...posKeys.menu('biz-1')],
      [...catalogKeys.all('biz-1')],
      [...posKeys.favorites('biz-1')],
    ]);
    expect(onMenuChanged).toHaveBeenCalledTimes(1);
    expect(onMenuChanged).toHaveBeenCalledWith('published');
  });

  it('catalog:changed refetches the menu only when the revision is newer than the copy', () => {
    const { signals, invalidated, flush, queryClient } = setup();
    queryClient.setQueryData(posKeys.menu('biz-1'), { revision: 7 });
    signals.handlers['catalog:changed']({ businessId: 'biz-1', revision: 7, scopes: ['items'] });
    flush();
    expect(invalidated).toEqual([]);
    signals.handlers['catalog:changed']({ businessId: 'biz-1', revision: 8, scopes: ['items'] });
    flush();
    expect(invalidated).toEqual([[...posKeys.menu('biz-1')], [...catalogKeys.all('biz-1')]]);
  });

  it('catalog:changed with no cached menu still invalidates (marks stale for next use)', () => {
    const { signals, invalidated, flush } = setup();
    signals.handlers['catalog:changed']({ businessId: 'biz-1', revision: 1, scopes: ['layout'] });
    flush();
    expect(invalidated[0]).toEqual([...posKeys.menu('biz-1')]);
  });

  it('ignores another business and malformed payloads (tenant-scoped)', () => {
    const { signals, invalidated, flush, onPlanChanged } = setup();
    signals.handlers['catalog:changed']({ businessId: 'biz-2', revision: 9, scopes: ['items'] });
    signals.handlers['catalog:changed']({ revision: 9 });
    signals.handlers['menu:published']({ businessId: 'biz-2' });
    signals.handlers['subscription:plan_changed']({ businessId: 'biz-2' });
    flush();
    expect(invalidated).toEqual([]);
    expect(onPlanChanged).not.toHaveBeenCalled();
  });

  it('subscription:plan_changed reloads the context and the billing reads', () => {
    const { signals, invalidated, onPlanChanged } = setup();
    signals.handlers['subscription:plan_changed']({ businessId: 'biz-1', newPlan: 'pro' });
    expect(onPlanChanged).toHaveBeenCalledTimes(1);
    expect(invalidated).toEqual([[...billingKeys.all('biz-1')]]);
  });

  it('does nothing without a business, and dispose drops a pending refetch', () => {
    const none = setup(null);
    none.signals.handlers['menu:published']({});
    none.flush();
    expect(none.invalidated).toEqual([]);
    const s = setup();
    s.signals.handlers['menu:published']({ businessId: 'biz-1' });
    s.signals.dispose();
    s.flush();
    expect(s.invalidated).toEqual([]);
  });
});

const state = (over: Partial<SyncState> = {}): SyncState => ({
  serverTime: '2026-10-12T10:42:07.120Z',
  menu: { revision: 10, publishedVersion: 1.2 },
  settings: { paymentMethods: 4, tax: 2 },
  floor: { areas: { a1: 17, a2: 9 } },
  stations: { version: '3-100' },
  capabilities: { hash: 'h1' },
  client: { minVersion: null },
  changes: {
    cursor: '00000000000000004242.0000000000000000000',
    minCursor: '00000000000000000000.0000000000000000000',
  },
  ...over,
});

describe('sync-state diff and skew (BE-READ-01)', () => {
  it('first look: everything is new', () => {
    expect(diffSyncState(null, state())).toEqual({
      menu: true,
      settings: ['paymentMethods', 'tax'],
      floorAreas: ['a1', 'a2'],
      stations: true,
      capabilities: true,
    });
  });

  it('reports only what moved', () => {
    const next = state({
      menu: { revision: 11, publishedVersion: 1.2 },
      settings: { paymentMethods: 5, tax: 2, display: 1 },
      floor: { areas: { a1: 17, a3: 1 } },
    });
    expect(diffSyncState(state(), next)).toEqual({
      menu: true,
      settings: ['display', 'paymentMethods'],
      floorAreas: ['a2', 'a3'],
      stations: false,
      capabilities: false,
    });
    expect(diffSyncState(state(), state())).toEqual({
      menu: false,
      settings: [],
      floorAreas: [],
      stations: false,
      capabilities: false,
    });
  });

  it('estimates skew from the round-trip midpoint', () => {
    const server = Date.parse('2026-10-12T10:42:07.120Z');
    expect(clockSkewMs('2026-10-12T10:42:07.120Z', server - 5_100, server - 4_900)).toBe(5_000);
    expect(clockSkewMs('garbage', 1, 2)).toBe(0);
  });
});

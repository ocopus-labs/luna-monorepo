import { describe, expect, it } from 'vitest';
import {
  applyCommand,
  deriveReadiness,
  kdsBulkLineIds,
  kdsTicketAction,
  type OfflineCommand,
  type OfflineCommandKind,
  type ReducerContext,
} from '../src';

// CQ-27 (CE-9): the KDS ticket's one action, and "All ready" offline. The
// bulk move is the same `kds.itemStatus` command a single-line tap sends, so
// the offline projection (and the hub, which runs this reducer) moves every
// line the way the server's bulk-status route does.

const ctx: ReducerContext = {
  menu: {
    revision: 3,
    items: [
      { id: 'm-tea', name: 'Tea', price: 20, categoryId: 'c-hot', isVegetarian: true },
      { id: 'm-dosa', name: 'Dosa', price: 120, categoryId: 'c-food', isAvailable: false },
      { id: 'm-water', name: 'Water', price: 15, requiresKitchen: false },
      {
        id: 'm-coffee',
        name: 'Coffee',
        price: 40,
        modifiers: { sizes: [{ id: 's-l', name: 'Large', price: 10 }] },
      },
    ],
    categories: [{ id: 'c-hot', requiresKitchen: true }],
  },
  tax: { mode: 'flat' },
  taxDefaults: { regimeDefaultRate: 5, flatRate: 5 },
  serviceChargeRate: 10,
};

let seq = 0;
const ORDER = '0192f3a1-7c00-7abc-8def-000000000001';
const L = (n: number) => `0192f3a1-7c00-7abc-8def-1000000000${String(n).padStart(2, '0')}`;
function cmd(kind: OfflineCommandKind, payload: Record<string, unknown>, extra: Partial<OfflineCommand> = {}): OfflineCommand {
  seq += 1;
  return {
    v: 1,
    id: `0192f3a1-7c00-7abc-8def-2000000000${String(seq).padStart(2, '0')}`,
    businessId: 'b-1',
    deviceId: 'd-1',
    seq,
    prevHash: '',
    actorUserId: 'u-1',
    capturedAt: `2026-10-15T10:00:${String(seq).padStart(2, '0')}.000Z`,
    clock: { skewMs: 0, highWater: '2026-10-15T10:00:00.000Z' },
    grantId: 'g-1',
    menuRevision: 3,
    kind,
    dependsOn: [],
    payload,
    sig: 'x',
    ...extra,
  };
}

const create = () =>
  cmd('order.create', {
    orderType: 'dine_in',
    tableNumber: '4',
    items: [
      { menuItemId: 'm-tea', name: 'Tea', quantity: 2, basePrice: 999 },
      { menuItemId: 'm-water', name: 'Water', quantity: 1, basePrice: 15 },
      { menuItemId: 'm-coffee', name: 'Coffee', quantity: 1, basePrice: 40, modifiers: { size: { id: 's-l' } } },
    ],
    offline: { orderId: ORDER, lineIds: [L(1), L(2), L(3)], localRef: 'A1-0001', callLabel: 'A1' },
  });


const readiness = (statuses: string[]) =>
  deriveReadiness(statuses.map((status, i) => ({ id: `l${i}`, status })));
const can = { act: true, station: false, canComplete: true };

describe('kdsTicketAction', () => {
  it('Start while any line waits', () => {
    expect(kdsTicketAction(readiness(['pending', 'preparing']), can)).toBe('start');
  });

  it('CE-9: All ready on the whole board once cooking, not only on a station', () => {
    expect(kdsTicketAction(readiness(['preparing', 'ready']), can)).toBe('ready');
    expect(kdsTicketAction(readiness(['preparing']), { ...can, station: true })).toBe('ready');
  });

  it('Complete once all ready, whole board only, and only with the right', () => {
    expect(kdsTicketAction(readiness(['ready', 'served', 'cancelled']), can)).toBe('complete');
    expect(kdsTicketAction(readiness(['ready']), { ...can, station: true })).toBeNull();
    expect(kdsTicketAction(readiness(['ready']), { ...can, canComplete: false })).toBeNull();
  });

  it('nothing without the right to act, or with no live lines', () => {
    expect(kdsTicketAction(readiness(['preparing']), { ...can, act: false })).toBeNull();
    expect(kdsTicketAction(readiness(['cancelled']), can)).toBeNull();
    expect(kdsTicketAction(readiness([]), can)).toBeNull();
  });
});

describe('kdsBulkLineIds', () => {
  const lines = [
    { id: 'a', status: 'pending' },
    { id: 'b', status: 'preparing' },
    { id: 'c', status: 'ready' },
    { id: 'd', status: 'served' },
    { id: 'e', status: 'cancelled' },
  ];
  it('Start moves the waiting lines; Ready every line not yet ready', () => {
    expect(kdsBulkLineIds(lines, 'preparing')).toEqual(['a']);
    expect(kdsBulkLineIds(lines, 'ready')).toEqual(['a', 'b']);
  });
});

describe('All ready offline (kds.itemStatus with several lines)', () => {
  it('moves every cooking line to ready; Complete is kitchen done, never closed', () => {
    let s = applyCommand(
      {},
      cmd('order.create', {
        orderType: 'dine_in',
        tableNumber: '4',
        items: [
          { menuItemId: 'm-tea', name: 'Tea', quantity: 2, basePrice: 20 },
          { menuItemId: 'm-water', name: 'Water', quantity: 1, basePrice: 15 },
          { menuItemId: 'm-coffee', name: 'Coffee', quantity: 1, basePrice: 40 },
        ],
        offline: { orderId: ORDER, lineIds: [L(1), L(2), L(3)], localRef: 'A1-0001', callLabel: 'A1' },
      }),
      ctx,
    );
    // The board leaves the ready-to-serve water out (KitchenDisplay).
    const board = () => s[ORDER]!.items.filter((i) => i.id !== L(2));
    s = applyCommand(
      s,
      cmd('kds.itemStatus', { orderId: ORDER, itemIds: kdsBulkLineIds(board(), 'preparing'), status: 'preparing' }),
      ctx,
    );
    s = applyCommand(s, cmd('kds.itemStatus', { orderId: ORDER, itemIds: [L(3)], status: 'ready' }), ctx);
    expect(kdsTicketAction(deriveReadiness(board()), can)).toBe('ready');

    const ids = kdsBulkLineIds(board(), 'ready');
    expect(ids).toEqual([L(1)]);
    s = applyCommand(s, cmd('kds.itemStatus', { orderId: ORDER, itemIds: ids, status: 'ready' }), ctx);
    expect(s[ORDER]!.items.map((i) => i.status)).toEqual(['ready', 'ready', 'ready']);
    expect(kdsTicketAction(deriveReadiness(board()), can)).toBe('complete');

    // Replayed (the outbox resends): the same end state.
    const again = applyCommand(s, cmd('kds.itemStatus', { orderId: ORDER, itemIds: [L(1), L(3)], status: 'ready' }), ctx);
    expect(again[ORDER]!.items).toEqual(s[ORDER]!.items);

    // #234: kitchen done is `serving`; unpaid, it stays open.
    s = applyCommand(s, cmd('order.status', { orderId: ORDER, status: 'serving' }), ctx);
    expect(s[ORDER]!.status).toBe('serving');
  });
});

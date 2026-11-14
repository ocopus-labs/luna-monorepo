import { describe, expect, it } from 'vitest';
import type { PosTable } from '@ocopus/client-core';
import {
  elapsedLabel,
  floorAction,
  floorSections,
  floorStatus,
  minutesSeated,
  tillForRound,
  tillForTable,
} from './floor';

const NOW = Date.parse('2026-10-13T13:00:00Z');

function table(over: Partial<PosTable> = {}): PosTable {
  return {
    id: 't1',
    number: '1',
    name: 'T1',
    capacity: 4,
    status: 'available',
    section: null,
    session: null,
    awaitingApproval: 0,
    ...over,
  };
}

const session = {
  orderId: 'o1',
  orderNumber: 'ORD-0042',
  startedAt: '2026-10-13T12:35:00Z',
  totalMinor: 54000n,
  itemCount: 3,
};

describe('Captain floor (NAT-04)', () => {
  it('reads a table as free, occupied, reserved or unavailable', () => {
    expect(floorStatus(table())).toBe('free');
    expect(floorStatus(table({ status: 'occupied', session }))).toBe('occupied');
    expect(floorStatus(table({ status: 'occupied' }))).toBe('occupied');
    expect(floorStatus(table({ status: 'reserved' }))).toBe('reserved');
    expect(floorStatus(table({ status: 'maintenance' }))).toBe('unavailable');
  });

  it('times the seating', () => {
    const t = table({ status: 'occupied', session });
    expect(minutesSeated(t, NOW)).toBe(25);
    expect(minutesSeated(table(), NOW)).toBeNull();
    expect(elapsedLabel(25)).toBe('25 min');
    expect(elapsedLabel(65)).toBe('1 h 5 min');
    expect(elapsedLabel(null)).toBeNull();
  });

  it('lists sections in first-seen order', () => {
    expect(
      floorSections([
        table({ section: 'Patio' }),
        table({ section: null }),
        table({ section: 'Patio' }),
      ]),
    ).toEqual(['Patio', '']);
  });

  it('a free table starts an order; an open one offers a round; out of service does nothing', () => {
    expect(floorAction(table())).toEqual({ kind: 'order', tableId: 't1' });
    expect(floorAction(table({ status: 'occupied', session })).kind).toBe('open');
    expect(floorAction(table({ status: 'reserved' })).kind).toBe('start');
    expect(floorAction(table({ status: 'maintenance' })).kind).toBe('none');
  });

  it('sends the waiter to the till for that table and back to the floor', () => {
    expect(tillForTable('/restaurant/acme', 't 1')).toBe(
      '/restaurant/acme/pos?table=t%201&from=captain',
    );
    expect(tillForRound('/restaurant/acme', 'o1')).toBe(
      '/restaurant/acme/pos?addTo=o1&from=captain',
    );
  });
});

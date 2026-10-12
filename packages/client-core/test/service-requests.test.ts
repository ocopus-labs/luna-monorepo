import { describe, expect, it } from 'vitest';
import { applyServiceCallEvent, guestTableKey, type ServiceCall } from '../src';

const call = (over: Partial<ServiceCall> = {}): ServiceCall => ({
  id: 'c1',
  tableId: 't1',
  tableLabel: 'T1',
  type: 'waiter',
  status: 'open',
  ackById: null,
  ackByName: null,
  createdAt: '2026-10-12T12:00:00.000Z',
  acknowledgedAt: null,
  ...over,
});

describe('applyServiceCallEvent (restroiq-gaps-brief §2)', () => {
  it('adds a new call, oldest first', () => {
    const list = [call({ id: 'b', createdAt: '2026-10-12T12:05:00.000Z' })];
    const next = applyServiceCallEvent(list, call({ id: 'a' }));
    expect(next.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('updates in place on On my way, with who took it', () => {
    const next = applyServiceCallEvent([call()], {
      ...call(),
      status: 'acknowledged',
      ackById: 'u1',
      ackByName: 'Asha',
      acknowledgedAt: '2026-10-12T12:01:00.000Z',
    });
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ status: 'acknowledged', ackByName: 'Asha', ackById: 'u1' });
  });

  it.each(['resolved', 'cancelled', 'expired'] as const)('drops a %s call', (status) => {
    expect(applyServiceCallEvent([call(), call({ id: 'c2' })], call({ status }))).toEqual([
      call({ id: 'c2' }),
    ]);
  });

  it('guest keys tell a QR table from a tracker', () => {
    expect(guestTableKey({ table: '4', t: 'x' })).toBe('table:4');
    expect(guestTableKey({ trackingToken: 'trk' })).toBe('trk:trk');
  });
});

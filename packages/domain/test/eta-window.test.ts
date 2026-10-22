import { describe, expect, it } from 'vitest';
import { DELIVERY_ETA_SPREAD_MINUTES, deliveryEta, etaWindow } from '../src/eta-window';

const at = (iso: string) => new Date(iso);

describe('etaWindow (CX4, plan §4.11)', () => {
  it('starts at the estimate rounded down to five minutes and spans the spread', () => {
    expect(etaWindow(at('2026-10-22T14:42:30.000Z'), 15)).toEqual({
      from: '2026-10-22T14:40:00.000Z',
      to: '2026-10-22T14:55:00.000Z',
    });
  });

  it('an estimate on a five-minute mark starts there', () => {
    expect(etaWindow(at('2026-10-22T14:40:00.000Z'), 10)).toEqual({
      from: '2026-10-22T14:40:00.000Z',
      to: '2026-10-22T14:50:00.000Z',
    });
  });

  it('defaults to the delivery spread', () => {
    const w = etaWindow(at('2026-10-22T14:40:00.000Z'))!;
    expect(Date.parse(w.to) - Date.parse(w.from)).toBe(DELIVERY_ETA_SPREAD_MINUTES * 60_000);
  });

  it('a late estimate slides forward to the next five minutes after now, never into the past', () => {
    expect(etaWindow(at('2026-10-22T14:20:00.000Z'), 15, at('2026-10-22T14:31:10.000Z'))).toEqual({
      from: '2026-10-22T14:35:00.000Z',
      to: '2026-10-22T14:50:00.000Z',
    });
  });

  it('null for an invalid date or spread', () => {
    expect(etaWindow(new Date('nope'))).toBeNull();
    expect(etaWindow(at('2026-10-22T14:40:00.000Z'), 0)).toBeNull();
  });
});

describe('deliveryEta', () => {
  const base = {
    status: 'preparing',
    createdAt: at('2026-10-22T14:00:00.000Z'),
    readyBy: null,
    prepMinutes: 20,
    travelMinutes: 25,
    deliveryStatus: 'pending',
    pickedUpAt: null,
  };
  const now = at('2026-10-22T14:05:00.000Z');

  it('placed + usual prep + minutes on the road', () => {
    // 14:00 + 20 + 25 = 14:45.
    expect(deliveryEta(base, now)).toEqual({
      from: '2026-10-22T14:45:00.000Z',
      to: '2026-10-22T15:00:00.000Z',
    });
  });

  it('the staff accept ETA replaces the usual prep time', () => {
    expect(deliveryEta({ ...base, readyBy: at('2026-10-22T14:32:00.000Z') }, now)).toEqual({
      // 14:32 + 25 = 14:57 → 14:55.
      from: '2026-10-22T14:55:00.000Z',
      to: '2026-10-22T15:10:00.000Z',
    });
  });

  it('re-estimated from pick-up once the rider has it', () => {
    expect(
      deliveryEta(
        {
          ...base,
          deliveryStatus: 'in_transit',
          pickedUpAt: at('2026-10-22T14:50:00.000Z'),
        },
        at('2026-10-22T14:51:00.000Z'),
      ),
    ).toEqual({ from: '2026-10-22T15:15:00.000Z', to: '2026-10-22T15:30:00.000Z' });
  });

  it('none without minutes on the road (no zone)', () => {
    expect(deliveryEta({ ...base, travelMinutes: null }, now)).toBeNull();
    expect(deliveryEta({ ...base, travelMinutes: 0 }, now)).toBeNull();
  });

  it('none once the order or the delivery ended', () => {
    expect(deliveryEta({ ...base, status: 'completed' }, now)).toBeNull();
    expect(deliveryEta({ ...base, status: 'cancelled' }, now)).toBeNull();
    expect(deliveryEta({ ...base, deliveryStatus: 'delivered' }, now)).toBeNull();
    expect(deliveryEta({ ...base, deliveryStatus: 'failed' }, now)).toBeNull();
  });
});

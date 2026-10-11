import { describe, expect, it } from 'vitest';
import { callNumber, dailyOf, parseDisplayQueue, parseOrder } from '../src';

// BE-ORD-11 / BE-POS-09: the daily call number, with the last-4 fallback.
describe('call number', () => {
  it('uses the daily number when the API has one', () => {
    expect(callNumber({ orderNumber: 'ORD-MUX6YM3N-C2D4', dailyNumber: 27 })).toBe('27');
  });

  it('falls back to the order number’s last part for older orders', () => {
    expect(callNumber({ orderNumber: 'ORD-MUX6YM3N-C2D4', dailyNumber: null })).toBe('C2D4');
    expect(callNumber({ orderNumber: 'ORD-MUX6YM3N-C2D4' })).toBe('C2D4');
  });

  it('accepts only positive integers', () => {
    expect(dailyOf(3)).toBe(3);
    expect(dailyOf('12')).toBe(12);
    expect(dailyOf(0)).toBeNull();
    expect(dailyOf(-1)).toBeNull();
    expect(dailyOf(2.5)).toBeNull();
    expect(dailyOf(null)).toBeNull();
  });

  it('orders and the display queue carry it', () => {
    expect(parseOrder({ id: 'o-1', orderNumber: 'ORD-1-AB12', dailyNumber: 4 }).dailyNumber).toBe(4);
    const q = parseDisplayQueue({
      businessName: 'B',
      orders: [
        { id: 'a', orderNumber: 'ORD-1-AB12', dailyNumber: 4, status: 'completed', completedAt: '2026-10-07T10:00:00.000Z' },
        { id: 'b', orderNumber: 'ORD-1-CD34', status: 'ready' },
      ],
    });
    expect(q.orders).toEqual([
      {
        id: 'a',
        orderNumber: 'ORD-1-AB12',
        dailyNumber: 4,
        callNumber: '4',
        status: 'completed',
        orderType: '',
        createdAt: null,
        updatedAt: null,
        readyAt: null,
        completedAt: '2026-10-07T10:00:00.000Z',
      },
      {
        id: 'b',
        orderNumber: 'ORD-1-CD34',
        dailyNumber: null,
        callNumber: 'CD34',
        status: 'ready',
        orderType: '',
        createdAt: null,
        updatedAt: null,
        readyAt: null,
        completedAt: null,
      },
    ]);
    // An old API: defaults for the board fields (BE-PUB-02).
    expect(q).toMatchObject({
      timezone: 'Asia/Kolkata',
      palette: 'ledger',
      readyWindowMinutes: 5,
      serverTime: null,
    });
  });

  it('reads the BE-PUB-02 board fields and prefers the server callNumber', () => {
    const q = parseDisplayQueue({
      businessName: 'B',
      timezone: 'Asia/Dubai',
      palette: 'stone',
      readyWindowMinutes: 10,
      serverTime: '2026-10-11T10:00:00.000Z',
      orders: [
        {
          id: 'a',
          orderNumber: 'ORD-1-AB12',
          callNumber: '17',
          status: 'ready',
          orderType: 'takeaway',
          readyAt: '2026-10-11T09:58:00.000Z',
        },
      ],
    });
    expect(q).toMatchObject({
      timezone: 'Asia/Dubai',
      palette: 'stone',
      readyWindowMinutes: 10,
      serverTime: '2026-10-11T10:00:00.000Z',
    });
    expect(q.orders[0]).toMatchObject({
      callNumber: '17',
      orderType: 'takeaway',
      readyAt: '2026-10-11T09:58:00.000Z',
    });
  });
});

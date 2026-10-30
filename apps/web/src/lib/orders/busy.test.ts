import { describe, expect, it } from 'vitest';
import type { OrderActivity } from '@ocopus/client-core';
import {
  addDays,
  busiestHours,
  calendarDays,
  hourInZone,
  hourRange,
  ordersBy,
  rosePetals,
  totalOrders,
} from './busy';

const activity = (hours: Record<number, number>, days: [string, number][] = []): OrderActivity => ({
  from: days[0]?.[0] ?? '2026-10-30',
  to: days.at(-1)?.[0] ?? '2026-10-30',
  timeZone: 'Asia/Kolkata',
  days: days.map(([date, orders]) => ({ date, orders, cancelled: 0 })),
  hours: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: hours[hour] ?? 0 })),
});

describe('orders busy helpers', () => {
  it('reads the hour on the outlet clock, not the browser', () => {
    // 2026-10-30 04:00 UTC = 09:30 IST = 00:00 New York (EDT)
    const ms = Date.parse('2026-10-30T04:00:00Z');
    expect(hourInZone(ms, 'Asia/Kolkata')).toBe(9);
    expect(hourInZone(ms, 'America/New_York')).toBe(0);
  });

  it('moves day keys across month ends', () => {
    expect(addDays('2026-11-01', -7)).toBe('2026-10-25');
    expect(addDays('2026-10-30', 1)).toBe('2026-10-31');
  });

  it('counts orders so far, by this hour, and says nothing without data', () => {
    const a = activity({ 9: 2, 12: 5, 20: 4 });
    expect(ordersBy(a, 12)).toBe(7);
    expect(ordersBy(a, 8)).toBe(0);
    expect(ordersBy(null, 12)).toBeNull();
  });

  it('draws 24 petals, names every third hour, and lights the busiest', () => {
    const a = activity({ 12: 5, 13: 5, 20: 1 });
    const petals = rosePetals(a, { to: 'to', orders: (n) => `${n} orders` });
    expect(petals).toHaveLength(24);
    expect(petals[12]).toMatchObject({ id: 'h-12', label: '12', value: 5, display: '5 orders' });
    expect(petals[13]!.label).toBe('');
    expect(petals[13]!.longLabel).toBe('13:00 to 14:00');
    expect(busiestHours(a)).toEqual(['h-12', 'h-13']);
    expect(busiestHours(activity({}))).toEqual([]);
    expect(hourRange(23, 'to')).toBe('23:00 to 00:00');
  });

  it('maps days for the calendar and totals them', () => {
    const a = activity({}, [
      ['2026-10-29', 3],
      ['2026-10-30', 0],
    ]);
    expect(calendarDays(a, (n) => `${n} orders`)).toEqual([
      { date: '2026-10-29', value: 3, display: '3 orders', short: '3' },
      { date: '2026-10-30', value: 0, display: '0 orders', short: '0' },
    ]);
    expect(totalOrders(a)).toBe(3);
    expect(totalOrders(undefined)).toBe(0);
  });
});

describe('without full analytics (hours: null)', () => {
  it('says nothing about hours', () => {
    const a = { ...activity({ 9: 2 }), hours: null };
    expect(ordersBy(a, 12)).toBeNull();
    expect(rosePetals(a, { to: 'to', orders: String })).toEqual([]);
    expect(busiestHours(a)).toEqual([]);
  });
});

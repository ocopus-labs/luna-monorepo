import { describe, expect, it } from 'vitest';
import {
  COVER_MIN_HISTORY_DAYS,
  COVER_WINDOW_DAYS,
  daysOfCover,
  observedUsageDays,
  roundCoverDays,
} from '../src/inventory';

const now = new Date('2026-11-15T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

describe('observedUsageDays', () => {
  it('no usage is 0 days', () => {
    expect(observedUsageDays(null, now)).toBe(0);
    expect(observedUsageDays(undefined, now)).toBe(0);
    expect(observedUsageDays('not a date', now)).toBe(0);
  });

  it('a part day counts as a day, at least 1', () => {
    expect(observedUsageDays(hoursAgo(2), now)).toBe(1);
    expect(observedUsageDays(hoursAgo(0), now)).toBe(1);
    expect(observedUsageDays(hoursAgo(25), now)).toBe(2);
    expect(observedUsageDays(hoursAgo(72).toISOString(), now)).toBe(3);
  });

  it('never more than the window', () => {
    expect(observedUsageDays(hoursAgo(24 * 40), now)).toBe(COVER_WINDOW_DAYS);
    expect(observedUsageDays(hoursAgo(24 * 40), now, 7)).toBe(7);
  });
});

describe('roundCoverDays', () => {
  it('1 dp under 10 days, whole days above, always rounded down', () => {
    expect(roundCoverDays(4.78)).toBe(4.7);
    expect(roundCoverDays(9.99)).toBe(9.9);
    expect(roundCoverDays(10.9)).toBe(10);
    expect(roundCoverDays(132.33)).toBe(132);
    expect(roundCoverDays(0.04)).toBe(0);
    expect(roundCoverDays(-3)).toBe(0);
    expect(roundCoverDays(Number.NaN)).toBe(0);
  });
});

describe('daysOfCover (CE-8)', () => {
  it('no usage: none', () => {
    expect(daysOfCover({ stock: 19850, used: 0, observedDays: 14 })).toEqual({ state: 'none' });
    expect(daysOfCover({ stock: 19850, used: -150, observedDays: 3 })).toEqual({ state: 'none' });
    expect(daysOfCover({ stock: 19850, used: 150, observedDays: 0 })).toEqual({ state: 'none' });
  });

  it('one sale today: not enough history, not "1852.6 days"', () => {
    expect(daysOfCover({ stock: 19850, used: 150, observedDays: 1 })).toEqual({
      state: 'short_history',
      observedDays: 1,
    });
    expect(
      daysOfCover({ stock: 19850, used: 150, observedDays: COVER_MIN_HISTORY_DAYS - 1 }).state,
    ).toBe('short_history');
  });

  it('divides by the days actually observed, not the whole window', () => {
    // 3 days at 1.5 L a day: 19.85 L lasts 13 days (the old 14-day divisor said 61).
    const c = daysOfCover({ stock: 19850, used: 4500, observedDays: 3 });
    expect(c).toEqual({ state: 'days', dailyUsage: 1500, days: 13 });
  });

  it('a full window behaves as before', () => {
    expect(daysOfCover({ stock: 4780, used: 14000, observedDays: 14 })).toEqual({
      state: 'days',
      dailyUsage: 1000,
      days: 4.7,
    });
  });

  it('out of stock or negative is 0 days', () => {
    expect(daysOfCover({ stock: 0, used: 3000, observedDays: 5 })).toMatchObject({ days: 0 });
    expect(daysOfCover({ stock: -120, used: 3000, observedDays: 5 })).toMatchObject({ days: 0 });
  });

  it('a custom minimum history', () => {
    expect(daysOfCover({ stock: 100, used: 50, observedDays: 1, minHistoryDays: 1 })).toEqual({
      state: 'days',
      dailyUsage: 50,
      days: 2,
    });
  });
});

/**
 * What a figure is compared with (analytics-brief §3 "Comparisons", D4):
 * today → the same weekday last week up to the same time of day; any other
 * range → the same number of days immediately before. Wall-clock arithmetic
 * in the business timezone, so a DST change never shifts the cutoff hour.
 * And the server-side delta: no percentage against a zero base.
 */
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { formatTimeInTz } from 'src/lib/common/utils/date.util';
import { changeOf, compareRange, isToday } from './compare';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

describe('compareRange — today (same weekday, same time)', () => {
  // Saturday 10 Oct 2026, 14:05 IST.
  const now = new Date('2026-10-10T08:35:00.000Z');
  const today = parseFinanceRange('2026-10-10', '2026-10-10', IST);

  it('is same_weekday against last Saturday, cut at 14:05', () => {
    expect(isToday(today, now)).toBe(true);
    const c = compareRange(today, now);
    expect(c.mode).toBe('same_weekday');
    expect(c.cutoff).toBe('14:05');
    expect(c.previous.from).toBe('2026-10-03');
    expect(c.previous.to).toBe('2026-10-03');
    // Sat 3 Oct 00:00 IST → Sat 3 Oct 14:05 IST.
    expect(c.previous.start.toISOString()).toBe('2026-10-02T18:30:00.000Z');
    expect(c.previous.end.toISOString()).toBe('2026-10-03T08:35:00.000Z');
    expect(formatTimeInTz(c.previous.end, IST)).toBe('14:05');
  });

  it('cuts the current window at now, so a half day meets a half day', () => {
    const c = compareRange(today, now);
    expect(c.current.start.toISOString()).toBe('2026-10-09T18:30:00.000Z');
    expect(c.current.end).toEqual(now);
    // Both windows are the same length.
    expect(c.current.end.getTime() - c.current.start.getTime()).toBe(
      c.previous.end.getTime() - c.previous.start.getTime(),
    );
  });

  it('"today" is the business day, not the UTC day', () => {
    // 01:30 IST on 11 Oct is still 10 Oct in UTC.
    const early = new Date('2026-10-10T20:00:00.000Z');
    expect(isToday(today, early)).toBe(false);
    expect(
      isToday(parseFinanceRange('2026-10-11', '2026-10-11', IST), early),
    ).toBe(true);
    const c = compareRange(
      parseFinanceRange('2026-10-11', '2026-10-11', IST),
      early,
    );
    expect(c.previous.from).toBe('2026-10-04');
    expect(c.cutoff).toBe('01:30');
  });
});

describe('compareRange — DST (America/New_York, clocks back 1 Nov 2026)', () => {
  it('on the DST-end day the cutoff keeps the same wall clock', () => {
    // Sun 1 Nov 2026 14:05 EST (UTC−5).
    const now = new Date('2026-11-01T19:05:00.000Z');
    const c = compareRange(
      parseFinanceRange('2026-11-01', '2026-11-01', NY),
      now,
    );
    expect(c.mode).toBe('same_weekday');
    expect(c.cutoff).toBe('14:05');
    expect(c.previous.from).toBe('2026-10-25');
    // Sun 25 Oct 14:05 EDT (UTC−4): 7 days and 1 hour earlier in UTC, not 168h.
    expect(c.previous.end.toISOString()).toBe('2026-10-25T18:05:00.000Z');
    expect(formatTimeInTz(c.previous.end, NY)).toBe('14:05');
    expect(c.previous.start.toISOString()).toBe('2026-10-25T04:00:00.000Z');
    expect(formatTimeInTz(c.previous.start, NY)).toBe('00:00');
  });

  it('the day after DST end compares with the EDT Monday at the same time', () => {
    // Mon 2 Nov 2026 09:00 EST.
    const now = new Date('2026-11-02T14:00:00.000Z');
    const c = compareRange(
      parseFinanceRange('2026-11-02', '2026-11-02', NY),
      now,
    );
    expect(c.previous.from).toBe('2026-10-26');
    // Mon 26 Oct 09:00 EDT.
    expect(c.previous.end.toISOString()).toBe('2026-10-26T13:00:00.000Z');
    expect(c.cutoff).toBe('09:00');
  });

  it('a week spanning DST end: the previous week ends where this one starts', () => {
    const range = parseFinanceRange('2026-11-01', '2026-11-07', NY);
    const c = compareRange(range, new Date('2026-11-20T15:00:00.000Z'));
    expect(c.mode).toBe('previous_period');
    expect(c.previous.from).toBe('2026-10-25');
    expect(c.previous.to).toBe('2026-10-31');
    expect(c.previous.end).toEqual(range.start);
    expect(formatTimeInTz(c.previous.start, NY)).toBe('00:00');
  });
});

describe('compareRange — any other range (previous period)', () => {
  const now = new Date('2026-10-10T08:35:00.000Z');

  it('a 7-day range compares with the 7 days before it', () => {
    const range = parseFinanceRange('2026-10-01', '2026-10-07', IST);
    const c = compareRange(range, now);
    expect(c.mode).toBe('previous_period');
    expect(c.cutoff).toBeNull();
    expect(c.previous.from).toBe('2026-09-24');
    expect(c.previous.to).toBe('2026-09-30');
    // 24 Sep 00:00 IST → 1 Oct 00:00 IST: contiguous with the current range.
    expect(c.previous.start.toISOString()).toBe('2026-09-23T18:30:00.000Z');
    expect(c.previous.end).toEqual(range.start);
    // The current window is the whole range.
    expect(c.current).toEqual({ start: range.start, end: range.end });
  });

  it('a 7-day range ending today is still previous_period (not cut at now)', () => {
    const range = parseFinanceRange('2026-10-04', '2026-10-10', IST);
    const c = compareRange(range, now);
    expect(c.mode).toBe('previous_period');
    expect(c.previous.from).toBe('2026-09-27');
    expect(c.previous.to).toBe('2026-10-03');
  });

  it('a single past day compares with the day before, not the same weekday', () => {
    const c = compareRange(
      parseFinanceRange('2026-10-09', '2026-10-09', IST),
      now,
    );
    expect(c.mode).toBe('previous_period');
    expect(c.previous.from).toBe('2026-10-08');
    expect(c.previous.to).toBe('2026-10-08');
    expect(c.cutoff).toBeNull();
  });

  it('a range across a month end keeps its length', () => {
    const c = compareRange(
      parseFinanceRange('2026-03-01', '2026-03-31', IST),
      now,
    );
    expect(c.previous.from).toBe('2026-01-29');
    expect(c.previous.to).toBe('2026-02-28');
  });
});

describe('changeOf', () => {
  it('a zero base has no percentage ("new"), never Infinity', () => {
    expect(changeOf(10, 0)).toEqual({
      previous: 0,
      change: 10,
      changePct: null,
    });
    expect(changeOf(0, 0).changePct).toBeNull();
  });

  it('110 vs 100 is +10%', () => {
    expect(changeOf(110, 100)).toEqual({
      previous: 100,
      change: 10,
      changePct: 10,
    });
  });

  it('a fall is negative; one decimal place', () => {
    expect(changeOf(1, 3).changePct).toBe(-66.7);
    expect(changeOf(0, 250)).toEqual({
      previous: 250,
      change: -250,
      changePct: -100,
    });
  });

  it('a negative base (a refund-heavy period) measures against its size', () => {
    // −100 → −50 is an improvement of 50, +50%.
    expect(changeOf(-50, -100)).toEqual({
      previous: -100,
      change: 50,
      changePct: 50,
    });
  });

  it('the change is rounded to the paisa', () => {
    expect(changeOf(0.3, 0.1).change).toBe(0.2);
  });
});

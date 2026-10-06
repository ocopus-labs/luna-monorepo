import {
  PEAK_HOURS,
  TODAY_HOURS,
  bucketsForPeriod,
  clampToRenderedHour,
  dayKeysInRange,
  hourLabel,
  isOpenNow,
  percentChange,
  windowForPeriod,
} from './account.util';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

describe('windowForPeriod', () => {
  // 2026-07-19T06:00Z is 11:30 on the 19th in IST, 02:00 on the 19th in NY.
  const now = new Date('2026-07-19T06:00:00.000Z');

  it('bounds `today` by the outlet day, not the server day', () => {
    const ist = windowForPeriod('today', IST, now);
    // IST midnight on the 19th is 18:30Z on the 18th.
    expect(ist.range.start.toISOString()).toBe('2026-07-18T18:30:00.000Z');
    expect(ist.range.end.toISOString()).toBe('2026-07-19T18:30:00.000Z');

    const ny = windowForPeriod('today', NY, now);
    expect(ny.range.start.toISOString()).toBe('2026-07-19T04:00:00.000Z');
  });

  it('makes the comparison window the same length, immediately before', () => {
    const { range, previous } = windowForPeriod('7d', IST, now);
    expect(previous.end.getTime()).toBe(range.start.getTime());
    expect(range.end.getTime() - range.start.getTime()).toBe(
      previous.end.getTime() - previous.start.getTime(),
    );
  });

  it('covers exactly 7 and 30 days for the rolling day periods', () => {
    expect(
      dayKeysInRange(windowForPeriod('7d', IST, now).range, IST),
    ).toHaveLength(7);
    expect(
      dayKeysInRange(windowForPeriod('30d', IST, now).range, IST),
    ).toHaveLength(30);
  });

  it('leaves month and year rolling, ending at the close of today', () => {
    const month = windowForPeriod('month', IST, now);
    const today = windowForPeriod('today', IST, now);
    expect(month.range.end.getTime()).toBe(today.range.end.getTime());
    // Rolling one month back, not the 1st of the calendar month.
    expect(month.range.start.toISOString()).toBe('2026-06-18T18:30:00.000Z');
  });
});

describe('bucketsForPeriod', () => {
  const now = new Date('2026-07-19T06:00:00.000Z');
  const daysFor = (period: Parameters<typeof windowForPeriod>[0]) =>
    dayKeysInRange(windowForPeriod(period, IST, now).range, IST);

  it('labels 7d with weekday names, one bucket per day', () => {
    const buckets = bucketsForPeriod('7d', daysFor('7d'));
    expect(buckets).toHaveLength(7);
    expect(buckets.map((b) => b.label)).toEqual([
      'Mon',
      'Tue',
      'Wed',
      'Thu',
      'Fri',
      'Sat',
      'Sun',
    ]);
  });

  it('labels year with month names, one bucket per calendar month', () => {
    // The window rolls back 12 months from 19 Jul 2026, so it opens mid-Jul
    // 2025 and closes mid-Jul 2026 — 13 calendar months, both partial.
    const buckets = bucketsForPeriod('year', daysFor('year'));
    expect(buckets.map((b) => b.label)).toEqual([
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
    ]);
  });

  it('keeps every label within the 3-character axis limit', () => {
    for (const period of ['7d', '30d', 'month', 'year'] as const) {
      for (const bucket of bucketsForPeriod(period, daysFor(period))) {
        expect(bucket.label.length).toBeLessThanOrEqual(3);
      }
    }
    for (const hour of TODAY_HOURS) {
      expect(hourLabel(hour).length).toBeLessThanOrEqual(3);
    }
  });

  it('assigns every day in the window to exactly one bucket', () => {
    for (const period of ['7d', '30d', 'month', 'year'] as const) {
      const days = daysFor(period);
      const assigned = bucketsForPeriod(period, days).flatMap((b) => b.days);
      expect(assigned).toEqual(days);
    }
  });

  it('returns no buckets for an empty window', () => {
    expect(bucketsForPeriod('30d', [])).toEqual([]);
  });
});

describe('hour helpers', () => {
  it('renders 12-hour labels', () => {
    expect(hourLabel(9)).toBe('9a');
    expect(hourLabel(12)).toBe('12p');
    expect(hourLabel(20)).toBe('8p');
  });

  it('folds out-of-window hours into the edge buckets so nothing is lost', () => {
    expect(clampToRenderedHour(2)).toBe(9);
    expect(clampToRenderedHour(23)).toBe(20);
    expect(clampToRenderedHour(14)).toBe(14);
  });

  it('covers 09:00-21:00 for peak hours', () => {
    expect(PEAK_HOURS[0]).toBe(9);
    expect(PEAK_HOURS[PEAK_HOURS.length - 1]).toBe(21);
  });
});

describe('percentChange', () => {
  it('returns a signed percentage to one decimal place', () => {
    expect(percentChange(120, 100)).toBe(20);
    expect(percentChange(90, 100)).toBe(-10);
    expect(percentChange(133, 100)).toBe(33);
  });

  it('returns 0 rather than Infinity when there is no prior data', () => {
    // The KPI card hides its badge on 0, which is the honest rendering of
    // "nothing to compare against".
    expect(percentChange(500, 0)).toBe(0);
    expect(percentChange(0, 0)).toBe(0);
  });
});

describe('isOpenNow', () => {
  // 2026-07-19 is a Sunday; 12:00Z is 17:30 IST.
  const middaySunday = new Date('2026-07-19T12:00:00.000Z');

  it('reads the outlet timezone, not the server zone', () => {
    const hours = { Sunday: { open: '17:00', close: '23:00' } };
    expect(isOpenNow(hours, IST, middaySunday)).toBe(true);
    // Same instant is 08:00 in New York — before opening.
    expect(isOpenNow(hours, NY, middaySunday)).toBe(false);
  });

  it('honours an explicit closed day', () => {
    expect(
      isOpenNow(
        { Sunday: { open: '09:00', close: '23:00', isClosed: true } },
        IST,
        middaySunday,
      ),
    ).toBe(false);
  });

  it('handles a window that crosses midnight', () => {
    // Saturday 18:00 -> 02:00. At 00:30 IST Sunday the bar is still open.
    const lateNight = new Date('2026-07-18T19:00:00.000Z'); // 00:30 IST Sunday
    expect(
      isOpenNow(
        { Saturday: { open: '18:00', close: '02:00' } },
        IST,
        lateNight,
      ),
    ).toBe(true);
    // ...but not at 17:30 IST Sunday, which is outside Saturday's window.
    expect(
      isOpenNow(
        { Saturday: { open: '18:00', close: '02:00' } },
        IST,
        middaySunday,
      ),
    ).toBe(false);
  });

  it('treats unconfigured hours as open rather than shut', () => {
    // Absence of configuration is not evidence of closure — reporting every
    // unconfigured outlet as closed would be worse than the reverse.
    expect(isOpenNow(null, IST, middaySunday)).toBe(true);
    expect(isOpenNow({}, IST, middaySunday)).toBe(true);
    expect(
      isOpenNow(
        { Monday: { open: '09:00', close: '17:00' } },
        IST,
        middaySunday,
      ),
    ).toBe(true);
  });

  it('is closed outside a configured same-day window', () => {
    expect(
      isOpenNow(
        { Sunday: { open: '09:00', close: '17:00' } },
        IST,
        middaySunday,
      ),
    ).toBe(false);
  });

  it('ignores malformed time strings instead of throwing', () => {
    expect(
      isOpenNow(
        { Sunday: { open: 'nope', close: '17:00' } },
        IST,
        middaySunday,
      ),
    ).toBe(false);
  });
});

import {
  calendarDayOf,
  dateOnlyKeyInTz,
  dayRangeInTz,
  formatDateOnlyInTz,
  isValidTimeZone,
  minutesOfDay,
  parseDateOnlyInTz,
  rangeForDateStrings,
  rangeForPeriod,
  shiftCalendarDay,
  startOfDayInTz,
  startOfDayOffsetInTz,
  wallClockStringToUtc,
  weekdayIndexOf,
  zonedWallClockToUtc,
} from './date.util';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

/**
 * Length of the calendar day containing `start`, in hours. Uses the boundary
 * helper deliberately -- `addDaysInTz` preserves time-of-day, so it would
 * report 24h even for a day that begins at 01:00 after a midnight DST jump.
 */
const dayHours = (start: Date, tz: string): number =>
  (startOfDayOffsetInTz(start, 1, tz).getTime() - start.getTime()) / 3_600_000;

describe('date.util', () => {
  describe('startOfDayInTz', () => {
    it('resolves midnight in the outlet zone, not the server zone', () => {
      // 07:30 IST on the 19th.
      const start = startOfDayInTz(new Date('2026-07-19T02:00:00Z'), IST);
      expect(start.toISOString()).toBe('2026-07-18T18:30:00.000Z');
    });

    it('is the regression for "today shows as yesterday"', () => {
      // 20:00 UTC is already 01:30 on the *20th* in IST. Server-local logic on
      // a UTC host filed this under the 19th and the outlet saw a day of
      // orders vanish into yesterday.
      const instant = new Date('2026-07-19T20:00:00Z');
      expect(formatDateOnlyInTz(instant, IST)).toBe('2026-07-20');
      expect(startOfDayInTz(instant, IST).toISOString()).toBe(
        '2026-07-19T18:30:00.000Z',
      );
    });

    it('handles sub-hour offsets', () => {
      expect(
        zonedWallClockToUtc(2026, 7, 19, 'Asia/Kathmandu').toISOString(),
      ).toBe('2026-07-18T18:15:00.000Z'); // UTC+5:45
      expect(
        zonedWallClockToUtc(2026, 7, 19, 'Pacific/Chatham').toISOString(),
      ).toBe('2026-07-18T11:15:00.000Z'); // UTC+12:45
    });
  });

  describe('DST', () => {
    it('gives a 23-hour day on spring forward', () => {
      const mar8 = zonedWallClockToUtc(2026, 3, 8, NY);
      expect(mar8.toISOString()).toBe('2026-03-08T05:00:00.000Z');
      expect(dayHours(mar8, NY)).toBe(23);
    });

    it('gives a 25-hour day on fall back', () => {
      const nov1 = zonedWallClockToUtc(2026, 11, 1, NY);
      expect(nov1.toISOString()).toBe('2026-11-01T04:00:00.000Z');
      expect(dayHours(nov1, NY)).toBe(25);
    });

    it('resolves an ambiguous wall clock to its first occurrence', () => {
      // 01:30 happens twice on 2026-11-01 in New York; the earlier one (EDT)
      // keeps the day whole.
      expect(zonedWallClockToUtc(2026, 11, 1, NY, 1, 30).toISOString()).toBe(
        '2026-11-01T05:30:00.000Z',
      );
    });

    it.each([
      ['America/Santiago', 2026, 9, 6, '2026-09-06T04:00:00.000Z'],
      ['America/Havana', 2026, 3, 8, '2026-03-08T05:00:00.000Z'],
    ])(
      'starts the day at the transition when %s springs forward at midnight',
      (tz, y, m, d, expected) => {
        // Regression: these zones jump 00:00 -> 01:00, so midnight never
        // occurs. Naive two-pass resolution landed on 23:00 the *previous*
        // day, making the day range empty -- a full day of revenue silently
        // disappeared from every report.
        const start = zonedWallClockToUtc(y, m, d, tz);
        expect(start.toISOString()).toBe(expected);
        expect(dayHours(start, tz)).toBe(23);
      },
    );
  });

  describe('rangeForPeriod', () => {
    const now = new Date('2026-07-19T02:00:00Z'); // 07:30 IST, 19th

    it('returns a half-open range for today', () => {
      const { start, end } = rangeForPeriod('today', IST, now);
      expect(start.toISOString()).toBe('2026-07-18T18:30:00.000Z');
      expect(end.toISOString()).toBe('2026-07-19T18:30:00.000Z');
    });

    it('makes yesterday abut today with no gap or overlap', () => {
      const y = rangeForPeriod('yesterday', IST, now);
      const t = rangeForPeriod('today', IST, now);
      expect(y.end.getTime()).toBe(t.start.getTime());
    });

    it('keeps rolling-window semantics for week: 7 days incl. today (CH-FX3)', () => {
      const { start, end } = rangeForPeriod('week', IST, now);
      // 13–19 July IST (it was 12–19 July: 8 days).
      expect(start.toISOString()).toBe('2026-07-12T18:30:00.000Z');
      expect(end.toISOString()).toBe('2026-07-19T18:30:00.000Z');
    });

    it('rolls month and year back on the wall clock', () => {
      expect(rangeForPeriod('month', IST, now).start.toISOString()).toBe(
        '2026-06-18T18:30:00.000Z',
      );
      expect(rangeForPeriod('year', IST, now).start.toISOString()).toBe(
        '2025-07-18T18:30:00.000Z',
      );
    });
  });

  describe('dayRangeInTz', () => {
    it('spans exactly one calendar day', () => {
      const { start, end } = dayRangeInTz(
        new Date('2026-07-19T02:00:00Z'),
        IST,
      );
      expect(end.getTime() - start.getTime()).toBe(24 * 3_600_000);
    });
  });

  describe('date-only strings', () => {
    it('parses as outlet midnight, not UTC midnight', () => {
      // `new Date('2026-07-19')` would give 2026-07-19T00:00:00Z.
      expect(parseDateOnlyInTz('2026-07-19', IST).toISOString()).toBe(
        '2026-07-18T18:30:00.000Z',
      );
    });

    it('round-trips through formatDateOnlyInTz', () => {
      const s = '2026-07-19';
      expect(formatDateOnlyInTz(parseDateOnlyInTz(s, NY), NY)).toBe(s);
    });

    it('throws on malformed input rather than yielding Invalid Date', () => {
      expect(() => parseDateOnlyInTz('19-07-2026', IST)).toThrow(/YYYY-MM-DD/);
      expect(() => parseDateOnlyInTz('', IST)).toThrow();
    });

    it('makes the end date inclusive of its whole final day', () => {
      const { start, end } = rangeForDateStrings(
        '2026-07-01',
        '2026-07-31',
        IST,
      );
      expect(start.toISOString()).toBe('2026-06-30T18:30:00.000Z');
      expect(end.toISOString()).toBe('2026-07-31T18:30:00.000Z');
    });
  });

  describe('dateOnlyKeyInTz', () => {
    it('keys on the outlet calendar date, not the UTC one', () => {
      // 20:00 UTC on the 19th is already the 20th in IST. Postgres truncates a
      // DATE in UTC, so the naive server-local value filed this under the 19th
      // -- and the (businessId, date) unique key made the wrong row update
      // silently instead of erroring.
      const instant = new Date('2026-07-19T20:00:00Z');
      expect(dateOnlyKeyInTz(instant, IST).toISOString()).toBe(
        '2026-07-20T00:00:00.000Z',
      );
    });

    it('is always UTC midnight so the DATE cast cannot shift it', () => {
      for (const tz of [IST, NY, 'Pacific/Chatham', 'UTC']) {
        const key = dateOnlyKeyInTz(new Date('2026-07-19T12:00:00Z'), tz);
        expect(key.toISOString()).toMatch(/T00:00:00\.000Z$/);
      }
    });

    it('agrees with formatDateOnlyInTz', () => {
      const instant = new Date('2026-03-08T06:30:00Z');
      expect(dateOnlyKeyInTz(instant, NY).toISOString().slice(0, 10)).toBe(
        formatDateOnlyInTz(instant, NY),
      );
    });
  });

  describe('isValidTimeZone', () => {
    it.each([IST, NY, 'UTC'])('accepts %s', (tz) => {
      expect(isValidTimeZone(tz)).toBe(true);
    });

    // Note: Node accepts legacy aliases such as 'IST' and 'EST', so validity
    // here means "ICU resolves it", not "it is a canonical IANA zone".
    it.each(['Mars/Olympus', 'Not/AZone', ''])('rejects %s', (tz) => {
      expect(isValidTimeZone(tz)).toBe(false);
    });

    it('gives the same answer from its memo, for valid and invalid zones', () => {
      for (let i = 0; i < 3; i++) {
        expect(isValidTimeZone(IST)).toBe(true);
        expect(isValidTimeZone('Mars/Olympus')).toBe(false);
      }
    });

    it('stays correct past the memo bound', () => {
      for (let i = 0; i < 1100; i++) isValidTimeZone(`Fake/Zone${i}`);
      expect(isValidTimeZone(NY)).toBe(true);
      expect(isValidTimeZone('Fake/Zone5')).toBe(false);
    });
  });

  describe('calendarDayOf', () => {
    it('reads a @db.Date value by its UTC components', () => {
      // Prisma hands back a DATE column as UTC midnight. Reading it with
      // getFullYear/getMonth/getDate returns the previous day on any host west
      // of Greenwich, which is how a shift lands on the wrong date.
      expect(calendarDayOf(new Date('2026-03-08T00:00:00.000Z'))).toEqual({
        year: 2026,
        month: 3,
        day: 8,
      });
    });

    it('parses a bare YYYY-MM-DD', () => {
      expect(calendarDayOf('2026-07-19')).toEqual({
        year: 2026,
        month: 7,
        day: 19,
      });
    });

    it.each(['19-07-2026', '2026/07/19', 'today', ''])(
      'throws on %s rather than yielding a silent Invalid Date',
      (bad) => {
        expect(() => calendarDayOf(bad)).toThrow();
      },
    );

    it('throws on an Invalid Date', () => {
      expect(() => calendarDayOf(new Date('nonsense'))).toThrow();
    });
  });

  describe('shiftCalendarDay', () => {
    it.each([
      [{ year: 2026, month: 7, day: 19 }, 1, { year: 2026, month: 7, day: 20 }],
      [{ year: 2026, month: 7, day: 1 }, -1, { year: 2026, month: 6, day: 30 }],
      [{ year: 2026, month: 12, day: 31 }, 1, { year: 2027, month: 1, day: 1 }],
      [{ year: 2028, month: 2, day: 28 }, 1, { year: 2028, month: 2, day: 29 }],
    ])('shifts %o by %i', (day, delta, expected) => {
      expect(shiftCalendarDay(day, delta)).toEqual(expected);
    });

    it('is unaffected by DST -- a calendar day has no offset', () => {
      // 2026-03-08 is the spring-forward day in New York. The *date* after it
      // is the 9th regardless, and this arithmetic must not consult a zone.
      expect(shiftCalendarDay({ year: 2026, month: 3, day: 8 }, 1)).toEqual({
        year: 2026,
        month: 3,
        day: 9,
      });
    });
  });

  describe('weekdayIndexOf', () => {
    it.each([
      [{ year: 2026, month: 7, day: 19 }, 0], // Sunday
      [{ year: 2026, month: 7, day: 20 }, 1], // Monday
      [{ year: 2026, month: 7, day: 25 }, 6], // Saturday
    ])('reads %o as weekday %i', (day, index) => {
      expect(weekdayIndexOf(day)).toBe(index);
    });
  });

  describe('minutesOfDay', () => {
    it.each([
      ['00:00', 0],
      ['09:30', 570],
      ['9:30', 570],
      ['23:59', 1439],
    ])('reads %s as %i', (value, expected) => {
      expect(minutesOfDay(value)).toBe(expected);
    });

    it.each(['24:00', '09:60', 'abc', '', null, undefined, 900])(
      'returns null for %p',
      (value) => {
        expect(minutesOfDay(value)).toBeNull();
      },
    );
  });

  describe('wallClockStringToUtc', () => {
    it('composes a shift date and time against the outlet zone', () => {
      // Shift.date (a @db.Date, so UTC midnight) + Shift.startTime + the
      // outlet's zone. 09:00 IST is 03:30Z.
      expect(
        wallClockStringToUtc(
          new Date('2026-07-19T00:00:00.000Z'),
          '09:00',
          IST,
        ).toISOString(),
      ).toBe('2026-07-19T03:30:00.000Z');
    });

    it('does not shift the date west for a negative-offset outlet', () => {
      // The regression this helper exists to prevent. Routing the @db.Date
      // through formatDateOnlyInTz(day, 'America/New_York') first would read
      // UTC midnight as 19:00 on the *18th*, and every slot would be generated
      // for the wrong day.
      expect(
        wallClockStringToUtc(
          new Date('2026-07-19T00:00:00.000Z'),
          '09:00',
          NY,
        ).toISOString(),
      ).toBe('2026-07-19T13:00:00.000Z'); // 09:00 EDT
    });

    it('accepts a YYYY-MM-DD string as the day', () => {
      expect(
        wallClockStringToUtc('2026-07-19', '09:00', IST).toISOString(),
      ).toBe('2026-07-19T03:30:00.000Z');
    });

    it.each(['9:00', '24:00', '09:60', '09-00', 'nine', '', '  '])(
      'rejects %p rather than writing an Invalid Date to a booking',
      (time) => {
        expect(() => wallClockStringToUtc('2026-07-19', time, IST)).toThrow(
          /HH:mm/,
        );
      },
    );

    it('tolerates surrounding whitespace', () => {
      expect(
        wallClockStringToUtc('2026-07-19', ' 09:00 ', IST).toISOString(),
      ).toBe('2026-07-19T03:30:00.000Z');
    });

    it('carries a wall clock inside the spring-forward gap past the gap', () => {
      // 02:30 never occurs on 2026-03-08 in New York; the clock jumps
      // 02:00 EST -> 03:00 EDT. The resolution lands 03:30 EDT -- the request
      // shifted forward by the missing hour, which is the conventional rule --
      // rather than silently falling back to 01:30 EST, which would place a
      // shift an hour *before* it was scheduled.
      expect(
        wallClockStringToUtc('2026-03-08', '02:30', NY).toISOString(),
      ).toBe('2026-03-08T07:30:00.000Z');
    });

    it('resolves an ambiguous fall-back wall clock to its first occurrence', () => {
      // 01:30 happens twice on 2026-11-01 in New York. Taking the earlier
      // keeps a shift starting at 01:30 inside its own day.
      expect(
        wallClockStringToUtc('2026-11-01', '01:30', NY).toISOString(),
      ).toBe('2026-11-01T05:30:00.000Z');
    });
  });
});

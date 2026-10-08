import { normaliseBusinessHoursInput } from './business-hours.util';

/**
 * Write-side check for `settings.businessHours` (BE-SET-06). The reader
 * tolerates any casing for old rows; new writes must be refused when
 * malformed and stored with `Monday`…`Sunday` keys, because a key the reader
 * fails to match silently degrades to "closed all day" for bookings.
 */

describe('normaliseBusinessHoursInput', () => {
  it('normalises lower/upper-case day keys to Monday…Sunday', () => {
    const result = normaliseBusinessHoursInput({
      monday: { open: '09:00', close: '17:00' },
      TUESDAY: { open: '10:00', close: '18:00', isClosed: false },
      sunday: { isClosed: true },
    });
    expect(result).toEqual({
      ok: true,
      hours: {
        Monday: { open: '09:00', close: '17:00', isClosed: false },
        Tuesday: { open: '10:00', close: '18:00', isClosed: false },
        Sunday: { open: '', close: '', isClosed: true },
      },
    });
  });

  it('refuses the same day twice in different casing (Monday + monday)', () => {
    expect(
      normaliseBusinessHoursInput({
        Monday: { open: '09:00', close: '17:00' },
        monday: { open: '10:00', close: '12:00' },
      }),
    ).toEqual({ ok: false, day: 'monday', reason: 'unknown_day' });
  });

  it('refuses a key that is not a weekday', () => {
    expect(
      normaliseBusinessHoursInput({
        Funday: { open: '09:00', close: '17:00' },
      }),
    ).toEqual({ ok: false, day: 'Funday', reason: 'unknown_day' });
  });

  it('refuses an open day whose open equals its close', () => {
    expect(
      normaliseBusinessHoursInput({
        Friday: { open: '09:00', close: '09:00' },
      }),
    ).toEqual({ ok: false, day: 'Friday', reason: 'same_open_close' });
  });

  it.each([
    ['9:00', '17:00'],
    ['09:00', '24:00'],
    ['09:60', '17:00'],
    ['0900', '17:00'],
    ['09:00', ''],
    ['', ''],
  ])('refuses open=%p close=%p as invalid_time', (open, close) => {
    expect(normaliseBusinessHoursInput({ Wednesday: { open, close } })).toEqual(
      { ok: false, day: 'Wednesday', reason: 'invalid_time' },
    );
  });

  it('refuses an open day with missing times', () => {
    expect(normaliseBusinessHoursInput({ Thursday: {} })).toEqual({
      ok: false,
      day: 'Thursday',
      reason: 'invalid_time',
    });
  });

  it('accepts an overnight window (close before open crosses midnight)', () => {
    expect(
      normaliseBusinessHoursInput({
        saturday: { open: '22:00', close: '02:00' },
      }),
    ).toEqual({
      ok: true,
      hours: { Saturday: { open: '22:00', close: '02:00', isClosed: false } },
    });
  });

  it('accepts a closed day with no times', () => {
    const result = normaliseBusinessHoursInput({
      Sunday: { isClosed: true },
    });
    expect(result.ok).toBe(true);
  });

  it('still refuses a malformed time on a closed day', () => {
    expect(
      normaliseBusinessHoursInput({
        Sunday: { isClosed: true, open: '25:00' },
      }),
    ).toEqual({ ok: false, day: 'Sunday', reason: 'invalid_time' });
  });

  it.each([[null], [[]], ['Monday'], [42]])(
    'refuses a non-object input %p',
    (input) => {
      expect(normaliseBusinessHoursInput(input)).toEqual({
        ok: false,
        day: null,
        reason: 'not_an_object',
      });
    },
  );

  it('refuses a day whose entry is not an object', () => {
    expect(normaliseBusinessHoursInput({ Monday: '09:00-17:00' })).toEqual({
      ok: false,
      day: 'Monday',
      reason: 'not_an_object',
    });
  });
});

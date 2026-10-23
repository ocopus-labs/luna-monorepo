import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ONLINE_BOOKING_SETTINGS,
  ONLINE_BOOKING_LIMITS,
  REVIEW_WINDOW_DAYS,
  addBookingDays,
  bookingCancelDeadline,
  bookingCancelProblem,
  bookingSettingsForSeating,
  bookingDateProblem,
  bookingDateRange,
  bookingDaysBetween,
  bookingReviewEligibility,
  bookingSlots,
  bookingTimeToMinutes,
  isBookingDate,
  isBookingTime,
  minutesToBookingTime,
  resolveOnlineBookingSettings,
} from '../src';

const base = {
  slotMinutes: 30 as const,
  leadMinutes: 60,
  lastSeatingMinutes: 60,
  maxBookingsPerSlot: 2,
  maxCoversPerSlot: null,
};

describe('online booking settings (CX11)', () => {
  it('defaults to off, request mode, sensible caps', () => {
    const s = resolveOnlineBookingSettings(undefined);
    expect(s).toEqual(DEFAULT_ONLINE_BOOKING_SETTINGS);
    expect(s.enabled).toBe(false);
    expect(s.mode).toBe('request');
  });

  it('reads leniently: bad values fall back field by field', () => {
    const s = resolveOnlineBookingSettings({
      enabled: 'yes',
      mode: 'auto',
      slotMinutes: 20,
      durationMinutes: 10_000,
      maxPartySize: 6,
      minPartySize: 9,
      maxBookingsPerSlot: 0,
      maxCoversPerSlot: 'x',
      leadMinutes: -5,
      maxDaysAhead: 365,
    });
    expect(s.enabled).toBe(false);
    expect(s.mode).toBe('request');
    expect(s.slotMinutes).toBe(30);
    expect(s.durationMinutes).toBe(90);
    expect(s.maxPartySize).toBe(6);
    expect(s.minPartySize).toBe(6);
    expect(s.maxBookingsPerSlot).toBe(4);
    expect(s.maxCoversPerSlot).toBeNull();
    expect(s.leadMinutes).toBe(60);
    expect(s.maxDaysAhead).toBe(30);
  });

  it('keeps good values and cleans the note', () => {
    const s = resolveOnlineBookingSettings({
      enabled: true,
      mode: 'instant',
      slotMinutes: 15,
      maxCoversPerSlot: 20,
      note: '  Tables held 15 min‮ ',
      noteTranslations: { hi: 'टेबल 15 मिनट', xx: 'nope' },
    });
    expect(s.enabled).toBe(true);
    expect(s.mode).toBe('instant');
    expect(s.slotMinutes).toBe(15);
    expect(s.maxCoversPerSlot).toBe(20);
    expect(s.note).toBe('Tables held 15 min');
    expect(s.noteTranslations).toEqual({ hi: 'टेबल 15 मिनट' });
  });

  it('drops translations when there is no note', () => {
    const s = resolveOnlineBookingSettings({ noteTranslations: { hi: 'x' } });
    expect(s.note).toBeNull();
    expect(s.noteTranslations).toBeUndefined();
  });

  it('caps the note', () => {
    const s = resolveOnlineBookingSettings({ note: 'a'.repeat(1000) });
    expect(s.note).toHaveLength(ONLINE_BOOKING_LIMITS.noteMax);
  });
});

describe('dates and times', () => {
  it('validates dates and times', () => {
    expect(isBookingDate('2026-10-24')).toBe(true);
    expect(isBookingDate('2026-02-30')).toBe(false);
    expect(isBookingDate('24-10-2026')).toBe(false);
    expect(isBookingTime('19:30')).toBe(true);
    expect(isBookingTime('24:00')).toBe(false);
    expect(isBookingTime('7:30')).toBe(false);
  });

  it('converts minutes', () => {
    expect(bookingTimeToMinutes('19:30')).toBe(1170);
    expect(minutesToBookingTime(1170)).toBe('19:30');
    expect(minutesToBookingTime(0)).toBe('00:00');
  });

  it('counts days across months and years', () => {
    expect(bookingDaysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(addBookingDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(bookingDateRange('2026-10-22', { maxDaysAhead: 2 })).toEqual(['2026-10-22', '2026-10-23', '2026-10-24']);
  });

  it('refuses past and too-far dates', () => {
    const s = { maxDaysAhead: 30 };
    expect(bookingDateProblem('2026-10-21', '2026-10-22', s)).toBe('past');
    expect(bookingDateProblem('2026-11-22', '2026-10-22', s)).toBe('too_far');
    expect(bookingDateProblem('2026-11-21', '2026-10-22', s)).toBeNull();
    expect(bookingDateProblem('nope', '2026-10-22', s)).toBe('invalid_date');
  });
});

describe('bookingSlots', () => {
  const evening = [{ start: 18 * 60, end: 22 * 60 }];

  it('steps the grid and stops at the last seating', () => {
    const slots = bookingSlots({ windows: evening, settings: base, nowMinutes: null, partySize: 2, load: [] });
    expect(slots.map((s) => s.time)).toEqual(['18:00', '18:30', '19:00', '19:30', '20:00', '20:30', '21:00']);
    expect(slots.every((s) => s.available)).toBe(true);
  });

  it('rounds a window start up to the step', () => {
    const slots = bookingSlots({
      windows: [{ start: 18 * 60 + 10, end: 20 * 60 }],
      settings: base,
      nowMinutes: null,
      partySize: 2,
      load: [],
    });
    expect(slots.map((s) => s.time)).toEqual(['18:30', '19:00']);
  });

  it('marks slots inside the lead time too_soon', () => {
    const slots = bookingSlots({ windows: evening, settings: base, nowMinutes: 18 * 60 + 5, partySize: 2, load: [] });
    expect(slots.find((s) => s.time === '19:00')).toEqual({ time: '19:00', available: false, reason: 'too_soon' });
    expect(slots.find((s) => s.time === '19:30')?.available).toBe(true);
  });

  it('marks a slot full at the per-slot cap', () => {
    const load = [
      { time: '19:00', partySize: 2 },
      { time: '19:00', partySize: 4 },
      { time: '19:30', partySize: 2 },
    ];
    const slots = bookingSlots({ windows: evening, settings: base, nowMinutes: null, partySize: 2, load });
    expect(slots.find((s) => s.time === '19:00')).toEqual({ time: '19:00', available: false, reason: 'full' });
    expect(slots.find((s) => s.time === '19:30')?.available).toBe(true);
  });

  it('applies the cover cap with this party included', () => {
    const settings = { ...base, maxBookingsPerSlot: 10, maxCoversPerSlot: 10 };
    const load = [{ time: '19:00', partySize: 7 }];
    const two = bookingSlots({ windows: evening, settings, nowMinutes: null, partySize: 3, load });
    expect(two.find((s) => s.time === '19:00')?.available).toBe(true);
    const four = bookingSlots({ windows: evening, settings, nowMinutes: null, partySize: 4, load });
    expect(four.find((s) => s.time === '19:00')?.reason).toBe('full');
  });

  it('keeps only the date itself for windows across midnight', () => {
    const slots = bookingSlots({
      windows: [
        { start: -120, end: 120 },
        { start: 22 * 60, end: 26 * 60 },
      ],
      settings: { ...base, slotMinutes: 60 },
      nowMinutes: null,
      partySize: 2,
      load: [],
    });
    expect(slots.map((s) => s.time)).toEqual(['00:00', '01:00', '22:00', '23:00']);
  });

  it('offers nothing with no windows (closed or hours never set)', () => {
    expect(bookingSlots({ windows: [], settings: base, nowMinutes: null, partySize: 2, load: [] })).toEqual([]);
  });

  it('a past date (now beyond the day) has every slot too_soon', () => {
    const slots = bookingSlots({ windows: evening, settings: base, nowMinutes: 1440 + 60, partySize: 2, load: [] });
    expect(slots.every((s) => s.reason === 'too_soon')).toBe(true);
  });
});

describe('cancel window and review', () => {
  const startsAt = new Date('2026-10-24T14:30:00Z');

  it('cancels until the cut-off', () => {
    expect(bookingCancelDeadline(startsAt, 120).toISOString()).toBe('2026-10-24T12:30:00.000Z');
    expect(bookingCancelProblem({ status: 'pending', startsAt }, 120, new Date('2026-10-24T12:29:59Z'))).toBeNull();
    expect(bookingCancelProblem({ status: 'confirmed', startsAt }, 120, new Date('2026-10-24T12:30:00Z'))).toBe(
      'cutoff',
    );
    expect(bookingCancelProblem({ status: 'seated', startsAt }, 120, new Date('2026-10-20T00:00:00Z'))).toBe('status');
    expect(bookingCancelProblem({ status: 'cancelled', startsAt }, 0, new Date('2026-10-20T00:00:00Z'))).toBe('status');
  });

  it('reviews only after seating, for 30 days from the slot', () => {
    expect(bookingReviewEligibility({ status: 'confirmed', startsAt }, new Date('2026-10-25T00:00:00Z'))).toBe(
      'not_yet',
    );
    expect(bookingReviewEligibility({ status: 'completed', startsAt }, new Date('2026-10-25T00:00:00Z'))).toBe('ok');
    const closed = new Date(startsAt.getTime() + REVIEW_WINDOW_DAYS * 86_400_000);
    expect(bookingReviewEligibility({ status: 'seated', startsAt }, closed)).toBe('window_closed');
  });
});

describe('settings clamped to the floor (QA-8 P2-1)', () => {
  const on = (raw: Record<string, unknown>) => resolveOnlineBookingSettings({ enabled: true, ...raw });

  it('three 2-seat tables: defaults cap a party at 2 and covers at 6', () => {
    const s = bookingSettingsForSeating(on({}), { enabled: true }, [2, 2, 2]);
    expect(s.maxPartySize).toBe(2);
    expect(s.maxCoversPerSlot).toBe(6);
  });

  it('an explicit maximum stays but cannot pass the whole floor', () => {
    expect(bookingSettingsForSeating(on({ maxPartySize: 5 }), { maxPartySize: 5 }, [2, 2, 2]).maxPartySize).toBe(5);
    expect(bookingSettingsForSeating(on({ maxPartySize: 12 }), { maxPartySize: 12 }, [2, 2, 2]).maxPartySize).toBe(6);
  });

  it('an explicit cover cap is clamped to the seats', () => {
    expect(bookingSettingsForSeating(on({ maxCoversPerSlot: 4 }), { maxCoversPerSlot: 4 }, [4, 4]).maxCoversPerSlot).toBe(4);
    expect(bookingSettingsForSeating(on({ maxCoversPerSlot: 40 }), { maxCoversPerSlot: 40 }, [4, 4]).maxCoversPerSlot).toBe(8);
  });

  it('a minimum above the clamped maximum takes the maximum', () => {
    const s = bookingSettingsForSeating(on({ minPartySize: 4 }), { minPartySize: 4 }, [2, 2]);
    expect(s.maxPartySize).toBe(2);
    expect(s.minPartySize).toBe(2);
  });

  it('no tables set up: nothing changes', () => {
    const s = on({});
    expect(bookingSettingsForSeating(s, {}, [])).toBe(s);
  });

  it('the default never grows past the default maximum', () => {
    expect(bookingSettingsForSeating(on({}), {}, [20]).maxPartySize).toBe(DEFAULT_ONLINE_BOOKING_SETTINGS.maxPartySize);
  });
});

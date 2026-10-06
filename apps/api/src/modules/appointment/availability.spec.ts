import type { BusinessHours } from 'src/lib/common/utils/business-hours.util';
import {
  DEFAULT_SLOT_GRANULARITY_MINUTES,
  InvalidSlotQueryError,
  generateSlots,
  type SlotQuery,
} from './availability';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

/** 2026-07-19 is a Sunday. */
const SUNDAY = '2026-07-19';

const OPEN_9_TO_5: BusinessHours = {
  Sunday: { open: '09:00', close: '17:00' },
  Monday: { open: '09:00', close: '17:00' },
};

/** Whole-day shift, so tests that are not about shifts do not have to say so. */
const allDay = [{ start: 0, end: 1440 }];

function query(over: Partial<SlotQuery> = {}): SlotQuery {
  return {
    day: SUNDAY,
    timeZone: IST,
    businessHours: OPEN_9_TO_5,
    durationMinutes: 60,
    staff: [{ staffId: 'stylist-a', shifts: allDay }],
    ...over,
  };
}

/** Local `HH:mm` of an instant, for readable assertions. */
const at = (d: Date, tz = IST) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);

const startsOf = (slots: { startAt: Date }[], tz = IST) =>
  slots.map((s) => at(s.startAt, tz));

describe('generateSlots', () => {
  describe('the grid', () => {
    it('offers slots from opening to the last that fits before closing', () => {
      const slots = generateSlots(query({ granularityMinutes: 60 }));
      expect(startsOf(slots)).toEqual([
        '09:00',
        '10:00',
        '11:00',
        '12:00',
        '13:00',
        '14:00',
        '15:00',
        '16:00',
      ]);
    });

    it('does not offer a slot whose service would run past closing', () => {
      // 17:00 close, 60-minute service: 16:00 is the last start. A 16:30 start
      // would end at 17:30.
      const slots = generateSlots(query({ granularityMinutes: 30 }));
      expect(startsOf(slots).at(-1)).toBe('16:00');
    });

    it('defaults to a 15-minute grid', () => {
      const slots = generateSlots(query());
      expect(startsOf(slots).slice(0, 4)).toEqual([
        '09:00',
        '09:15',
        '09:30',
        '09:45',
      ]);
      expect(DEFAULT_SLOT_GRANULARITY_MINUTES).toBe(15);
    });

    it('anchors the grid to midnight, not to the shift start', () => {
      // A shift starting at 09:10 must not produce 09:10, 09:25, 09:40 --
      // customers expect recognisable times.
      const slots = generateSlots(
        query({
          staff: [{ staffId: 'a', shifts: [{ start: 550, end: 960 }] }],
        }),
      );
      expect(startsOf(slots)[0]).toBe('09:15');
    });

    it('returns nothing when the window is shorter than the service', () => {
      const slots = generateSlots(
        query({
          staff: [{ staffId: 'a', shifts: [{ start: 600, end: 630 }] }],
        }),
      );
      expect(slots).toEqual([]);
    });

    it('returns nothing when the business is closed that day', () => {
      expect(
        generateSlots(query({ businessHours: { Sunday: { isClosed: true } } })),
      ).toEqual([]);
    });

    it('returns nothing when no staff are supplied', () => {
      // The caller filters by the service's eligibleStaffIds, so "nobody is
      // qualified" arrives here as an empty list.
      expect(generateSlots(query({ staff: [] }))).toEqual([]);
    });
  });

  describe('shifts', () => {
    it('intersects opening hours with the staff member’s shift', () => {
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          // 07:00-13:00: the 09:00 open and the 13:00 shift end both bind.
          staff: [{ staffId: 'a', shifts: [{ start: 420, end: 780 }] }],
        }),
      );
      expect(startsOf(slots)).toEqual(['09:00', '10:00', '11:00', '12:00']);
    });

    it('handles a split shift as two windows', () => {
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          staff: [
            {
              staffId: 'a',
              shifts: [
                { start: 540, end: 720 }, // 09:00-12:00
                { start: 840, end: 1020 }, // 14:00-17:00
              ],
            },
          ],
        }),
      );
      expect(startsOf(slots)).toEqual([
        '09:00',
        '10:00',
        '11:00',
        '14:00',
        '15:00',
        '16:00',
      ]);
    });

    it('offers each qualified staff member separately, ordered by time', () => {
      // Ties on start time break by staff id, so the calendar renders in a
      // stable order rather than in whatever order the caller loaded staff.
      const shifts = [{ start: 540, end: 660 }]; // 09:00-11:00
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          staff: [
            { staffId: 'stylist-b', shifts },
            { staffId: 'stylist-a', shifts },
          ],
        }),
      );
      expect(slots.map((s) => `${at(s.startAt)} ${s.staffId}`)).toEqual([
        '09:00 stylist-a',
        '09:00 stylist-b',
        '10:00 stylist-a',
        '10:00 stylist-b',
      ]);
    });
  });

  describe('an outlet that has never set opening hours', () => {
    /**
     * Found by running this engine against the dev database rather than a
     * fixture: `settings.businessHours` was `undefined` there, and every date
     * came back with zero slots. `businessHours` is optional on the settings
     * blob and onboarding does not require it, so that is the state a business
     * is in the day it signs up — the diary would have been permanently empty
     * with nothing to explain why.
     *
     * Silence is not a declaration of being shut. Where there is no
     * configuration the roster is the only constraint; where there *is* one
     * and the day is closed, nothing is still the right answer.
     */
    const unconfigured: [string, undefined | null | Record<string, never>][] = [
      ['undefined', undefined],
      ['null', null],
      ['an empty object', {}],
    ];

    it.each(unconfigured)('falls back to the roster with %s', (_l, hours) => {
      const slots = generateSlots(
        query({
          businessHours: hours,
          granularityMinutes: 60,
          staff: [{ staffId: 'a', shifts: [{ start: 600, end: 780 }] }], // 10:00-13:00
        }),
      );
      expect(startsOf(slots)).toEqual(['10:00', '11:00', '12:00']);
    });

    it('still offers nothing when nobody is rostered', () => {
      // The fallback widens the day; it does not invent staff. A business with
      // no hours *and* no roster is still unbookable, which is correct.
      expect(generateSlots(query({ businessHours: null, staff: [] }))).toEqual(
        [],
      );
    });

    it('does not override a configured closed day', () => {
      const slots = generateSlots(
        query({ businessHours: { Sunday: { isClosed: true } } }),
      );
      expect(slots).toEqual([]);
    });

    it('does not override configured but unparseable hours', () => {
      // Present-but-broken is an opinion, not silence. Treating it as "open all
      // day" would take bookings against a shop that may be shut.
      const slots = generateSlots(
        query({ businessHours: { Sunday: { open: '9am', close: '5pm' } } }),
      );
      expect(slots).toEqual([]);
    });
  });

  describe('buffers', () => {
    const buffered = { bufferBeforeMinutes: 15, bufferAfterMinutes: 15 };

    it('delays the first slot so setup fits inside the window', () => {
      // Opening is 09:00 and setup takes 15 minutes, so the earliest service
      // start on the grid is 09:15 -- not 09:00, which would have the stylist
      // setting up at 08:45.
      const slots = generateSlots(
        query({ ...buffered, granularityMinutes: 15 }),
      );
      expect(startsOf(slots)[0]).toBe('09:15');
    });

    it('brings the last slot forward so changeover fits before closing', () => {
      // 17:00 close, 15-minute changeover, 60-minute service -> last service
      // start is 15:45.
      const slots = generateSlots(
        query({ ...buffered, granularityMinutes: 15 }),
      );
      expect(startsOf(slots).at(-1)).toBe('15:45');
    });

    it('reports the service window and the occupied block separately', () => {
      const [slot] = generateSlots(
        query({ ...buffered, granularityMinutes: 60 }),
      );
      expect(at(slot.startAt)).toBe('10:00');
      expect(at(slot.endAt)).toBe('11:00');
      expect(at(slot.blockStartAt)).toBe('09:45');
      expect(at(slot.blockEndAt)).toBe('11:15');
    });
  });

  describe('existing commitments', () => {
    const busyAt = (staffId: string, from: string, to: string) => ({
      staffId,
      start: new Date(from),
      end: new Date(to),
    });

    it('drops a slot whose block overlaps an existing booking', () => {
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          // 11:00-12:00 IST is 05:30-06:30Z.
          busy: [
            busyAt('stylist-a', '2026-07-19T05:30:00Z', '2026-07-19T06:30:00Z'),
          ],
        }),
      );
      expect(startsOf(slots)).not.toContain('11:00');
      expect(startsOf(slots)).toContain('12:00');
    });

    it('keeps a slot that merely abuts an existing booking', () => {
      // Half-open intervals: 10:00-11:00 and 11:00-12:00 do not overlap.
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          busy: [
            busyAt('stylist-a', '2026-07-19T05:30:00Z', '2026-07-19T06:30:00Z'),
          ],
        }),
      );
      expect(startsOf(slots)).toContain('10:00');
    });

    it('ignores another staff member’s bookings', () => {
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          busy: [
            busyAt('stylist-b', '2026-07-19T05:30:00Z', '2026-07-19T06:30:00Z'),
          ],
        }),
      );
      expect(startsOf(slots)).toContain('11:00');
    });

    it('respects a booking that clashes only through its buffer', () => {
      // The existing block runs 10:45-12:15 because of buffers. Every hourly
      // slot that touches it is gone -- including 12:00, which starts fifteen
      // minutes before the changeover ends. The service inside that block only
      // ran 11:00-12:00.
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          busy: [
            busyAt('stylist-a', '2026-07-19T05:15:00Z', '2026-07-19T06:45:00Z'),
          ],
        }),
      );
      expect(startsOf(slots)).not.toContain('10:00');
      expect(startsOf(slots)).not.toContain('11:00');
      expect(startsOf(slots)).not.toContain('12:00');
      expect(startsOf(slots)).toContain('13:00');
    });
  });

  describe('now', () => {
    it('does not offer a slot that has already started', () => {
      const slots = generateSlots(
        query({
          granularityMinutes: 60,
          now: new Date('2026-07-19T06:00:00Z'), // 11:30 IST
        }),
      );
      expect(startsOf(slots)[0]).toBe('12:00');
    });

    it('offers everything when now is not supplied', () => {
      expect(
        generateSlots(query({ granularityMinutes: 60 })).length,
      ).toBeGreaterThan(0);
    });
  });

  describe('midnight', () => {
    const lateBar: BusinessHours = {
      Sunday: { open: '22:00', close: '02:00' },
      Monday: { open: '22:00', close: '02:00' },
    };

    it('stops offering at midnight rather than crossing into the next day', () => {
      // A documented limit of this phase: the shop is open until 02:00, but a
      // booking may not span the outlet's own midnight, so 23:00 is the last
      // 60-minute start.
      const slots = generateSlots(
        query({
          businessHours: lateBar,
          granularityMinutes: 60,
        }),
      );
      expect(startsOf(slots)).toEqual(['22:00', '23:00']);
    });

    it('offers the previous day’s spillover as part of this day', () => {
      // Sunday ran to 02:00, so Monday is open 00:00-02:00 as well.
      const slots = generateSlots(
        query({
          day: '2026-07-20',
          businessHours: lateBar,
          granularityMinutes: 60,
        }),
      );
      expect(startsOf(slots)).toEqual(['00:00', '01:00', '22:00', '23:00']);
    });
  });

  describe('timezone and DST', () => {
    it('resolves the grid in the outlet zone, not the host zone', () => {
      const slots = generateSlots(
        query({ timeZone: NY, granularityMinutes: 60 }),
      );
      // 09:00 EDT is 13:00Z.
      expect(slots[0].startAt.toISOString()).toBe('2026-07-19T13:00:00.000Z');
      expect(startsOf(slots, NY)[0]).toBe('09:00');
    });

    it('omits the hour that does not exist on a spring-forward day', () => {
      // 2026-03-08 in New York: the clock jumps 02:00 -> 03:00. The grid stays
      // on the wall clock and 02:00 is simply absent.
      //
      // Regression: without the round-trip check, composing 02:00 yields the
      // 03:00 instant, so the day got a *duplicate* 03:00 slot and a
      // 02:00-03:00 booking whose start and end were the same instant -- which
      // `appointments_service_window_check` rejects, i.e. a 500 at the moment
      // a customer tried to book on a DST day.
      const slots = generateSlots({
        day: '2026-03-08',
        timeZone: NY,
        businessHours: { Sunday: { open: '00:00', close: '06:00' } },
        durationMinutes: 60,
        granularityMinutes: 60,
        staff: [{ staffId: 'a', shifts: allDay }],
      });
      expect(startsOf(slots, NY)).toEqual([
        '00:00',
        '01:00',
        '03:00',
        '04:00',
        '05:00',
      ]);
      expect(new Set(slots.map((s) => s.startAt.getTime())).size).toBe(
        slots.length,
      );
      for (const slot of slots) {
        expect(slot.endAt.getTime()).toBeGreaterThan(slot.startAt.getTime());
      }
    });

    it('loses an hour of real capacity on the spring-forward day', () => {
      // The honest consequence of a wall-clock grid: five wall-clock slots,
      // four hours of actual time.
      const slots = generateSlots({
        day: '2026-03-08',
        timeZone: NY,
        businessHours: { Sunday: { open: '00:00', close: '05:00' } },
        durationMinutes: 60,
        granularityMinutes: 60,
        staff: [{ staffId: 'a', shifts: allDay }],
      });
      const span =
        (slots[slots.length - 1].endAt.getTime() - slots[0].startAt.getTime()) /
        3_600_000;
      expect(slots).toHaveLength(4);
      expect(span).toBe(4);
    });

    it('offers the repeated hour once on the fall-back day', () => {
      // 2026-11-01 in New York: 01:00-02:00 happens twice. The wall clock is
      // the grid, so 01:00 is offered once -- resolved to its first
      // occurrence -- and the day quietly holds an extra hour of real time.
      const slots = generateSlots({
        day: '2026-11-01',
        timeZone: NY,
        businessHours: { Sunday: { open: '00:00', close: '04:00' } },
        durationMinutes: 60,
        granularityMinutes: 60,
        staff: [{ staffId: 'a', shifts: allDay }],
      });
      expect(startsOf(slots, NY)).toEqual(['00:00', '01:00', '02:00', '03:00']);
      expect(slots[1].startAt.toISOString()).toBe('2026-11-01T05:00:00.000Z');
    });

    it('works for a sub-hour offset outlet', () => {
      const slots = generateSlots(
        query({ timeZone: 'Asia/Kathmandu', granularityMinutes: 60 }),
      );
      expect(slots[0].startAt.toISOString()).toBe('2026-07-19T03:15:00.000Z');
    });

    it('accepts a @db.Date value for the day', () => {
      const slots = generateSlots(
        query({
          day: new Date('2026-07-19T00:00:00.000Z'),
          timeZone: NY,
          granularityMinutes: 60,
        }),
      );
      // The regression: read locally on a negative-offset host this would be
      // the 18th, and every slot would be generated for the wrong day.
      expect(slots[0].startAt.toISOString()).toBe('2026-07-19T13:00:00.000Z');
    });
  });

  describe('rejects a query it cannot answer', () => {
    it.each([undefined, 0, -30, 1.5, 1441])(
      'refuses duration %p',
      (durationMinutes) => {
        expect(() => generateSlots(query({ durationMinutes }))).toThrow(
          InvalidSlotQueryError,
        );
      },
    );

    it('explains that a service needs a duration', () => {
      // The catalog makes durationMinutes optional, so this is reachable from
      // a real service row and the message has to say what to fix.
      expect(() =>
        generateSlots(query({ durationMinutes: undefined })),
      ).toThrow(/positive duration/);
    });

    it.each([-1, 481, 2.5])('refuses buffer %p', (value) => {
      expect(() =>
        generateSlots(query({ bufferBeforeMinutes: value })),
      ).toThrow(InvalidSlotQueryError);
      expect(() => generateSlots(query({ bufferAfterMinutes: value }))).toThrow(
        InvalidSlotQueryError,
      );
    });

    it.each([7, 45, 0, -15])('refuses granularity %p', (value) => {
      expect(() => generateSlots(query({ granularityMinutes: value }))).toThrow(
        InvalidSlotQueryError,
      );
    });

    it.each([5, 10, 15, 20, 30, 60])('accepts granularity %i', (value) => {
      expect(() =>
        generateSlots(query({ granularityMinutes: value })),
      ).not.toThrow();
    });
  });

  /**
   * A free stylist is not a bookable slot when the service needs a room and
   * every room is taken. This is the half of double-booking that the staff
   * constraint alone never saw.
   */
  describe('resources', () => {
    const withRooms = (over: Partial<SlotQuery> = {}) =>
      query({
        granularityMinutes: 60,
        resources: [{ resourceId: 'room-1' }, { resourceId: 'room-2' }],
        ...over,
      });

    /** The instant of `HH:mm` IST on the test Sunday. */
    const ist = (hhmm: string) => new Date(`${SUNDAY}T${hhmm}:00.000+05:30`);

    it('needs no resource when the caller offers none', () => {
      // Every service in every business that has not configured any rooms.
      const slots = generateSlots(query({ granularityMinutes: 60 }));
      expect(slots.every((slot) => slot.resourceId === null)).toBe(true);
    });

    it('treats an empty list as "needs none", not "any"', () => {
      // The convention `eligibleStaffIds` uses would silently make every
      // service start consuming a room the day a salon adds its first one.
      const slots = generateSlots(
        query({ granularityMinutes: 60, resources: [] }),
      );
      expect(slots).not.toHaveLength(0);
      expect(slots[0].resourceId).toBeNull();
    });

    it('assigns a room when the service needs one', () => {
      const slots = generateSlots(withRooms());
      expect(slots[0].resourceId).toBe('room-1');
    });

    it('fills in the order the caller supplied', () => {
      // The salon's own `sortOrder`, so bookings pack into the rooms it
      // prefers rather than scattering across the floor.
      const slots = generateSlots(withRooms());
      expect(new Set(slots.map((s) => s.resourceId))).toEqual(
        new Set(['room-1']),
      );
    });

    it('falls through to the next room when the first is taken', () => {
      const slots = generateSlots(
        withRooms({
          resourceBusy: [
            { resourceId: 'room-1', start: ist('09:00'), end: ist('10:00') },
          ],
        }),
      );
      expect(slots[0].resourceId).toBe('room-2');
      // 10:00 onwards, room-1 is free again and preferred.
      expect(slots[1].resourceId).toBe('room-1');
    });

    it('offers no slot when every eligible room is busy', () => {
      // The stylist is free all day. That is not enough.
      const slots = generateSlots(
        withRooms({
          resourceBusy: [
            { resourceId: 'room-1', start: ist('09:00'), end: ist('10:00') },
            { resourceId: 'room-2', start: ist('09:00'), end: ist('10:00') },
          ],
        }),
      );
      expect(startsOf(slots)).not.toContain('09:00');
      expect(startsOf(slots)).toContain('10:00');
    });

    it('lets a booking start exactly when a room frees up', () => {
      // Half-open, like every other range here: 09:00-10:00 and 10:00-11:00
      // share only the instant 10:00, which neither contains.
      const slots = generateSlots(
        withRooms({
          resources: [{ resourceId: 'room-1' }],
          resourceBusy: [
            { resourceId: 'room-1', start: ist('09:00'), end: ist('10:00') },
          ],
        }),
      );
      expect(startsOf(slots)).toContain('10:00');
      expect(startsOf(slots)).not.toContain('09:00');
    });

    it('measures room occupancy against the block, not the service', () => {
      // Buffers are what the room actually loses. A 15-minute changeover after
      // a 09:00-10:00 booking keeps the room until 10:15, so the 10:00 slot --
      // whose own setup starts at 09:45 -- cannot use it.
      const slots = generateSlots(
        withRooms({
          resources: [{ resourceId: 'room-1' }],
          bufferBeforeMinutes: 15,
          resourceBusy: [
            { resourceId: 'room-1', start: ist('09:00'), end: ist('10:15') },
          ],
        }),
      );
      expect(startsOf(slots)).not.toContain('10:00');
      expect(startsOf(slots)).toContain('11:00');
    });

    it('keeps the staff constraint independent of the resource one', () => {
      // Room free, stylist busy: still no slot. Neither constraint substitutes
      // for the other.
      const slots = generateSlots(
        withRooms({
          busy: [
            { staffId: 'stylist-a', start: ist('09:00'), end: ist('10:00') },
          ],
        }),
      );
      expect(startsOf(slots)).not.toContain('09:00');
      expect(startsOf(slots)).toContain('10:00');
    });

    it('ignores a busy block for a room this service cannot use', () => {
      const slots = generateSlots(
        withRooms({
          resources: [{ resourceId: 'room-1' }],
          resourceBusy: [
            { resourceId: 'room-9', start: ist('09:00'), end: ist('17:00') },
          ],
        }),
      );
      expect(startsOf(slots)).toContain('09:00');
    });

    it('gives two stylists the same room only if it is free for each', () => {
      // Two people can be free at 09:00 and share one room between them —
      // whichever is offered first takes it, and the other has no slot.
      const slots = generateSlots(
        withRooms({
          resources: [{ resourceId: 'room-1' }],
          staff: [
            { staffId: 'stylist-a', shifts: allDay },
            { staffId: 'stylist-b', shifts: allDay },
          ],
        }),
      );
      const nine = slots.filter((slot) => at(slot.startAt) === '09:00');
      // Both are offered: nothing is booked yet, so the room is free for
      // either. The exclusion constraint is what resolves the race when one of
      // them is actually taken.
      expect(nine).toHaveLength(2);
      expect(nine.every((slot) => slot.resourceId === 'room-1')).toBe(true);
    });
  });
});

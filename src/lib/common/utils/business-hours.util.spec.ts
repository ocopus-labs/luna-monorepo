import { isOpenNow } from 'src/modules/account/account.util';
import {
  businessHoursWindowsFor,
  hasBusinessHours,
  isWithinBusinessHours,
  type BusinessHours,
} from './business-hours.util';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';

/** 2026-07-19 is a Sunday; 2026-07-20 a Monday. */
const SUNDAY = '2026-07-19';
const MONDAY = '2026-07-20';

const nineToNine: BusinessHours = {
  Sunday: { open: '09:00', close: '21:00' },
  Monday: { open: '09:00', close: '21:00' },
};

const iso = (windows: { start: Date; end: Date }[]) =>
  windows.map((w) => [w.start.toISOString(), w.end.toISOString()]);

describe('businessHoursWindowsFor', () => {
  it('resolves the day’s window in the outlet zone', () => {
    expect(iso(businessHoursWindowsFor(nineToNine, IST, SUNDAY))).toEqual([
      ['2026-07-19T03:30:00.000Z', '2026-07-19T15:30:00.000Z'],
    ]);
  });

  it('resolves against the outlet zone, not the host', () => {
    expect(iso(businessHoursWindowsFor(nineToNine, NY, SUNDAY))).toEqual([
      ['2026-07-19T13:00:00.000Z', '2026-07-20T01:00:00.000Z'], // 09:00-21:00 EDT
    ]);
  });

  it('accepts a @db.Date value for the day', () => {
    // Shift.date arrives from Prisma as UTC midnight.
    expect(
      iso(
        businessHoursWindowsFor(
          nineToNine,
          IST,
          new Date('2026-07-19T00:00:00.000Z'),
        ),
      ),
    ).toEqual([['2026-07-19T03:30:00.000Z', '2026-07-19T15:30:00.000Z']]);
  });

  describe('returns nothing rather than defaulting to open', () => {
    // The deliberate difference from `isOpenNow`. A badge that guesses "open"
    // is a cosmetic error; availability that guesses "open" takes a booking
    // for a closed shop.
    const unbookable: [string, BusinessHours | null | undefined][] = [
      ['null hours', null],
      ['undefined hours', undefined],
      ['an empty object', {}],
      ['a day with no entry', { Monday: { open: '09:00', close: '21:00' } }],
      ['an explicitly closed day', { Sunday: { isClosed: true } }],
      ['a missing close time', { Sunday: { open: '09:00' } }],
      ['an unparseable time', { Sunday: { open: '9am', close: '9pm' } }],
      ['equal open and close', { Sunday: { open: '09:00', close: '09:00' } }],
    ];

    it.each(unbookable)('%s', (_label, hours) => {
      expect(businessHoursWindowsFor(hours, IST, SUNDAY)).toEqual([]);
    });

    it('is the opposite of isOpenNow, which fails open by design', () => {
      // Pinning the divergence so neither is "fixed" into agreeing with the
      // other. Both behaviours are correct for their own question.
      expect(businessHoursWindowsFor(null, IST, SUNDAY)).toEqual([]);
      expect(isOpenNow(null, IST, new Date('2026-07-19T06:00:00Z'))).toBe(true);
    });
  });

  describe('hasBusinessHours', () => {
    /**
     * `businessHoursWindowsFor` answers "when is it open", and returns nothing
     * for both an unconfigured outlet and a closed day. Those are different
     * facts, and the caller needs to tell them apart: silence is not a
     * declaration that the business never opens.
     *
     * `businessHours` is optional on the settings blob and the onboarding
     * wizard does not require it, so "unconfigured" is the state every tenant
     * starts in — including the dev database, where this was found.
     */
    const unconfigured: [string, BusinessHours | null | undefined][] = [
      ['null', null],
      ['undefined', undefined],
      ['an empty object', {}],
      ['a map of undefined entries', { Monday: undefined }],
    ];

    it.each(unconfigured)('treats %s as unconfigured', (_label, hours) => {
      expect(hasBusinessHours(hours)).toBe(false);
    });

    it('treats a closed day as configured', () => {
      // The case that must not be swept into the fallback: this outlet has
      // said it is shut on Sunday, and that answer is to be respected.
      expect(hasBusinessHours({ Sunday: { isClosed: true } })).toBe(true);
    });

    it('treats an unparseable entry as configured', () => {
      // Present but malformed is still an opinion. Falling back to "open all
      // day" on bad data would book against a shop that may well be shut.
      expect(hasBusinessHours({ Sunday: { open: '9am', close: '9pm' } })).toBe(
        true,
      );
    });
  });

  it('matches day keys case-insensitively', () => {
    // The settings UI writes 'Monday', but the DTO validates only that
    // businessHours is an object, so seeded or API-written tenants hold
    // 'monday'. A mismatch would read as closed all day -- an outlet that can
    // take no bookings at all, with nothing logged.
    const lower: BusinessHours = { sunday: { open: '09:00', close: '21:00' } };
    expect(iso(businessHoursWindowsFor(lower, IST, SUNDAY))).toEqual([
      ['2026-07-19T03:30:00.000Z', '2026-07-19T15:30:00.000Z'],
    ]);
  });

  describe('windows that cross midnight', () => {
    const lateBar: BusinessHours = {
      Sunday: { open: '22:00', close: '02:00' },
      Monday: { open: '10:00', close: '14:00' },
    };

    it('ends the window on the following calendar day', () => {
      expect(iso(businessHoursWindowsFor(lateBar, IST, SUNDAY))).toEqual([
        ['2026-07-19T16:30:00.000Z', '2026-07-19T20:30:00.000Z'],
      ]);
    });

    it('reports the previous day’s spillover on the following date', () => {
      // Monday is open 00:00-02:00 because Sunday ran late, and again
      // 10:00-14:00. Two windows, in order.
      expect(iso(businessHoursWindowsFor(lateBar, IST, MONDAY))).toEqual([
        ['2026-07-19T16:30:00.000Z', '2026-07-19T20:30:00.000Z'],
        ['2026-07-20T04:30:00.000Z', '2026-07-20T08:30:00.000Z'],
      ]);
    });

    it('does not pull in a previous day that ends within itself', () => {
      expect(businessHoursWindowsFor(nineToNine, IST, MONDAY)).toHaveLength(1);
    });
  });

  describe('DST', () => {
    const NY_HOURS: BusinessHours = {
      Sunday: { open: '09:00', close: '21:00' },
    };

    it('reads the post-transition offset on the spring-forward day', () => {
      // 2026-03-08, New York: the clock jumps 02:00 EST -> 03:00 EDT. A
      // 09:00-21:00 day opens after the gap, so it is a normal 12 hours -- but
      // both instants must be resolved at EDT (UTC-4). Composing them at the
      // winter offset would put every slot an hour late.
      const [window] = businessHoursWindowsFor(NY_HOURS, NY, '2026-03-08');
      expect(window.start.toISOString()).toBe('2026-03-08T13:00:00.000Z'); // 09:00 EDT
      expect(window.end.toISOString()).toBe('2026-03-09T01:00:00.000Z'); // 21:00 EDT
      expect((window.end.getTime() - window.start.getTime()) / 3_600_000).toBe(
        12,
      );
    });

    it('is an hour shorter in real time when the gap falls inside the window', () => {
      // The case that actually loses capacity: open 00:30-06:00 on the
      // spring-forward day is 5.5 wall-clock hours but only 4.5 real ones,
      // because 02:00-03:00 does not happen.
      const overnight: BusinessHours = {
        Sunday: { open: '00:30', close: '06:00' },
      };
      const [window] = businessHoursWindowsFor(overnight, NY, '2026-03-08');
      expect(window.start.toISOString()).toBe('2026-03-08T05:30:00.000Z'); // EST
      expect(window.end.toISOString()).toBe('2026-03-08T10:00:00.000Z'); // EDT
      expect((window.end.getTime() - window.start.getTime()) / 3_600_000).toBe(
        4.5,
      );
    });

    it('spans the fall-back repeat when the window contains it', () => {
      // 2026-11-01: 01:00-02:00 EDT happens, then 01:00-02:00 EST repeats.
      // A 00:00-06:00 window is therefore seven real hours long.
      const overnight: BusinessHours = {
        Sunday: { open: '00:30', close: '06:00' },
      };
      const [window] = businessHoursWindowsFor(overnight, NY, '2026-11-01');
      expect(window.start.toISOString()).toBe('2026-11-01T04:30:00.000Z');
      expect(window.end.toISOString()).toBe('2026-11-01T11:00:00.000Z');
      expect((window.end.getTime() - window.start.getTime()) / 3_600_000).toBe(
        6.5,
      );
    });
  });
});

describe('isWithinBusinessHours', () => {
  const at = (isoStr: string) => new Date(isoStr);

  it('accepts a booking inside the window', () => {
    expect(
      isWithinBusinessHours(
        nineToNine,
        IST,
        SUNDAY,
        at('2026-07-19T05:00:00Z'), // 10:30 IST
        at('2026-07-19T06:00:00Z'), // 11:30 IST
      ),
    ).toBe(true);
  });

  it('accepts a booking flush against both edges', () => {
    expect(
      isWithinBusinessHours(
        nineToNine,
        IST,
        SUNDAY,
        at('2026-07-19T03:30:00Z'),
        at('2026-07-19T15:30:00Z'),
      ),
    ).toBe(true);
  });

  it('rejects a booking that runs past closing', () => {
    // The buffer-after case: a service ending at 21:15 is not servable even
    // though it started while the shop was open.
    expect(
      isWithinBusinessHours(
        nineToNine,
        IST,
        SUNDAY,
        at('2026-07-19T15:00:00Z'), // 20:30 IST
        at('2026-07-19T15:45:00Z'), // 21:15 IST
      ),
    ).toBe(false);
  });

  it('rejects a booking spanning the gap between two windows', () => {
    // Union coverage is not containment: a shop shut between 02:00 and 10:00
    // cannot serve a booking that runs across the closure.
    const split: BusinessHours = {
      Sunday: { open: '22:00', close: '02:00' },
      Monday: { open: '10:00', close: '14:00' },
    };
    expect(
      isWithinBusinessHours(
        split,
        IST,
        MONDAY,
        at('2026-07-19T20:00:00Z'), // 01:30 IST Monday
        at('2026-07-20T05:00:00Z'), // 10:30 IST Monday
      ),
    ).toBe(false);
  });

  it('rejects everything when hours are unconfigured', () => {
    expect(
      isWithinBusinessHours(
        null,
        IST,
        SUNDAY,
        at('2026-07-19T05:00:00Z'),
        at('2026-07-19T06:00:00Z'),
      ),
    ).toBe(false);
  });
});

import { storeOpenState, storeTimeZone } from './store-hours.util';

const WEEK = (open: string, close: string) =>
  Object.fromEntries(
    [
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
      'Sunday',
    ].map((d) => [d, { open, close, isClosed: false }]),
  );

describe('storeOpenState', () => {
  it('is open with no hours configured (fail-open)', () => {
    const s = storeOpenState(null, 'Asia/Kolkata');
    expect(s).toMatchObject({
      isOpen: true,
      nextOpenAt: null,
      hoursConfigured: false,
    });
  });

  it('reads hours in the outlet zone, not the server zone', () => {
    // 2026-10-07 05:00 UTC = 10:30 IST, a Wednesday; opens 11:00 IST.
    const now = new Date('2026-10-07T05:00:00Z');
    const s = storeOpenState(WEEK('11:00', '23:00'), 'Asia/Kolkata', now);
    expect(s.isOpen).toBe(false);
    // 11:00 IST = 05:30 UTC.
    expect(s.nextOpenAt).toBe('2026-10-07T05:30:00.000Z');
    expect(s.timezone).toBe('Asia/Kolkata');
  });

  it('reports when the current window closes', () => {
    const now = new Date('2026-10-07T08:00:00Z'); // 13:30 IST
    const s = storeOpenState(WEEK('11:00', '23:00'), 'Asia/Kolkata', now);
    expect(s.isOpen).toBe(true);
    expect(s.closesAt).toBe('2026-10-07T17:30:00.000Z'); // 23:00 IST
  });

  it('stays open past midnight for a window that crosses it', () => {
    // Thursday 01:00 IST, Wednesday's window runs 18:00-02:00.
    const now = new Date('2026-10-07T19:30:00Z');
    const s = storeOpenState(WEEK('18:00', '02:00'), 'Asia/Kolkata', now);
    expect(s.isOpen).toBe(true);
    expect(s.closesAt).toBe('2026-10-07T20:30:00.000Z'); // 02:00 IST Thu
  });

  it('skips closed days to find the next opening', () => {
    const hours = {
      ...WEEK('11:00', '23:00'),
      Wednesday: { open: '11:00', close: '23:00', isClosed: true },
    };
    const now = new Date('2026-10-07T08:00:00Z'); // Wednesday 13:30 IST
    const s = storeOpenState(hours, 'Asia/Kolkata', now);
    expect(s.isOpen).toBe(false);
    expect(s.nextOpenAt).toBe('2026-10-08T05:30:00.000Z'); // Thu 11:00 IST
  });

  it('is closed with no next opening when every day is closed', () => {
    const hours = Object.fromEntries(
      Object.entries(WEEK('11:00', '23:00')).map(([d, e]) => [
        d,
        { ...e, isClosed: true },
      ]),
    );
    const s = storeOpenState(hours, 'Asia/Kolkata');
    expect(s).toMatchObject({ isOpen: false, nextOpenAt: null });
  });

  it('falls back to the launch default for empty or junk zones', () => {
    expect(storeTimeZone('UTC')).toBe('UTC');
    expect(storeTimeZone('Mars/Olympus')).toBe('Asia/Kolkata');
    expect(storeTimeZone(null)).toBe('Asia/Kolkata');
    expect(storeTimeZone('Europe/London')).toBe('Europe/London');
  });
});

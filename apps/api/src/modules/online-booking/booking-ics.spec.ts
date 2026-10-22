import {
  buildBookingIcs,
  foldIcsLine,
  icsText,
  zoneOffsetMinutes,
} from './booking-ics';

/* CX11: the booking's `.ics` is correct in the outlet's time zone. */

const base = {
  uid: 'booking-1@luna',
  summary: 'Table for 2 at Cafe; Luna, Pune',
  description: 'Line one\nLine two',
  url: 'https://guest.example/b/abc',
  location: 'Cafe Luna',
  now: new Date('2026-10-22T04:30:00Z'),
  tentative: false,
};

describe('buildBookingIcs', () => {
  it('writes the wall-clock time in the outlet zone with a matching VTIMEZONE (IST)', () => {
    const ics = buildBookingIcs({
      ...base,
      start: new Date('2026-10-24T14:30:00Z'),
      end: new Date('2026-10-24T16:00:00Z'),
      timeZone: 'Asia/Kolkata',
    });
    expect(ics).toContain('BEGIN:VTIMEZONE\r\nTZID:Asia/Kolkata\r\n');
    expect(ics).toContain('TZOFFSETFROM:+0530\r\nTZOFFSETTO:+0530\r\n');
    expect(ics).toContain('DTSTART;TZID=Asia/Kolkata:20261024T200000\r\n');
    expect(ics).toContain('DTEND;TZID=Asia/Kolkata:20261024T213000\r\n');
    expect(ics).toContain('DTSTAMP:20261022T043000Z\r\n');
    expect(ics).toContain('STATUS:CONFIRMED');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    // Every line ends in CRLF; no bare LF.
    expect(ics.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('uses the offset in force at the slot in a DST zone', () => {
    // 19:00 New York in July (EDT, -04:00) and January (EST, -05:00).
    const summer = buildBookingIcs({
      ...base,
      start: new Date('2026-07-10T23:00:00Z'),
      end: new Date('2026-07-11T00:30:00Z'),
      timeZone: 'America/New_York',
    });
    expect(summer).toContain('DTSTART;TZID=America/New_York:20260710T190000');
    expect(summer).toContain('TZOFFSETTO:-0400');
    const winter = buildBookingIcs({
      ...base,
      start: new Date('2026-01-10T00:00:00Z'),
      end: new Date('2026-01-10T01:30:00Z'),
      timeZone: 'America/New_York',
    });
    expect(winter).toContain('DTSTART;TZID=America/New_York:20260109T190000');
    expect(winter).toContain('TZOFFSETTO:-0500');
  });

  it('escapes text and folds long lines at 75 octets', () => {
    expect(icsText('a;b,c\\d\ne')).toBe('a\\;b\\,c\\\\d\\ne');
    const long = `SUMMARY:${'अ'.repeat(40)}`;
    const folded = foldIcsLine(long);
    for (const line of folded.split('\r\n')) {
      expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    }
    expect(folded.replace(/\r\n /g, '')).toBe(long);
  });

  it('marks a request tentative', () => {
    const ics = buildBookingIcs({
      ...base,
      tentative: true,
      start: new Date('2026-10-24T14:30:00Z'),
      end: new Date('2026-10-24T16:00:00Z'),
      timeZone: 'Asia/Kolkata',
    });
    expect(ics).toContain('STATUS:TENTATIVE');
    expect(ics).toContain('SUMMARY:Table for 2 at Cafe\\; Luna\\, Pune');
  });

  it('computes zone offsets', () => {
    expect(
      zoneOffsetMinutes(new Date('2026-10-24T14:30:00Z'), 'Asia/Kolkata'),
    ).toBe(330);
    expect(
      zoneOffsetMinutes(new Date('2026-10-24T14:30:00Z'), 'Asia/Kathmandu'),
    ).toBe(345);
  });
});

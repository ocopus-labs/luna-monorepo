/**
 * The `.ics` for an online booking (CX11): one VEVENT whose start and end are
 * written as wall-clock times in the outlet's own zone (`DTSTART;TZID=…`),
 * with the VTIMEZONE that RFC 5545 §3.6.5 requires for that TZID.
 *
 * The VTIMEZONE carries one STANDARD rule: the zone's UTC offset at the
 * booking's start. That is exact for the one instant the file describes (and
 * for every Indian zone, which has no DST), and it means a calendar in any
 * zone shows the booking at the moment the restaurant meant. Lines are CRLF,
 * folded at 75 octets, text escaped per §3.3.11. Pure: no clock, no I/O.
 */

export interface BookingIcsInput {
  uid: string;
  start: Date;
  end: Date;
  /** IANA zone of the outlet. */
  timeZone: string;
  summary: string;
  description: string;
  url: string;
  location: string;
  /** DTSTAMP. */
  now: Date;
  /** A request the restaurant hasn't confirmed yet. */
  tentative: boolean;
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClock(instant: Date, timeZone: string): WallClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return {
    year: n('year'),
    month: n('month'),
    day: n('day'),
    hour: n('hour') % 24,
    minute: n('minute'),
    second: n('second'),
  };
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function stamp(c: WallClock): string {
  return `${pad(c.year, 4)}${pad(c.month)}${pad(c.day)}T${pad(c.hour)}${pad(c.minute)}${pad(c.second)}`;
}

function utcStamp(d: Date): string {
  return `${stamp({
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  })}Z`;
}

/** The zone's offset from UTC at `instant`, in minutes (IST = +330). */
export function zoneOffsetMinutes(instant: Date, timeZone: string): number {
  const c = wallClock(instant, timeZone);
  const asUtc = Date.UTC(
    c.year,
    c.month - 1,
    c.day,
    c.hour,
    c.minute,
    c.second,
  );
  const exact = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtc - exact) / 60_000);
}

/** `+0530` / `-0400`. */
function offsetString(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const m = Math.abs(minutes);
  return `${sign}${pad(Math.floor(m / 60))}${pad(m % 60)}`;
}

/** RFC 5545 §3.3.11 TEXT escaping. */
export function icsText(v: string): string {
  return v
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Fold a content line at 75 octets (UTF-8), continuation lines start with a space. */
export function foldIcsLine(line: string): string {
  const out: string[] = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch, 'utf8');
    const limit = out.length === 0 ? 75 : 74;
    if (bytes + size > limit) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join('\r\n ');
}

function tzidSafe(tz: string): string {
  return tz.replace(/[^A-Za-z0-9/_+-]/g, '');
}

export function buildBookingIcs(input: BookingIcsInput): string {
  const tz = tzidSafe(input.timeZone);
  const offset = offsetString(zoneOffsetMinutes(input.start, input.timeZone));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Ocopus Labs//Luna bookings//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VTIMEZONE',
    `TZID:${tz}`,
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    `TZOFFSETFROM:${offset}`,
    `TZOFFSETTO:${offset}`,
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    `UID:${icsText(input.uid)}`,
    `DTSTAMP:${utcStamp(input.now)}`,
    `DTSTART;TZID=${tz}:${stamp(wallClock(input.start, input.timeZone))}`,
    `DTEND;TZID=${tz}:${stamp(wallClock(input.end, input.timeZone))}`,
    `SUMMARY:${icsText(input.summary)}`,
    `DESCRIPTION:${icsText(input.description)}`,
    `LOCATION:${icsText(input.location)}`,
    `URL:${input.url}`,
    `STATUS:${input.tentative ? 'TENTATIVE' : 'CONFIRMED'}`,
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

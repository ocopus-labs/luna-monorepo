import { describe, expect, it } from 'vitest';
import {
  bookingIcsUrl,
  bookingReviewBody,
  cancelBooking,
  createBooking,
  createBookingBody,
  createCustomerClient,
  dayPartOf,
  fetchBookingSlots,
  groupSlotsByDayPart,
  nextOpenDate,
  rejectReservation,
  reservationQuery,
  saveBookingDraft,
  slotsProblem,
  splitMyBookings,
  takeBookingDraft,
  type MyBookingRow,
} from '../src';

/** CX12: online table bookings, the web's client calls and pure helpers. */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function client(fetch: (req: Request) => Promise<Response>) {
  return createCustomerClient({
    baseUrl: 'https://guest.test',
    fetch: fetch as unknown as typeof globalThis.fetch,
    onUnauthorized: () => undefined,
  });
}

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

describe('booking requests', () => {
  it('create sends only what the guest typed (blank name and note left out)', async () => {
    let body: unknown;
    let url = '';
    const c = client(async (req) => {
      url = req.url;
      body = await req.json();
      return json(200, { token: 'tok', status: 'pending' });
    });
    await createBooking(c, 'apla-adda', {
      date: '2026-10-24',
      time: '20:00',
      partySize: 4,
      name: '  ',
      note: ' high chair ',
      locale: 'hi',
    });
    expect(url).toBe('https://guest.test/api/v1/public/business/apla-adda/booking');
    expect(body).toEqual({
      date: '2026-10-24',
      time: '20:00',
      partySize: 4,
      note: 'high chair',
      locale: 'hi',
    });
    expect(createBookingBody({ date: 'd', time: 't', partySize: 2 })).toEqual({
      date: 'd',
      time: 't',
      partySize: 2,
    });
  });

  it('slots ask for one date and party size', async () => {
    let url = '';
    const c = client(async (req) => {
      url = req.url;
      return json(200, { date: '2026-10-24', timezone: 'Asia/Kolkata', partySize: 3, slots: [] });
    });
    await fetchBookingSlots(c, 'apla-adda', '2026-10-24', 3);
    expect(url).toBe(
      'https://guest.test/api/v1/public/business/apla-adda/booking/slots?date=2026-10-24&party=3',
    );
  });

  it('cancel posts to the tracker link; the .ics is a plain link', async () => {
    let method = '';
    let url = '';
    const c = client(async (req) => {
      method = req.method;
      url = req.url;
      return json(200, { status: 'cancelled' });
    });
    await cancelBooking(c, 'abc');
    expect(method).toBe('POST');
    expect(url).toBe('https://guest.test/api/v1/public/booking/abc/cancel');
    expect(bookingIcsUrl('https://guest.test/', 'a/b')).toBe(
      'https://guest.test/api/v1/public/booking/a%2Fb/ics',
    );
    expect(bookingIcsUrl('', 'abc')).toBe('/api/v1/public/booking/abc/ics');
  });

  it('a booking review sends the name only with a public review', () => {
    expect(
      bookingReviewBody({ rating: 5, text: '  ', visibility: 'private', displayName: 'Meera' }),
    ).toEqual({
      rating: 5,
      visibility: 'private',
    });
    expect(
      bookingReviewBody({
        rating: 4,
        text: ' Lovely ',
        visibility: 'public',
        displayName: ' Meera ',
      }),
    ).toEqual({
      rating: 4,
      visibility: 'public',
      text: 'Lovely',
      displayName: 'Meera',
    });
  });

  it('reject sends spam only when asked', async () => {
    const bodies: unknown[] = [];
    const c = client(async (req) => {
      bodies.push(await req.json());
      return json(200, { message: 'ok' });
    });
    await rejectReservation(c, 'b1', 'r1', { reason: ' Fully booked ' });
    await rejectReservation(c, 'b1', 'r1', { spam: true });
    expect(bodies).toEqual([{ reason: 'Fully booked' }, { spam: true }]);
  });

  it('the reservation list can ask for one source (the online queue)', () => {
    const base = {
      preset: 'upcoming' as const,
      date: '2026-10-22',
      status: 'pending',
      search: null,
      limit: 50,
      offset: 0,
    };
    expect(reservationQuery({ ...base, source: 'online' }, '2026-10-22')).toMatchObject({
      source: 'online',
      status: 'pending',
      startDate: '2026-10-22',
    });
    expect(reservationQuery(base, '2026-10-22')).not.toHaveProperty('source');
  });
});

describe('booking page helpers', () => {
  it('groups the grid by part of the day, in order, without empty parts', () => {
    expect(dayPartOf('09:30')).toBe('morning');
    expect(dayPartOf('12:00')).toBe('afternoon');
    expect(dayPartOf('17:00')).toBe('evening');
    const groups = groupSlotsByDayPart([{ time: '19:00' }, { time: '12:30' }, { time: '20:00' }]);
    expect(groups.map((g) => g.part)).toEqual(['afternoon', 'evening']);
    expect(groups[1]!.slots.map((s) => s.time)).toEqual(['19:00', '20:00']);
  });

  it('says why a date has nothing to book', () => {
    expect(slotsProblem([])).toBe('closed');
    expect(slotsProblem([{ time: '19:00', available: true }])).toBeNull();
    expect(slotsProblem([{ time: '19:00', available: false, reason: 'too_soon' }])).toBe(
      'too_soon',
    );
    expect(
      slotsProblem([
        { time: '19:00', available: false, reason: 'too_soon' },
        { time: '20:00', available: false, reason: 'full' },
      ]),
    ).toBe('full');
  });

  it('finds the next open date after one', () => {
    const dates = [
      { date: '2026-10-22', open: true },
      { date: '2026-10-23', open: false },
      { date: '2026-10-24', open: true },
    ];
    expect(nextOpenDate(dates, '2026-10-22')).toBe('2026-10-24');
    expect(nextOpenDate(dates, '2026-10-24')).toBeNull();
  });

  it('keeps the draft for one read, and only while fresh and well-formed', () => {
    const s = memory();
    saveBookingDraft(s, 'apla', {
      party: 4,
      date: '2026-10-24',
      time: '20:00',
      note: 'window',
      name: 'Meera',
    });
    expect(takeBookingDraft(s, 'apla')).toEqual({
      party: 4,
      date: '2026-10-24',
      time: '20:00',
      note: 'window',
      name: 'Meera',
    });
    expect(takeBookingDraft(s, 'apla')).toBeNull();

    saveBookingDraft(s, 'apla', { party: 2, date: null, time: '20:00', note: '', name: '' });
    expect(takeBookingDraft(s, 'apla')).toMatchObject({ date: null, time: null });

    saveBookingDraft(s, 'apla', { party: 2, date: '2026-10-24', time: null, note: '', name: '' });
    expect(takeBookingDraft(s, 'apla', Date.now() + 31 * 60 * 1000)).toBeNull();

    s.setItem('ocopus:booking-draft:apla', JSON.stringify({ party: 'x', at: Date.now() }));
    expect(takeBookingDraft(s, 'apla')).toBeNull();
    expect(takeBookingDraft(null, 'apla')).toBeNull();
  });

  it('sign-out forgets every kept draft, and nothing else', async () => {
    const { forgetBookingDrafts } = await import('../src');
    const store = memory();
    const s = store;
    saveBookingDraft(store, 'a', { party: 2, date: null, time: null, note: 'n', name: 'Meera' });
    saveBookingDraft(store, 'b', { party: 3, date: null, time: null, note: '', name: '' });
    store.setItem('ocopus:other', 'keep');
    forgetBookingDrafts(store);
    expect(s.getItem('ocopus:booking-draft:a')).toBeNull();
    expect(s.getItem('ocopus:booking-draft:b')).toBeNull();
    expect(s.getItem('ocopus:other')).toBe('keep');
    expect(() => forgetBookingDrafts(null)).not.toThrow();
  });

  it('splits the account list into upcoming and past', () => {
    const row = (id: string, upcoming: boolean) => ({ id, upcoming }) as MyBookingRow;
    const { upcoming, past } = splitMyBookings([row('a', true), row('b', false), row('c', true)]);
    expect(upcoming.map((r) => r.id)).toEqual(['a', 'c']);
    expect(past.map((r) => r.id)).toEqual(['b']);
  });
});

describe('dayKeyParts', () => {
  it('splits a date key for the date strip', async () => {
    const { dayKeyParts } = await import('../src');
    expect(dayKeyParts('2026-10-24', { locale: 'en' })).toEqual({
      weekday: 'Sat',
      day: '24',
      month: 'Oct',
    });
    expect(dayKeyParts('2026-11-01', { locale: 'hi' }).day).toBe('1');
    expect(() => dayKeyParts('24-10-2026')).toThrow(RangeError);
  });
});

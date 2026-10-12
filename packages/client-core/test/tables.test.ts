import { describe, expect, it, vi } from 'vitest';
import {
  createReservation,
  createStaffClient,
  findFreePosition,
  formatSeated,
  nextBooking,
  parseReservationPage,
  parseReservationStats,
  parseTableStats,
  parseTables,
  parseWaitlist,
  readFloorView,
  reservationQuery,
  reservationStartMs,
  seatWaitlistEntry,
  seatedMinutes,
  suitableTables,
  tableFit,
  tableSections,
  unsuitableText,
  waitlistTrackingUrl,
  type StorageAreas,
} from '../src';

const rawTables = {
  tables: [
    {
      id: 't10',
      tableNumber: 'T10',
      displayName: 'Window 10',
      capacity: 8,
      status: 'reserved',
      shape: 'rectangle',
      position: { x: 300, y: 200, section: 'Patio' },
      settings: { isReservable: true, minPartySize: 4 },
      reservations: [
        { id: 'r2', customerName: 'B', partySize: 6, reservationDate: '2026-10-07', reservationTime: '21:00', status: 'confirmed' },
        { id: 'r1', customerName: 'A', partySize: 4, reservationDate: '2026-10-07', reservationTime: '19:30:00', status: 'pending' },
      ],
    },
    {
      id: 't2',
      tableNumber: 'T2',
      displayName: 'T2',
      capacity: 4,
      status: 'occupied',
      shape: 'round',
      position: { x: 100, y: 100 },
      settings: { defaultTurnoverTime: 60 },
      currentSession: { orderId: 'o1', orderNumber: 'ORD-1-ABCD', startedAt: '2026-10-07T12:00:00Z', currentTotal: 540.5, itemCount: 3 },
      qrCode: { url: 'https://x/order/s/T2', generatedAt: '2026-10-01T00:00:00Z' },
    },
    { id: 't1', tableNumber: 'T1', displayName: 'T1', capacity: 2, status: 'available', position: { x: 240, y: 100 }, settings: {} },
    { id: 't3', tableNumber: 'T3', displayName: 'T3', capacity: 4, status: 'maintenance', position: { x: 380, y: 100 }, settings: {} },
    { nope: true },
  ],
};

describe('parseTables', () => {
  const tables = parseTables(rawTables);
  it('parses, defaults and orders naturally', () => {
    expect(tables.map((t) => t.number)).toEqual(['T1', 'T2', 'T3', 'T10']);
    const t2 = tables[1];
    expect(t2.section).toBe('Floor');
    expect(t2.turnMin).toBe(60);
    expect(t2.session?.totalMinor).toBe(54050n);
    expect(t2.qr?.url).toContain('/order/');
    expect(tables[0].turnMin).toBe(90);
    expect(tables[3].bookings.map((b) => b.time)).toEqual(['19:30', '21:00']);
  });
  it('keeps a null total as null (never 0)', () => {
    const [t] = parseTables([{ id: 'x', tableNumber: 'X', capacity: 2, status: 'occupied', currentSession: { startedAt: null, currentTotal: null } }]);
    expect(t.session?.totalMinor).toBeNull();
    expect(t.session?.orderId).toBeNull();
  });
  it('sections in first-seen order', () => {
    expect(tableSections(tables)).toEqual(['Floor', 'Patio']);
  });
  it('seated minutes and formatting', () => {
    expect(seatedMinutes(tables[1], Date.parse('2026-10-07T13:12:00Z'))).toBe(72);
    expect(seatedMinutes(tables[0], Date.now())).toBeNull();
    expect(formatSeated(42)).toBe('42 m');
    expect(formatSeated(72)).toBe('1 h 12');
    expect(formatSeated(120)).toBe('2 h');
  });
  it('next booking', () => {
    expect(nextBooking(tables[3], '20:00')?.id).toBe('r2');
    expect(nextBooking(tables[3], '23:00')?.id).toBe('r1');
  });
  it('free position avoids taken slots', () => {
    const p = findFreePosition(tables, 'Floor');
    expect(tables.filter((t) => t.section === 'Floor').some((t) => Math.abs(t.x - p.x) < 80 && Math.abs(t.y - p.y) < 80)).toBe(false);
  });
});

describe('suitableTables (TBL-FR-26)', () => {
  const tables = parseTables(rawTables);
  it('filters by seats, party bounds, status and purpose', () => {
    const fits = suitableTables(tables, 4, 'seat-booking').filter((f) => f.fits).map((f) => f.table.number);
    expect(fits).toEqual(['T10']);
    const walk = suitableTables(tables, 2, 'seat-waitlist').filter((f) => f.fits).map((f) => f.table.number);
    expect(walk).toEqual(['T1']);
    const book = suitableTables(tables, 4, 'book').filter((f) => f.fits).map((f) => f.table.number);
    expect(book).toEqual(['T2', 'T10']);
  });
  it('explains why a table doesn’t fit', () => {
    const t1 = tables[0];
    expect(tableFit(t1, 6, 'book').reason).toBe('seats');
    expect(unsuitableText(tableFit(t1, 6, 'book'), 6)).toBe('T1 has 2 seats for 6');
    expect(tableFit(tables[3], 2, 'book').reason).toBe('party-min');
    expect(tableFit(tables[2], 2, 'book').reason).toBe('out');
    expect(tableFit(tables[1], 2, 'seat-waitlist').reason).toBe('busy');
  });
  it('lists fitting tables first, smallest first', () => {
    const order = suitableTables(tables, 1, 'book').map((f) => [f.table.number, f.fits]);
    expect(order[0]).toEqual(['T1', true]);
    expect(order.at(-1)?.[1]).toBe(false);
  });
});

describe('stats and pages', () => {
  it('table stats fold maintenance and out of service into Out', () => {
    expect(parseTableStats({ total: 5, available: 1, occupied: 2, reserved: 1, maintenance: 1, outOfService: 0 })).toEqual({
      total: 5,
      available: 1,
      occupied: 2,
      reserved: 1,
      out: 1,
    });
  });
  it('reservation page and stats', () => {
    const page = parseReservationPage({
      reservations: [
        { id: 'a', customerName: 'Priya', partySize: 4, reservationDate: '2026-10-07', reservationTime: '19:00', status: 'confirmed', table: { displayName: 'T6' } },
      ],
      total: 64,
    });
    expect(page.total).toBe(64);
    expect(page.reservations[0].tableName).toBe('T6');
    expect(page.reservations[0].durationMin).toBe(90);
    expect(parseReservationStats({ today: 3 }).today).toBe(3);
  });
  it('waitlist keeps the active queue by position', () => {
    const q = parseWaitlist([
      { id: 'b', customerName: 'B', partySize: 2, status: 'notified', position: 2, estimatedWaitMinutes: null },
      { id: 'a', customerName: 'A', partySize: 4, status: 'waiting', position: 1, estimatedWaitMinutes: 15 },
      { id: 'c', customerName: 'C', partySize: 2, status: 'seated', position: 3 },
    ]);
    expect(q.map((e) => e.id)).toEqual(['a', 'b']);
    expect(q[1].quotedMin).toBeNull();
  });
});

describe('reservation queries (TBL-FR-21)', () => {
  const base = { date: '2026-10-07', status: null, search: null, limit: 20, offset: 40 };
  it('maps presets to server filters in the business date', () => {
    expect(reservationQuery({ ...base, preset: 'day' }, '2026-10-07')).toEqual({ limit: 20, offset: 40, date: '2026-10-07', sort: 'asc' });
    expect(reservationQuery({ ...base, preset: 'upcoming' }, '2026-10-07')).toMatchObject({ startDate: '2026-10-07' });
    expect(reservationQuery({ ...base, preset: 'past' }, '2026-10-01')).toMatchObject({ endDate: '2026-09-30', sort: 'desc' });
    expect(reservationQuery({ ...base, preset: 'all', status: 'no_show' }, '2026-10-07')).toEqual({ limit: 20, offset: 40, status: 'no_show', sort: 'asc' });
  });
  it('starts a booking in the business timezone', () => {
    expect(new Date(reservationStartMs({ date: '2026-10-07', time: '19:30' }, 'Asia/Kolkata')).toISOString()).toBe(
      '2026-10-07T14:00:00.000Z',
    );
  });
});

describe('waitlist seat keeps the floor in step', () => {
  it('seats at a table in one call (BE-TBL-06 starts the session)', async () => {
    const calls: string[] = [];
    const fetch = vi.fn(async (req: Request) => {
      calls.push(`${req.method} ${new URL(req.url).pathname}`);
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    await seatWaitlistEntry(client, 'b1', 'w1', 't1');
    expect(calls).toEqual(['PATCH /api/v1/business/b1/waitlist/w1/seat']);
  });
});

describe('createReservation', () => {
  it('reads the reservation out of the `{ message, reservation }` envelope, so Confirm now can run', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            message: 'Reservation created successfully',
            reservation: { id: 'r9', customerName: 'Kabir Rao', partySize: 2, reservationDate: '2026-10-07', reservationTime: '20:00', status: 'pending' },
          }),
          { status: 201, headers: { 'content-type': 'application/json' } },
        ),
    );
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const created = await createReservation(client, 'b1', {
      customerName: 'Kabir Rao',
      customerPhone: null,
      customerEmail: null,
      reservationDate: '2026-10-07',
      reservationTime: '20:00',
      partySize: 2,
      duration: 90,
      tableId: null,
      notes: '',
    });
    expect(created?.id).toBe('r9');
    expect(created?.name).toBe('Kabir Rao');
  });
});

describe('misc', () => {
  it('tracking url', () => {
    expect(waitlistTrackingUrl('https://example.in/', 'a b')).toBe('https://example.in/waitlist/track/a%20b');
  });
  it('floor view defaults by width', () => {
    const empty: StorageAreas = { local: null, session: null } as unknown as StorageAreas;
    expect(readFloorView(empty, 375)).toBe('cards');
    expect(readFloorView(empty, 1280)).toBe('plan');
  });
});

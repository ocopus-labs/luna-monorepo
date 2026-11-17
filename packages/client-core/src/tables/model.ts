import { m } from '@ocopus/i18n/messages';
import { DEFAULT_SECTION, TABLE_THRESHOLDS } from '@ocopus/domain/browser';
import { zonedDayStart } from '../format/date';
import { minorFromApi } from '../pos/model';

/**
 * Tables, reservations and waitlist models (PRD 05 §6). Parsers are total:
 * a missing or malformed field becomes a safe default, never a throw, so
 * one odd row can't blank the floor. Guest names, phones and emails live
 * in memory only (TBL-FR-40).
 */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const sn = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const n = (v: unknown, fallback = 0): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback;
const nn = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (raw: unknown, key: string): unknown[] =>
  Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw[key])
      ? (raw[key] as unknown[])
      : [];

// ── Tables ─────────────────────────────────────────────────────────────

export interface TableBooking {
  readonly id: string;
  readonly name: string;
  readonly partySize: number;
  readonly date: string;
  /** `HH:mm`, business time. */
  readonly time: string;
  readonly status: string;
  readonly notes: string | null;
}

export interface TableSessionView {
  /** Null for a session started without an order (waitlist seat, walk-in; BE-TBL-06). */
  readonly orderId: string | null;
  readonly orderNumber: string | null;
  readonly startedAt: string | null;
  readonly guests: number | null;
  /** How the party was seated: `reservation`, `waitlist`, `walk_in`, `order` (PR #58). */
  readonly source: string | null;
  readonly reservationId: string | null;
  /**
   * The table's running bill: money still due over every open bill of the
   * party seated now (QA P1-3); null when it couldn't be resolved ("—", never 0).
   */
  readonly totalMinor: bigint | null;
  readonly itemCount: number;
  /** Open bills on the table (a second round paid apart, a QR order). */
  readonly openOrderCount: number;
  /**
   * CQ-23 (PD-14): the party has paid (every open bill settled, or the bill
   * closed paid). The table is never freed by itself: "Paid · Clear table".
   */
  readonly paid: boolean;
}

export interface TableView {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly capacity: number;
  readonly status: string;
  readonly shape: string;
  readonly section: string;
  /** Centre in canvas units (1200 × 800). */
  readonly x: number;
  readonly y: number;
  readonly turnMin: number;
  readonly minParty: number | null;
  readonly maxParty: number | null;
  readonly reservable: boolean;
  readonly session: TableSessionView | null;
  /** Today's pending / confirmed / seated bookings, by time (TBL-FR-45). */
  readonly bookings: readonly TableBooking[];
  readonly qr: { readonly url: string; readonly generatedAt: string | null } | null;
  readonly lastMaintenance: {
    readonly action: string;
    readonly notes: string | null;
    readonly at: string | null;
  } | null;
  /** Stored size (`dimensions`), when set; else the plan uses the shared default. */
  readonly width: number | null;
  readonly height: number | null;
  /** Degrees clockwise (floor API: `rotation`). */
  readonly rotation: number;
  /** Seats per side (floor API: `seatLayout`). */
  readonly seatLayout: { top: number; right: number; bottom: number; left: number } | null;
  /** Floor area (floor API: `areaId`); null before it. */
  readonly areaId: string | null;
  /** The raw position, so a PATCH keeps fields the UI doesn't edit. */
  readonly position: Readonly<Record<string, unknown>>;
  /**
   * CQ-12: QR orders waiting for staff to accept. A waiting order doesn't
   * seat the table, so a free table can have one. 0 when none or unknown
   * (a copy restored on this device doesn't keep it).
   */
  readonly awaitingApproval: number;
}

function parseBooking(r: unknown): TableBooking | null {
  if (!isRecord(r) || typeof r.id !== 'string') return null;
  return {
    id: r.id,
    name: s(r.customerName),
    partySize: n(r.partySize, 1),
    date: s(r.reservationDate),
    time: s(r.reservationTime).slice(0, 5),
    status: s(r.status) || 'pending',
    notes: sn(r.notes),
  };
}

export function parseTable(t: unknown, currency = 'INR'): TableView | null {
  if (!isRecord(t) || typeof t.id !== 'string') return null;
  const position = isRecord(t.position) ? t.position : {};
  const settings = isRecord(t.settings) ? t.settings : {};
  const session = isRecord(t.currentSession) ? t.currentSession : null;
  const qr = isRecord(t.qrCode) && typeof t.qrCode.url === 'string' ? t.qrCode : null;
  const logs = Array.isArray(t.maintenanceLog) ? t.maintenanceLog.filter(isRecord) : [];
  const last = logs.at(-1);
  const number = s(t.tableNumber);
  return {
    id: t.id,
    number,
    name: s(t.displayName) || number,
    capacity: n(t.capacity, 0),
    status: s(t.status) || 'available',
    shape: s(t.shape) || 'square',
    section: sn(position.section)?.trim() || DEFAULT_SECTION,
    x: n(position.x, 100),
    y: n(position.y, 100),
    turnMin:
      n(settings.defaultTurnoverTime, TABLE_THRESHOLDS.turnDefaultMin) ||
      TABLE_THRESHOLDS.turnDefaultMin,
    minParty: nn(settings.minPartySize),
    maxParty: nn(settings.maxPartySize),
    reservable: settings.isReservable !== false,
    awaitingApproval: Math.max(0, n(t.awaitingApproval, 0)),
    session: session
      ? {
          orderId: sn(session.orderId),
          orderNumber: sn(session.orderNumber),
          startedAt: sn(session.startedAt),
          guests: nn(session.customerCount),
          source: sn(session.source),
          reservationId: sn(session.reservationId),
          totalMinor:
            typeof session.currentTotal === 'number'
              ? minorFromApi(session.currentTotal, currency)
              : null,
          itemCount: n(session.itemCount, 0),
          openOrderCount: n(session.openOrderCount, 0),
          paid: session.paid === true,
        }
      : null,
    bookings: (Array.isArray(t.reservations) ? t.reservations : [])
      .map(parseBooking)
      .filter((b): b is TableBooking => b !== null)
      .sort((a, b) => a.time.localeCompare(b.time)),
    qr: qr ? { url: s(qr.url), generatedAt: sn(qr.generatedAt) } : null,
    lastMaintenance: last
      ? { action: s(last.action), notes: sn(last.notes), at: sn(last.performedAt) }
      : null,
    width: isRecord(t.dimensions) ? nn(t.dimensions.width) : null,
    height: isRecord(t.dimensions) ? nn(t.dimensions.height) : null,
    rotation: n(t.rotation, n(position.rotation, 0)),
    seatLayout: isRecord(t.seatLayout)
      ? {
          top: n(t.seatLayout.top),
          right: n(t.seatLayout.right),
          bottom: n(t.seatLayout.bottom),
          left: n(t.seatLayout.left),
        }
      : null,
    areaId: sn(t.areaId),
    position,
  };
}

/** `GET …/tables` → tables by number (natural order). */
export function parseTables(raw: unknown, currency = 'INR'): TableView[] {
  return list(raw, 'tables')
    .map((t) => parseTable(t, currency))
    .filter((t): t is TableView => t !== null)
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
}

export interface TableStats {
  readonly total: number;
  readonly available: number;
  readonly occupied: number;
  readonly reserved: number;
  /** Maintenance + out of service. */
  readonly out: number;
}

export function parseTableStats(raw: unknown): TableStats {
  const r = isRecord(raw) ? (isRecord(raw.stats) ? raw.stats : raw) : {};
  return {
    total: n(r.total),
    available: n(r.available),
    occupied: n(r.occupied),
    reserved: n(r.reserved),
    out: n(r.maintenance) + n(r.outOfService),
  };
}

/** Sections in first-seen order by table number, so tabs are stable. */
export function tableSections(tables: readonly TableView[]): string[] {
  return [...new Set(tables.map((t) => t.section))];
}

/** Minutes seated, from the session start. */
export function seatedMinutes(table: TableView, nowMs: number): number | null {
  const started = table.session?.startedAt ? Date.parse(table.session.startedAt) : NaN;
  return Number.isFinite(started) ? Math.max(0, Math.floor((nowMs - started) / 60_000)) : null;
}

/** "42 m", "1 h 12". */
export function formatSeated(minutes: number): string {
  if (minutes < 60) return m.tables_seated_m({ m: minutes });
  const h = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest
    ? m.tables_seated_hm({ h, m: String(rest).padStart(2, '0') })
    : m.tables_seated_h({ h });
}

/** The next booking today at or after `nowTime` (`HH:mm`), else null. */
export function nextBooking(table: TableView, nowTime: string): TableBooking | null {
  return (
    table.bookings.find(
      (b) => (b.status === 'pending' || b.status === 'confirmed') && b.time >= nowTime,
    ) ??
    table.bookings.find((b) => b.status === 'pending' || b.status === 'confirmed') ??
    null
  );
}

/**
 * First free slot for a new table in a section (TBL-FR-12): a 4-column grid
 * from (100, 100) with 120-unit spacing; a slot is taken when a table in the
 * section sits within 80 units on both axes.
 */
export function findFreePosition(
  tables: readonly TableView[],
  section: string,
): { x: number; y: number } {
  const here = tables.filter((t) => t.section === section);
  for (let i = 0; i < 200; i++) {
    const x = 100 + (i % 8) * 140;
    const y = 100 + Math.floor(i / 8) * 140;
    if (x > 1150 || y > 750) break;
    if (!here.some((t) => Math.abs(t.x - x) < 80 && Math.abs(t.y - y) < 80)) return { x, y };
  }
  return { x: 600, y: 400 };
}

// ── Reservations ───────────────────────────────────────────────────────

export interface ReservationView {
  readonly id: string;
  readonly tableId: string | null;
  readonly tableName: string | null;
  readonly name: string;
  /** Null for STAFF (CX13): they read {@link phoneMasked} only. */
  readonly phone: string | null;
  readonly email: string | null;
  /** `•••• 3210` for every role; '' without a phone. */
  readonly phoneMasked: string;
  readonly emailMasked: string;
  readonly partySize: number;
  readonly date: string;
  readonly time: string;
  readonly durationMin: number;
  readonly status: string;
  readonly notes: string | null;
  readonly specialRequests: string | null;
  readonly source: string | null;
  readonly createdAt: string | null;
  readonly confirmedAt: string | null;
  readonly seatedAt: string | null;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
  readonly cancellationReason: string | null;
}

export function parseReservation(r: unknown): ReservationView | null {
  if (!isRecord(r) || typeof r.id !== 'string') return null;
  const table = isRecord(r.table) ? r.table : null;
  return {
    id: r.id,
    tableId: sn(r.tableId),
    tableName: table ? (sn(table.displayName) ?? sn(table.tableNumber)) : null,
    name: s(r.customerName),
    phone: sn(r.customerPhone),
    email: sn(r.customerEmail),
    phoneMasked: s(r.customerPhoneMasked),
    emailMasked: s(r.customerEmailMasked),
    partySize: n(r.partySize, 1),
    date: s(r.reservationDate),
    time: s(r.reservationTime).slice(0, 5),
    durationMin:
      n(r.duration, TABLE_THRESHOLDS.reservationDurationMin) ||
      TABLE_THRESHOLDS.reservationDurationMin,
    status: s(r.status) || 'pending',
    notes: sn(r.notes),
    specialRequests: sn(r.specialRequests),
    source: sn(r.source),
    createdAt: sn(r.createdAt),
    confirmedAt: sn(r.confirmedAt),
    seatedAt: sn(r.seatedAt),
    completedAt: sn(r.completedAt),
    cancelledAt: sn(r.cancelledAt),
    cancellationReason: sn(r.cancellationReason),
  };
}

export interface ReservationPage {
  readonly reservations: readonly ReservationView[];
  readonly total: number;
}

export function parseReservationPage(raw: unknown): ReservationPage {
  const rows = list(raw, 'reservations')
    .map(parseReservation)
    .filter((r): r is ReservationView => r !== null);
  return { reservations: rows, total: isRecord(raw) ? n(raw.total, rows.length) : rows.length };
}

export interface ReservationStats {
  readonly total: number;
  readonly today: number;
  readonly upcoming: number;
  readonly pending: number;
  readonly confirmed: number;
  readonly cancelled: number;
}

export function parseReservationStats(raw: unknown): ReservationStats {
  const r = isRecord(raw) ? (isRecord(raw.stats) ? raw.stats : raw) : {};
  return {
    total: n(r.total),
    today: n(r.today),
    upcoming: n(r.upcoming),
    pending: n(r.pending),
    confirmed: n(r.confirmed),
    cancelled: n(r.cancelled),
  };
}

/** Minutes since midnight for `HH:mm`. */
export const minutesOfDay = (time: string): number => {
  const [h, m] = time.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** The booking's start as an instant (business timezone). */
export function reservationStartMs(
  r: Pick<ReservationView, 'date' | 'time'>,
  timeZone: string,
): number {
  try {
    return Date.parse(zonedDayStart(r.date, timeZone)) + minutesOfDay(r.time) * 60_000;
  } catch {
    return NaN;
  }
}

// ── Waitlist ───────────────────────────────────────────────────────────

export interface WaitlistEntryView {
  readonly id: string;
  readonly name: string;
  /** Null for STAFF (CX13 follow-up): they read {@link phoneMasked} only. */
  readonly phone: string | null;
  /** `•••• 3210` for every role; '' without a phone. */
  readonly phoneMasked: string;
  readonly partySize: number;
  readonly status: string;
  readonly position: number;
  /** Server estimate at join (null without history: "—", never 0). */
  readonly quotedMin: number | null;
  readonly trackingToken: string | null;
  readonly notes: string | null;
  readonly joinedAt: string | null;
  readonly notifiedAt: string | null;
}

export function parseWaitlistEntry(e: unknown): WaitlistEntryView | null {
  if (!isRecord(e) || typeof e.id !== 'string') return null;
  return {
    id: e.id,
    name: s(e.customerName),
    phone: sn(e.customerPhone),
    phoneMasked: s(e.customerPhoneMasked),
    partySize: n(e.partySize, 1),
    status: s(e.status) || 'waiting',
    position: n(e.position, 0),
    quotedMin: nn(e.estimatedWaitMinutes),
    trackingToken: sn(e.trackingToken),
    notes: sn(e.notes),
    joinedAt: sn(e.joinedAt) ?? sn(e.createdAt),
    notifiedAt: sn(e.notifiedAt),
  };
}

/** The active queue (`waiting` + `notified`), by position. */
export function parseWaitlist(raw: unknown): WaitlistEntryView[] {
  return list(raw, 'entries')
    .concat(isRecord(raw) && Array.isArray(raw.queue) ? raw.queue : [])
    .map(parseWaitlistEntry)
    .filter(
      (e): e is WaitlistEntryView =>
        e !== null && (e.status === 'waiting' || e.status === 'notified'),
    )
    .sort((a, b) => a.position - b.position);
}

export const minutesSince = (iso: string | null, nowMs: number): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / 60_000)) : null;
};

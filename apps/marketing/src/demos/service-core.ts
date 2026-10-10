import { KDS_THRESHOLDS, nextItemStep, tableFootprint, type TableShape } from '@ocopus/domain';

/**
 * One restaurant, four demos (marketing-brief M4, D20). The counter (D1),
 * the kitchen (D2), the floor (D3) and the guest's phone (D4) all read and
 * write this one state, so an order sent from the counter or a guest's phone
 * lands on the kitchen pass and turns its table "ordered" on the floor.
 *
 * Plain functions over a plain object, so they're unit-tested without a
 * framework; `service.svelte.ts` wraps the state in `$state`. Nothing here
 * touches the network.
 */

export type Source = 'counter' | 'guest' | 'seed';
export type LineStatus = 'pending' | 'preparing' | 'ready';
export type FloorStatus = 'available' | 'occupied' | 'reserved';

export interface TicketLine {
  readonly name: string;
  readonly qty: number;
  readonly note?: string;
  status: LineStatus;
}

export interface Ticket {
  readonly kot: number;
  /** Table label (T4), or null for takeaway. */
  readonly table: string | null;
  readonly source: Source;
  readonly lines: TicketLine[];
  /** Seconds since the kitchen got it. */
  ageSec: number;
  /** The one ticket that runs fast to "late" (M5). */
  readonly rush: boolean;
  bumped: boolean;
}

export interface FloorTable {
  readonly id: string;
  readonly label: string;
  readonly shape: TableShape;
  readonly capacity: number;
  /** Centre, in floor units. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  status: FloorStatus;
  guests: number;
  ordered: boolean;
}

export interface Trail {
  readonly kot: number;
  readonly from: Exclude<Source, 'seed'>;
  readonly table: string | null;
  step: 'kitchen' | 'bumped';
}

export interface ServiceState {
  tickets: Ticket[];
  tables: FloorTable[];
  nextKot: number;
  trail: Trail | null;
}

/** The app's real threshold: the KDS critical band (`KDS_THRESHOLDS`). */
export const LATE_AFTER_SEC = KDS_THRESHOLDS.criticalMinutes * 60;
/** Where the rush ticket starts when motion plays it (M5). */
export const RUSH_START_SEC = (KDS_THRESHOLDS.criticalMinutes - 3) * 60 + 20;
/** Seconds the rush ticket ages per real second until it's late. */
export const RUSH_RATE = 12;

const table = (
  id: string,
  shape: TableShape,
  capacity: number,
  x: number,
  y: number,
  status: FloorStatus,
  guests = 0,
  ordered = false,
): FloorTable => ({ id, label: id, shape, capacity, x, y, ...tableFootprint(shape, capacity), status, guests, ordered });

/**
 * A 12-table dining room laid out in floor units (the app's canvas is 1200 ×
 * 800; this room uses 1000 × 620 of it). T4 starts seated so a guest can scan
 * and order straight away; T2, T6 and T8 are free for a walk-in.
 */
export function initialState(): ServiceState {
  return {
    nextKot: 42,
    trail: null,
    tables: [
      table('T1', 'square', 2, 120, 120, 'occupied', 2, true),
      table('T2', 'square', 2, 300, 120, 'available'),
      table('T3', 'round', 4, 500, 130, 'reserved'),
      table('T4', 'rectangle', 4, 730, 130, 'occupied', 3, false),
      table('T5', 'booth', 4, 900, 330, 'occupied', 4, true),
      table('T6', 'round', 6, 140, 360, 'available'),
      table('T7', 'rectangle', 6, 380, 360, 'occupied', 5, true),
      table('T8', 'high_top', 2, 620, 360, 'available'),
      table('T9', 'square', 4, 140, 540, 'occupied', 2, true),
      table('T10', 'square', 4, 360, 540, 'available'),
      table('T11', 'oval', 6, 610, 540, 'reserved'),
      table('T12', 'high_top', 2, 860, 540, 'occupied', 1, true),
    ],
    tickets: [
      {
        kot: 39,
        table: 'T1',
        source: 'seed',
        ageSec: 6 * 60 + 10,
        rush: false,
        bumped: false,
        lines: [
          { name: 'Paneer tikka', qty: 1, status: 'preparing' },
          { name: 'Butter naan', qty: 2, status: 'pending' },
        ],
      },
      {
        kot: 40,
        table: null,
        source: 'seed',
        // Resting state: already late. Motion replays the last minutes (M5).
        ageSec: LATE_AFTER_SEC + 20,
        rush: true,
        bumped: false,
        lines: [
          { name: 'Veg thali', qty: 2, status: 'preparing' },
          { name: 'Sweet lassi', qty: 2, status: 'ready' },
        ],
      },
      {
        kot: 41,
        table: 'T7',
        source: 'seed',
        ageSec: 2 * 60 + 40,
        rush: false,
        bumped: false,
        lines: [
          { name: 'Masala dosa', qty: 2, note: 'one without onion', status: 'pending' },
          { name: 'Lime soda', qty: 3, status: 'pending' },
        ],
      },
    ],
  };
}

export type SendResult =
  | { readonly ok: true; readonly ticket: Ticket }
  | { readonly ok: false; readonly reason: 'empty' | 'not-seated' | 'unknown-table' };

/**
 * Send an order to the kitchen. A counter order on a free table seats it; a
 * guest's QR order needs the table seated already (the app's anti-abuse gate:
 * only seated tables can order).
 */
export function sendOrder(
  s: ServiceState,
  order: { source: Exclude<Source, 'seed'>; table: string | null; lines: readonly { name: string; qty: number; note?: string }[] },
): SendResult {
  if (order.lines.length === 0) return { ok: false, reason: 'empty' };
  const t = order.table ? s.tables.find((x) => x.id === order.table) : undefined;
  if (order.table && !t) return { ok: false, reason: 'unknown-table' };
  if (t && order.source === 'guest' && t.status !== 'occupied') return { ok: false, reason: 'not-seated' };
  if (t) {
    if (t.status !== 'occupied') {
      t.status = 'occupied';
      t.guests = Math.min(t.capacity, 2);
    }
    t.ordered = true;
  }
  const ticket: Ticket = {
    kot: s.nextKot++,
    table: order.table,
    source: order.source,
    ageSec: 0,
    rush: false,
    bumped: false,
    lines: order.lines.map((l) => ({ name: l.name, qty: l.qty, ...(l.note ? { note: l.note } : {}), status: 'pending' as const })),
  };
  s.tickets.push(ticket);
  s.trail = { kot: ticket.kot, from: order.source, table: order.table, step: 'kitchen' };
  return { ok: true, ticket };
}

/** Kitchen tap on a line: queued → preparing → ready (the app's `nextItemStep`). */
export function advanceLine(s: ServiceState, kot: number, index: number): LineStatus | null {
  const line = s.tickets.find((t) => t.kot === kot)?.lines[index];
  if (!line) return null;
  const next = nextItemStep(line.status);
  if (!next) return null;
  line.status = next;
  return next;
}

/** "Complete": every line ready, and the ticket leaves the pass. */
export function bump(s: ServiceState, kot: number): Ticket | null {
  const t = s.tickets.find((x) => x.kot === kot && !x.bumped);
  if (!t) return null;
  for (const l of t.lines) l.status = 'ready';
  t.bumped = true;
  if (s.trail?.kot === kot) s.trail.step = 'bumped';
  return t;
}

/** Seat a walk-in on a free table. */
export function seat(s: ServiceState, tableId: string, guests: number): FloorTable | null {
  const t = s.tables.find((x) => x.id === tableId);
  if (!t || t.status !== 'available') return null;
  t.status = 'occupied';
  t.guests = Math.max(1, Math.min(t.capacity, Math.round(guests)));
  t.ordered = false;
  return t;
}

/** Advance the kitchen clock; the rush ticket runs fast until it's late. */
export function tick(s: ServiceState, seconds = 1): void {
  for (const t of s.tickets) {
    if (t.bumped) continue;
    t.ageSec += t.rush && t.ageSec < LATE_AFTER_SEC ? seconds * RUSH_RATE : seconds;
  }
}

/** "13:05" from seconds. */
export function clock(sec: number): string {
  const m = Math.floor(sec / 60);
  const ss = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/** Replace every field of `s` with a fresh copy (Reset demo). */
export function resetState(s: ServiceState): void {
  const fresh = initialState();
  s.tickets = fresh.tickets;
  s.tables = fresh.tables;
  s.nextKot = fresh.nextKot;
  s.trail = null;
}

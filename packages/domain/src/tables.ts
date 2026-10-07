import type { StatusMeta } from './order-flow';
import type { ReservationStatus, TableShape, TableStatus, WaitlistStatus } from './statuses';

/**
 * Tables, reservations and the waitlist (PRD 05; tables-brief §12). Status
 * labels and tones, the actions each status allows, the dine-in capability
 * rules, the floor-plan canvas and the thresholds the screens use. The web
 * app offers only the moves these tables allow (TBL-FR-24, -35).
 */

// ── Status meta ────────────────────────────────────────────────────────

export const TABLE_STATUS_META: Readonly<Record<TableStatus, StatusMeta>> = {
  available: { label: 'Free', tone: 'neutral' },
  occupied: { label: 'Seated', tone: 'primary' },
  reserved: { label: 'Booked', tone: 'info' },
  maintenance: { label: 'Maintenance', tone: 'neutral' },
  out_of_service: { label: 'Out of service', tone: 'neutral' },
};

export const RESERVATION_STATUS_META: Readonly<Record<ReservationStatus, StatusMeta>> = {
  pending: { label: 'Pending', tone: 'warning' },
  confirmed: { label: 'Confirmed', tone: 'info' },
  seated: { label: 'Seated', tone: 'primary' },
  completed: { label: 'Completed', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  no_show: { label: 'No-show', tone: 'destructive' },
};

export const WAITLIST_STATUS_META: Readonly<Record<WaitlistStatus, StatusMeta>> = {
  waiting: { label: 'Waiting', tone: 'neutral' },
  notified: { label: 'Notified', tone: 'info' },
  seated: { label: 'Seated', tone: 'primary' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  no_show: { label: 'No-show', tone: 'destructive' },
};

/** A table that can't take guests right now (maintenance or out of service). */
export const isTableOut = (status: string): boolean => status === 'maintenance' || status === 'out_of_service';

// ── Actions per status ─────────────────────────────────────────────────

export type ReservationAction = 'confirm' | 'seat' | 'complete' | 'cancel' | 'no_show';

/**
 * TBL-FR-24, mirrored by BE-TBL-01's transition table: pending → Confirm,
 * Seat, Cancel, No-show; confirmed → Seat, Complete, Cancel, No-show;
 * seated → Complete; terminal statuses → none.
 */
export const RESERVATION_ACTIONS: Readonly<Record<ReservationStatus, readonly ReservationAction[]>> = {
  pending: ['confirm', 'seat', 'cancel', 'no_show'],
  confirmed: ['seat', 'complete', 'cancel', 'no_show'],
  seated: ['complete'],
  completed: [],
  cancelled: [],
  no_show: [],
};

/** The status each action moves a reservation to. */
export const RESERVATION_ACTION_TARGET: Readonly<Record<ReservationAction, ReservationStatus>> = {
  confirm: 'confirmed',
  seat: 'seated',
  complete: 'completed',
  cancel: 'cancelled',
  no_show: 'no_show',
};

export function reservationActions(status: string): readonly ReservationAction[] {
  return RESERVATION_ACTIONS[status as ReservationStatus] ?? [];
}

/** The one verb a list row shows (brief §5.1): confirm a pending booking, seat a confirmed one, complete a seated one. */
export function primaryReservationAction(status: string): ReservationAction | null {
  if (status === 'pending') return 'confirm';
  if (status === 'confirmed') return 'seat';
  if (status === 'seated') return 'complete';
  return null;
}

/** Still expected today: shown in Next up, the host rail and Late (TBL-FR-46). */
export const isReservationUpcoming = (status: string): boolean => status === 'pending' || status === 'confirmed';

export type WaitlistAction = 'notify' | 'seat' | 'cancel' | 'no_show';

/** TBL-FR-35: waiting → Notify, Seat, Cancel, No-show; notified → Seat, Cancel, No-show. */
export const WAITLIST_ACTIONS: Readonly<Record<WaitlistStatus, readonly WaitlistAction[]>> = {
  waiting: ['notify', 'seat', 'cancel', 'no_show'],
  notified: ['seat', 'cancel', 'no_show'],
  seated: [],
  cancelled: [],
  no_show: [],
};

export function waitlistActions(status: string): readonly WaitlistAction[] {
  return WAITLIST_ACTIONS[status as WaitlistStatus] ?? [];
}

/** Table card / panel actions by status (TBL-FR-07; brief §4.3). */
export type TableAction =
  | 'start_order'
  | 'seat_walk_in'
  | 'view_order'
  | 'take_payment'
  | 'end_session'
  | 'seat_party'
  | 'set_available';

export function tableActions(table: { status: string; hasOrder: boolean }): readonly TableAction[] {
  switch (table.status) {
    case 'available':
      return ['start_order', 'seat_walk_in'];
    case 'occupied':
      return table.hasOrder ? ['take_payment', 'view_order', 'end_session'] : ['start_order', 'end_session'];
    case 'reserved':
      return ['seat_party'];
    case 'maintenance':
    case 'out_of_service':
      return ['set_available'];
    default:
      return [];
  }
}

// ── Dine-in capability (TBL-FR-01) ────────────────────────────────────

export interface DineInCapabilities {
  /** Table pages, POS dine-in and table picker, transfer / split, Start order. */
  readonly tables: boolean;
  /** Reservations and Waitlist tabs and routes (only with `tables`). */
  readonly reservations: boolean;
  /** QR generate / view (only with `tables`). */
  readonly qr: boolean;
}

/** From `enabledFeatures` only; the business type sets defaults at setup. An empty list means none. */
export function dineInCapabilities(enabledFeatures: readonly string[] | null | undefined): DineInCapabilities {
  const on = new Set(enabledFeatures ?? []);
  const tables = on.has('tables');
  return {
    tables,
    reservations: tables && on.has('reservations'),
    qr: tables && on.has('qr-ordering'),
  };
}

// ── Floor plan ─────────────────────────────────────────────────────────

/** The logical canvas table positions live in (centres, in canvas units). */
export const TABLE_CANVAS = { width: 1200, height: 800, step: 20, margin: 50 } as const;

/** The section shown for tables without `position.section`. */
export const DEFAULT_SECTION = 'Floor';

/** Footprint of a table in canvas units, from its shape and capacity band (brief §4.2). */
export function tableFootprint(shape: string, capacity: number): { width: number; height: number } {
  const c = Math.max(1, capacity);
  const s = shape as TableShape;
  if (s === 'rectangle' || s === 'oval') {
    if (c <= 4) return { width: 140, height: 90 };
    if (c <= 6) return { width: 180, height: 90 };
    if (c <= 8) return { width: 220, height: 100 };
    return { width: 260, height: 110 };
  }
  const side = c <= 2 ? 80 : c <= 4 ? 100 : c <= 6 ? 120 : 140;
  return { width: side, height: side };
}

/** Size label from capacity (TBL-FR-06). */
export function tableSizeLabel(capacity: number): 'Small' | 'Medium' | 'Large' {
  return capacity <= 4 ? 'Small' : capacity <= 6 ? 'Medium' : 'Large';
}

/** Snap to the grid and keep a table's centre inside the canvas. */
export function clampToCanvas(x: number, y: number): { x: number; y: number } {
  const { width, height, step, margin } = TABLE_CANVAS;
  const snap = (v: number) => Math.round(v / step) * step;
  return {
    x: Math.min(width - margin, Math.max(margin, snap(x))),
    y: Math.min(height - margin, Math.max(margin, snap(y))),
  };
}

// ── Thresholds and limits ──────────────────────────────────────────────

export const TABLE_THRESHOLDS = {
  /** Turn time when a table has no `settings.defaultTurnoverTime` (the reservation default). */
  turnDefaultMin: 90,
  /** A pending / confirmed booking this far past its time reads Late. */
  lateAfterMin: 15,
  /** The waited time warns this close to the quote. */
  quoteWarnMin: 5,
  /** A notified party warns after this long. */
  notifiedWarnMin: 10,
  /** Default reservation length (the API's DEFAULT_DURATION). */
  reservationDurationMin: 90,
} as const;

/** Q56 / BE-TBL-04. */
export const TABLE_LIMITS = {
  capacityMin: 1,
  capacityMax: 50,
  partyMin: 1,
  partyMax: 50,
  notesMax: 500,
  durationMin: 15,
  durationMax: 480,
} as const;

export const TABLES_POLL = {
  floor: 30_000,
  waitlist: 15_000,
  reservations: 60_000,
} as const;

export const RESERVATION_DURATIONS = [60, 90, 120, 150, 180] as const;
export const TURN_TIMES = [45, 60, 75, 90, 120, 150] as const;

/** Waited-vs-quote tone (brief §6.1). */
export function waitTone(waitedMin: number, quotedMin: number | null): 'normal' | 'warning' | 'critical' {
  if (quotedMin === null) return 'normal';
  if (waitedMin > quotedMin) return 'critical';
  if (waitedMin >= quotedMin - TABLE_THRESHOLDS.quoteWarnMin) return 'warning';
  return 'normal';
}

/** Minutes a booking is late (≥ lateAfterMin), else null. */
export function lateMinutes(status: string, startsAtMs: number, nowMs: number): number | null {
  if (!isReservationUpcoming(status)) return null;
  const late = Math.floor((nowMs - startsAtMs) / 60_000);
  return late >= TABLE_THRESHOLDS.lateAfterMin ? late : null;
}

/** Next table number: the highest trailing integer + 1, keeping the prefix (TBL-FR-12). */
export function nextTableNumber(numbers: readonly string[]): string {
  let best = 0;
  let prefix = 'T';
  for (const n of numbers) {
    const m = /^(.*?)(\d+)$/.exec(n.trim());
    if (!m) continue;
    const value = Number(m[2]);
    if (value >= best) {
      best = value;
      prefix = m[1];
    }
  }
  return `${prefix}${best + 1}`;
}

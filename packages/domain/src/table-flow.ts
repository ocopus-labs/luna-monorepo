import { TABLE_STATUSES } from './statuses';
import type { ReservationStatus, TableStatus, WaitlistStatus } from './statuses';

/**
 * Reservation and waitlist state machines (PRD 05 §5.4–5.5, TBL-FR-24/35).
 * The API enforces exactly these tables (`reservation.service.ts`,
 * `waitlist.service.ts` import them), so the web app offers only the moves
 * they allow and a transition 400 is a bug, not a UX state.
 */

/** Reservation status → statuses it may move to. */
export const RESERVATION_TRANSITIONS: Readonly<
  Record<ReservationStatus, readonly ReservationStatus[]>
> = {
  pending: ['confirmed', 'seated', 'cancelled', 'no_show'],
  confirmed: ['seated', 'completed', 'cancelled', 'no_show'],
  seated: ['completed'],
  completed: [],
  cancelled: [],
  no_show: [],
};

/** The action buttons per reservation status (TBL-FR-24). */
export type ReservationAction = 'confirm' | 'seat' | 'complete' | 'cancel' | 'no_show';

const RESERVATION_ACTION_TARGET: Readonly<Record<ReservationAction, ReservationStatus>> = {
  confirm: 'confirmed',
  seat: 'seated',
  complete: 'completed',
  cancel: 'cancelled',
  no_show: 'no_show',
};

/** Statuses a booking still holds its table in (embedded on `GET /tables`). */
export const ACTIVE_RESERVATION_STATUSES: readonly ReservationStatus[] = [
  'pending',
  'confirmed',
  'seated',
];

/** Statuses that make a table `reserved` for today. */
export const HOLDING_RESERVATION_STATUSES: readonly ReservationStatus[] = ['pending', 'confirmed'];

export function canMoveReservation(from: string, to: string): boolean {
  return (RESERVATION_TRANSITIONS[from as ReservationStatus] ?? []).includes(
    to as ReservationStatus,
  );
}

/** The actions offered for a reservation in `status`, in display order. */
export function reservationActions(status: string): ReservationAction[] {
  return (Object.keys(RESERVATION_ACTION_TARGET) as ReservationAction[]).filter((action) =>
    canMoveReservation(status, RESERVATION_ACTION_TARGET[action]),
  );
}

/** The status a reservation action moves to. */
export function reservationActionTarget(action: ReservationAction): ReservationStatus {
  return RESERVATION_ACTION_TARGET[action];
}

/** Waitlist entry status → statuses it may move to. */
export const WAITLIST_TRANSITIONS: Readonly<Record<WaitlistStatus, readonly WaitlistStatus[]>> = {
  waiting: ['notified', 'seated', 'cancelled', 'no_show'],
  notified: ['seated', 'cancelled', 'no_show'],
  seated: [],
  cancelled: [],
  no_show: [],
};

/** Entries still in the queue. */
export const ACTIVE_WAITLIST_STATUSES: readonly WaitlistStatus[] = ['waiting', 'notified'];

export type WaitlistAction = 'notify' | 'seat' | 'cancel' | 'no_show';

const WAITLIST_ACTION_TARGET: Readonly<Record<WaitlistAction, WaitlistStatus>> = {
  notify: 'notified',
  seat: 'seated',
  cancel: 'cancelled',
  no_show: 'no_show',
};

export function canMoveWaitlistEntry(from: string, to: string): boolean {
  return (WAITLIST_TRANSITIONS[from as WaitlistStatus] ?? []).includes(to as WaitlistStatus);
}

/** The actions offered for a waitlist entry in `status` (TBL-FR-35). */
export function waitlistActions(status: string): WaitlistAction[] {
  return (Object.keys(WAITLIST_ACTION_TARGET) as WaitlistAction[]).filter((action) =>
    canMoveWaitlistEntry(status, WAITLIST_ACTION_TARGET[action]),
  );
}

/**
 * Table statuses a party may be seated at. A booked party may take its
 * `reserved` table; a walk-in from the waitlist only an `available` one
 * (TBL-FR-26, TBL-FR-36).
 */
export const SEATABLE_TABLE_STATUSES = {
  reservation: [TABLE_STATUSES.AVAILABLE, TABLE_STATUSES.RESERVED],
  waitlist: [TABLE_STATUSES.AVAILABLE],
} as const satisfies Record<string, readonly TableStatus[]>;

/** Table size label from capacity (TBL-FR-06). */
export function tableSizeLabel(capacity: number): 'Small' | 'Medium' | 'Large' {
  if (capacity <= 4) return 'Small';
  if (capacity <= 6) return 'Medium';
  return 'Large';
}

/** Limits shared by the DTOs and the web forms (Q56, BE-TBL-04). */
export const TABLE_LIMITS = {
  capacityMin: 1,
  capacityMax: 50,
  partySizeMin: 1,
  partySizeMax: 50,
  notesMax: 500,
} as const;

/** Table events on the `/orders` business room (BE-TBL-03). */
export const TABLE_UPDATED_SOCKET_EVENT = 'table:updated';

/** Why a table changed; carried on `table:updated`. */
export type TableUpdateReason =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'status'
  | 'session_started'
  | 'session_ended'
  | 'order_attached'
  | 'reservation'
  | 'maintenance'
  | 'qr';

/** Payload of `table:updated`. `status` is null when the table was deleted. */
export interface TableUpdatedPayload {
  tableId: string;
  status: TableStatus | null;
  reason: TableUpdateReason;
}

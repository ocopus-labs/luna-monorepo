import type { PosTable } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';

/**
 * The Captain floor (NAT-04, native-apps-brief §2.1): the waiter's
 * table-first entry on a phone. Pure presentation over the till's table
 * list (`GET …/tables`), so it is unit-tested.
 */

export type FloorStatus = 'free' | 'occupied' | 'reserved' | 'unavailable';

/** How a table reads on the floor. A reserved table with no order is still "reserved". */
export function floorStatus(t: PosTable): FloorStatus {
  if (t.status === 'available') return 'free';
  if (t.session) return 'occupied';
  if (t.status === 'reserved') return 'reserved';
  if (t.status === 'occupied') return 'occupied';
  return 'unavailable';
}

/** Whole minutes seated, or null without a start time. */
export function minutesSeated(t: PosTable, now: number): number | null {
  const at = t.session?.startedAt ? Date.parse(t.session.startedAt) : NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((now - at) / 60_000)) : null;
}

/** `42 min`, `1 h 5 min`. */
export function elapsedLabel(minutes: number | null): string | null {
  if (minutes === null) return null;
  return minutes >= 60
    ? m.captain_elapsed_h_min({ hours: Math.floor(minutes / 60), minutes: minutes % 60 })
    : m.captain_elapsed_min({ minutes });
}

/** Section names in first-seen order; `''` stands for tables with none. */
export function floorSections(tables: readonly PosTable[]): string[] {
  return [...new Set(tables.map((t) => t.section ?? ''))];
}

/** What tapping a table does on the Captain floor. */
export type FloorAction =
  /** A free table: start an order for it on the till. */
  | { kind: 'order'; tableId: string }
  /** A table with an open order: offer a round or the order. */
  | { kind: 'open'; table: PosTable }
  /** Seated or booked with no order yet: start one (the till seats it). */
  | { kind: 'start'; table: PosTable }
  | { kind: 'none' };

export function floorAction(t: PosTable): FloorAction {
  const status = floorStatus(t);
  if (status === 'free') return { kind: 'order', tableId: t.id };
  if (t.session) return { kind: 'open', table: t };
  if (status === 'unavailable') return { kind: 'none' };
  return { kind: 'start', table: t };
}

/** The till URL for one table, coming back to the floor after the send. */
export function tillForTable(tenant: string, tableId: string): string {
  return `${tenant}/pos?table=${encodeURIComponent(tableId)}&from=captain`;
}

/** The till URL for a later round on an open order. */
export function tillForRound(tenant: string, orderId: string): string {
  return `${tenant}/pos?addTo=${encodeURIComponent(orderId)}&from=captain`;
}

import { describe, expect, it } from 'vitest';
import {
  reservationActionTarget,
  RESERVATION_ACTIONS,
  RESERVATION_STATUSES,
  RESERVATION_STATUS_META,
  TABLE_CANVAS,
  TABLE_STATUSES,
  TABLE_STATUS_META,
  WAITLIST_ACTIONS,
  WAITLIST_STATUSES,
  WAITLIST_STATUS_META,
  clampToCanvas,
  dineInCapabilities,
  lateMinutes,
  nextTableNumber,
  primaryReservationAction,
  reservationActions,
  tableActions,
  tableFootprint,
  tableSizeLabel,
  waitTone,
  waitlistActions,
} from '../src';

describe('status meta', () => {
  it('labels every status', () => {
    for (const s of Object.values(TABLE_STATUSES)) expect(TABLE_STATUS_META[s].label).toBeTruthy();
    for (const s of RESERVATION_STATUSES) expect(RESERVATION_STATUS_META[s].label).toBeTruthy();
    for (const s of WAITLIST_STATUSES) expect(WAITLIST_STATUS_META[s].label).toBeTruthy();
  });
});

describe('reservation actions (TBL-FR-24)', () => {
  it('offers exactly the PRD actions per status', () => {
    expect(RESERVATION_ACTIONS.pending).toEqual(['confirm', 'seat', 'cancel', 'no_show']);
    expect(RESERVATION_ACTIONS.confirmed).toEqual(['seat', 'complete', 'cancel', 'no_show']);
    expect(RESERVATION_ACTIONS.seated).toEqual(['complete']);
    for (const s of ['completed', 'cancelled', 'no_show'] as const) expect(RESERVATION_ACTIONS[s]).toEqual([]);
    expect(reservationActions('nonsense')).toEqual([]);
  });
  it('covers every status and targets a real status', () => {
    for (const s of RESERVATION_STATUSES) expect(RESERVATION_ACTIONS[s]).toBeDefined();
    for (const a of ['confirm', 'seat', 'complete', 'cancel', 'no_show'] as const) {
      expect(RESERVATION_STATUSES).toContain(reservationActionTarget(a));
    }
  });
  it('picks one verb per row, always one the status allows', () => {
    expect(primaryReservationAction('pending')).toBe('confirm');
    expect(primaryReservationAction('confirmed')).toBe('seat');
    expect(primaryReservationAction('seated')).toBe('complete');
    expect(primaryReservationAction('completed')).toBeNull();
    for (const s of RESERVATION_STATUSES) {
      const verb = primaryReservationAction(s);
      if (verb) expect(reservationActions(s)).toContain(verb);
    }
  });
});

describe('waitlist actions (TBL-FR-35)', () => {
  it('matches the PRD', () => {
    expect(WAITLIST_ACTIONS.waiting).toEqual(['notify', 'seat', 'cancel', 'no_show']);
    expect(WAITLIST_ACTIONS.notified).toEqual(['seat', 'cancel', 'no_show']);
    expect(waitlistActions('seated')).toEqual([]);
  });
});

describe('table actions (TBL-FR-07)', () => {
  it('per status', () => {
    expect(tableActions({ status: 'available', hasOrder: false })).toEqual(['start_order', 'seat_walk_in']);
    expect(tableActions({ status: 'occupied', hasOrder: true })).toContain('take_payment');
    expect(tableActions({ status: 'occupied', hasOrder: false })).toEqual(['start_order', 'end_session']);
    expect(tableActions({ status: 'reserved', hasOrder: false })).toEqual(['seat_party']);
    expect(tableActions({ status: 'out_of_service', hasOrder: false })).toEqual(['set_available']);
  });
});

describe('dine-in capabilities (TBL-FR-01)', () => {
  it('follows enabled features only', () => {
    expect(dineInCapabilities([])).toEqual({ tables: false, reservations: false, qr: false });
    expect(dineInCapabilities(null)).toEqual({ tables: false, reservations: false, qr: false });
    expect(dineInCapabilities(['reservations', 'qr-ordering'])).toEqual({ tables: false, reservations: false, qr: false });
    expect(dineInCapabilities(['tables'])).toEqual({ tables: true, reservations: false, qr: false });
    expect(dineInCapabilities(['tables', 'reservations', 'qr-ordering'])).toEqual({ tables: true, reservations: true, qr: true });
  });
});

describe('floor geometry', () => {
  it('sizes by shape and capacity band', () => {
    expect(tableFootprint('square', 2)).toEqual({ width: 80, height: 80 });
    expect(tableFootprint('round', 4)).toEqual({ width: 100, height: 100 });
    expect(tableFootprint('rectangle', 8)).toEqual({ width: 220, height: 100 });
    expect(tableFootprint('oval', 12).width).toBe(260);
    expect(tableSizeLabel(4)).toBe('Small');
    expect(tableSizeLabel(6)).toBe('Medium');
    expect(tableSizeLabel(7)).toBe('Large');
  });
  it('snaps and clamps', () => {
    expect(clampToCanvas(109, 91)).toEqual({ x: 100, y: 100 });
    expect(clampToCanvas(-30, 5000)).toEqual({ x: TABLE_CANVAS.margin, y: TABLE_CANVAS.height - TABLE_CANVAS.margin });
  });
});

describe('thresholds', () => {
  it('wait tone against the quote', () => {
    expect(waitTone(10, null)).toBe('normal');
    expect(waitTone(5, 15)).toBe('normal');
    expect(waitTone(10, 15)).toBe('warning');
    expect(waitTone(16, 15)).toBe('critical');
  });
  it('late after 15 minutes, only for upcoming bookings', () => {
    const start = Date.parse('2026-10-07T13:30:00Z');
    expect(lateMinutes('confirmed', start, start + 14 * 60_000)).toBeNull();
    expect(lateMinutes('confirmed', start, start + 16 * 60_000)).toBe(16);
    expect(lateMinutes('seated', start, start + 60 * 60_000)).toBeNull();
  });
  it('next table number keeps the prefix', () => {
    expect(nextTableNumber(['T-1', 'T-2', 'T-4'])).toBe('T-5');
    expect(nextTableNumber(['T1', 'T12', 'P3'])).toBe('T13');
    expect(nextTableNumber([])).toBe('T1');
  });
});

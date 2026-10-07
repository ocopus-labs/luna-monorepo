import { describe, expect, it } from 'vitest';
import {
  RESERVATION_STATUSES,
  RESERVATION_TRANSITIONS,
  SEATABLE_TABLE_STATUSES,
  WAITLIST_STATUSES,
  WAITLIST_TRANSITIONS,
  canMoveReservation,
  canMoveWaitlistEntry,
  reservationActionTarget,
  reservationActions,
  tableSizeLabel,
  waitlistActions,
} from '../src';

describe('reservation state machine (PRD 05 TBL-FR-24)', () => {
  it('has a row for every status and targets only known statuses', () => {
    expect(Object.keys(RESERVATION_TRANSITIONS).sort()).toEqual([...RESERVATION_STATUSES].sort());
    for (const targets of Object.values(RESERVATION_TRANSITIONS)) {
      for (const t of targets) expect(RESERVATION_STATUSES).toContain(t);
    }
  });

  it('offers exactly the PRD actions', () => {
    expect(reservationActions('pending')).toEqual(['confirm', 'seat', 'cancel', 'no_show']);
    expect(reservationActions('confirmed')).toEqual(['seat', 'complete', 'cancel', 'no_show']);
    expect(reservationActions('seated')).toEqual(['complete']);
    expect(reservationActions('completed')).toEqual([]);
    expect(reservationActions('cancelled')).toEqual([]);
    expect(reservationActions('no_show')).toEqual([]);
  });

  it('maps actions to statuses and refuses unknown moves', () => {
    expect(reservationActionTarget('no_show')).toBe('no_show');
    expect(canMoveReservation('completed', 'no_show')).toBe(false);
    expect(canMoveReservation('bogus', 'confirmed')).toBe(false);
  });
});

describe('waitlist state machine (TBL-FR-35)', () => {
  it('has a row for every status', () => {
    expect(Object.keys(WAITLIST_TRANSITIONS).sort()).toEqual([...WAITLIST_STATUSES].sort());
  });
  it('offers the PRD actions', () => {
    expect(waitlistActions('waiting')).toEqual(['notify', 'seat', 'cancel', 'no_show']);
    expect(waitlistActions('notified')).toEqual(['seat', 'cancel', 'no_show']);
    expect(canMoveWaitlistEntry('seated', 'cancelled')).toBe(false);
  });
});

describe('table helpers', () => {
  it('seats a booking at available or reserved, a walk-in only at available', () => {
    expect(SEATABLE_TABLE_STATUSES.reservation).toEqual(['available', 'reserved']);
    expect(SEATABLE_TABLE_STATUSES.waitlist).toEqual(['available']);
  });
  it('labels sizes from capacity (TBL-FR-06)', () => {
    expect(tableSizeLabel(4)).toBe('Small');
    expect(tableSizeLabel(6)).toBe('Medium');
    expect(tableSizeLabel(7)).toBe('Large');
  });
});

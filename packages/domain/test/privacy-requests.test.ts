import { describe, expect, it } from 'vitest';
import {
  DSR_ALERT_FRACTION,
  DSR_DEADLINE_DAYS,
  dsrAlertAt,
  dsrClock,
  dsrDueAt,
  dsrReference,
} from '../src/privacy-requests';

describe('data-subject request clocks (compliance PR-4)', () => {
  const received = '2027-01-01T00:00:00.000Z';

  it('gives DPDP 90 days and GDPR 30 days from receipt', () => {
    expect(DSR_DEADLINE_DAYS).toEqual({ dpdp: 90, gdpr: 30 });
    expect(dsrDueAt(received, 'dpdp').toISOString()).toBe('2027-04-01T00:00:00.000Z');
    expect(dsrDueAt(received, 'gdpr').toISOString()).toBe('2027-01-31T00:00:00.000Z');
    // An unknown regime falls back to the longer DPDP window, never shorter.
    expect(dsrDueAt(received, 'other').toISOString()).toBe('2027-04-01T00:00:00.000Z');
  });

  it('alerts at 75 % of the window', () => {
    expect(DSR_ALERT_FRACTION).toBe(0.75);
    const due = dsrDueAt(received, 'gdpr');
    expect(dsrAlertAt(received, due).toISOString()).toBe('2027-01-23T12:00:00.000Z');
  });

  it('runs on track, then alert, then overdue', () => {
    const r = {
      status: 'open',
      receivedAt: received,
      dueAt: dsrDueAt(received, 'gdpr'),
    };
    const on = dsrClock(r, new Date('2027-01-10T00:00:00.000Z'));
    expect(on.state).toBe('on_track');
    expect(on.daysRemaining).toBe(21);
    expect(dsrClock(r, new Date('2027-01-24T00:00:00.000Z')).state).toBe('alert');
    const late = dsrClock(r, new Date('2027-02-02T00:00:00.000Z'));
    expect(late.state).toBe('overdue');
    expect(late.daysRemaining).toBeLessThan(0);
  });

  it("doesn't run before the email check or after closing", () => {
    expect(
      dsrClock({
        status: 'pending_verification',
        receivedAt: received,
        dueAt: null,
      }).state,
    ).toBe('not_started');
    const closed = dsrClock({
      status: 'completed',
      receivedAt: received,
      dueAt: received,
    });
    expect(closed.state).toBe('closed');
    expect(closed.daysRemaining).toBeNull();
  });

  it('quotes a DSR reference from the IST date and the id', () => {
    expect(dsrReference(new Date('2027-01-01T20:00:00.000Z'), 'abcd-1234-ef56')).toBe(
      'DSR-20270102-EF56',
    );
  });
});

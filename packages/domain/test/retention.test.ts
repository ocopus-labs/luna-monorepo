import { describe, expect, it } from 'vitest';
import {
  ASSISTANT_RETENTION,
  RETENTION,
  RETENTION_PENDING_LEGAL,
  RETENTION_POLICY,
  RETENTION_SWEEPS,
  SUBPROCESSORS,
  PRIVACY_INTAKE_CLOSED_DAYS,
  PRIVACY_INTAKE_UNVERIFIED_HOURS,
  privacySettingsOf,
  retentionTerm,
} from '../src';

describe('retention policy (compliance PR-3)', () => {
  it('formats terms in days and whole years', () => {
    expect(retentionTerm(1)).toBe('1 day');
    expect(retentionTerm(90)).toBe('90 days');
    expect(retentionTerm(365)).toBe('1 year');
    expect(retentionTerm(1095)).toBe('3 years');
    expect(retentionTerm(400)).toBe('400 days');
  });

  it('lists the privacy-request intake terms the intake purge runs on', () => {
    const row = RETENTION_POLICY.find((r) => r.id === 'privacy-requests');
    expect(row?.enforcedBy).toEqual({ kind: 'job', job: 'privacy-requests:intake-retention' });
    expect(PRIVACY_INTAKE_UNVERIFIED_HOURS).toBe(RETENTION.privacyIntakeUnverifiedHours);
    expect(PRIVACY_INTAKE_CLOSED_DAYS).toBe(RETENTION.privacyIntakeClosedDays);
    expect(row?.rule).toContain('48 hours');
    expect(row?.rule).toContain('1 year after the request is closed');
  });

  it('has unique ids and renderable rows', () => {
    const ids = RETENTION_POLICY.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of RETENTION_POLICY) {
      expect(r.data.length, r.id).toBeGreaterThan(3);
      expect(r.rule.length, r.id).toBeGreaterThan(3);
    }
  });

  it('maps every sweep to exactly one row, and every sweep row to a known sweep', () => {
    const swept = RETENTION_POLICY.flatMap((r) => (r.enforcedBy.kind === 'sweep' ? [r.enforcedBy.sweep] : []));
    expect([...swept].sort()).toEqual([...RETENTION_SWEEPS].sort());
  });

  it('builds each rule from the numbers (editing a number edits the page)', () => {
    const rule = (id: string) => RETENTION_POLICY.find((r) => r.id === id)!.rule;
    expect(rule('staff-sessions')).toContain(retentionTerm(RETENTION.staffSessionDays));
    expect(rule('notification-logs')).toContain(retentionTerm(RETENTION.notificationLogDays));
    expect(rule('booking-contacts')).toContain(retentionTerm(RETENTION.bookingContactDays));
    expect(rule('order-guest-contacts')).toContain('3 years');
    expect(rule('order-guest-contacts')).toContain('8 years');
    expect(rule('order-guest-contacts')).toContain('₹50,000');
    expect(rule('audit-logs')).toContain('1 year');
    expect(rule('audit-logs')).toContain('2 years');
    expect(rule('inactive-guests')).toContain(`${RETENTION.inactiveGuest.noticeHours} hours`);
    expect(rule('assistant')).toContain(`${ASSISTANT_RETENTION.inactiveDays} days`);
  });

  it('names a listed sub-processor and its setting for every processor-enforced row (PostHog plan PR 1)', () => {
    const ids = new Set(SUBPROCESSORS.map((s) => s.id));
    const rows = RETENTION_POLICY.filter((r) => r.enforcedBy.kind === 'processor');
    expect(rows.map((r) => r.id).sort()).toEqual(['product-analytics', 'session-recordings']);
    for (const r of rows) {
      if (r.enforcedBy.kind !== 'processor') continue;
      expect(ids.has(r.enforcedBy.processor), r.id).toBe(true);
      expect(r.enforcedBy.setting.length, r.id).toBeGreaterThan(5);
    }
    const rule = (id: string) => RETENTION_POLICY.find((r) => r.id === id)!.rule;
    expect(rule('product-analytics')).toContain(retentionTerm(RETENTION.productAnalyticsEventDays));
    expect(rule('session-recordings')).toContain(retentionTerm(RETENTION.sessionRecordingDays));
  });

  it('keeps audit logs at least the DPDP Rule 8(3) year and purges no earlier', () => {
    expect(RETENTION.auditMinDays).toBeGreaterThanOrEqual(365);
    expect(RETENTION.auditPurgeDays).toBeGreaterThanOrEqual(RETENTION.auditMinDays);
  });

  it('keeps invoice fields longer than guest contact copies', () => {
    expect(RETENTION.invoiceFieldYears * 365).toBeGreaterThan(RETENTION.orderGuestContactDays);
  });

  it('flags the values that still need legal confirmation', () => {
    expect(RETENTION_PENDING_LEGAL.map((r) => r.id).sort()).toEqual(
      ['business-closing', 'guest-reviews', 'order-guest-contacts', 'platform-invoices', 'product-analytics', 'session-recordings'].sort(),
    );
  });

  it('defaults inactive-guest erasure to off and accepts only the allowed years', () => {
    expect(RETENTION.inactiveGuest.defaultYears).toBeNull();
    expect(privacySettingsOf({}).inactiveGuestEraseYears).toBeNull();
    expect(privacySettingsOf({ privacy: { inactiveGuestEraseYears: 3 } }).inactiveGuestEraseYears).toBe(3);
    expect(privacySettingsOf({ privacy: { inactiveGuestEraseYears: 4 } }).inactiveGuestEraseYears).toBeNull();
    expect(privacySettingsOf({ privacy: { inactiveGuestEraseYears: '3' } }).inactiveGuestEraseYears).toBeNull();
  });
});

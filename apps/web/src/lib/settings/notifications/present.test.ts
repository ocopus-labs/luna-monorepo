import { describe, expect, it } from 'vitest';
import {
  clockLabel,
  isQuarterHour,
  recipientNote,
  recipientStatus,
  roleLabel,
  whatsappSegments,
  withDefaultCountryCode,
} from './present';

const base = {
  status: 'active' as const,
  channel: 'whatsapp' as const,
  roleAllowed: true,
  role: 'manager',
  lastDelivery: null,
};

describe('daily summary presentation', () => {
  it('says each recipient state in words', () => {
    expect(recipientStatus(base)).toEqual({ label: 'Active', tone: 'success' });
    expect(recipientStatus({ ...base, status: 'pending' }).label).toBe('Waiting for code');
    expect(recipientStatus({ ...base, status: 'stopped' }).label).toBe('Stopped');
    expect(
      recipientStatus({ ...base, lastDelivery: { status: 'failed', reason: 'email' } }).label,
    ).toBe('Failed last time');
    expect(
      recipientStatus({ ...base, lastDelivery: { status: 'sent', reason: 'whatsapp:transient' } })
        .label,
    ).toBe('Sent by email last time');
  });

  it('explains a demoted member: nothing is sent', () => {
    const r = { ...base, roleAllowed: false, role: 'staff' };
    expect(recipientStatus(r).label).toBe('Skipped: role');
    expect(recipientNote(r, true)).toContain('Now staff, so nothing is sent');
    expect(recipientNote({ ...r, role: null }, true)).toContain('no longer a member');
  });

  it('notes WhatsApp recipients on a plan without WhatsApp', () => {
    expect(recipientNote(base, false)).toContain('account email');
    expect(recipientNote(base, true)).toBeNull();
  });

  it('defaults to +91 like the server', () => {
    expect(withDefaultCountryCode('98765 43210')).toBe('+91 9876543210');
    expect(withDefaultCountryCode('09876543210')).toBe('+91 9876543210');
    expect(withDefaultCountryCode('+44 7700 900123')).toBe('+44 7700 900123');
  });

  it('formats times and checks quarter hours', () => {
    expect(clockLabel('09:00')).toBe('9:00 am');
    expect(clockLabel('00:15')).toBe('12:15 am');
    expect(clockLabel('13:45')).toBe('1:45 pm');
    expect(isQuarterHour('09:15')).toBe(true);
    expect(isQuarterHour('09:10')).toBe(false);
  });

  it('renders WhatsApp bold', () => {
    expect(whatsappSegments('Daily summary for *Apla Adda*, Sat')).toEqual([
      { text: 'Daily summary for ', bold: false },
      { text: 'Apla Adda', bold: true },
      { text: ', Sat', bold: false },
    ]);
  });

  it('labels roles shortly', () => {
    expect(roleLabel('restaurant_owner')).toBe('Owner');
    expect(roleLabel(null)).toBe('No longer a member');
  });
});

import { describe, expect, it } from 'vitest';
import { AUDIT_CHAIN_BREAKS, clockDistance } from '../src/admin/incidents';

describe('incident clock distance (compliance PR-6)', () => {
  const now = Date.parse('2026-10-17T06:00:00.000Z');

  it('counts down in hours and minutes', () => {
    expect(clockDistance('2026-10-17T08:05:00.000Z', now)).toEqual({
      text: '2 h 05 m left',
      overdue: false,
    });
    expect(clockDistance('2026-10-17T06:40:00.000Z', now).text).toBe('40 m left');
  });

  it('shows days for the 72-hour report', () => {
    expect(clockDistance('2026-10-20T06:00:00.000Z', now).text).toBe('3 d 0 h left');
  });

  it('says overdue past the deadline', () => {
    expect(clockDistance('2026-10-17T05:20:00.000Z', now)).toEqual({
      text: '40 m overdue',
      overdue: true,
    });
  });

  it('explains every break the verifier reports', () => {
    for (const r of [
      'hash_mismatch',
      'prev_hash_mismatch',
      'sequence_gap',
      'partial_seal',
      'head_mismatch',
    ]) {
      expect(AUDIT_CHAIN_BREAKS[r]).toBeTruthy();
    }
  });
});

import { describe, expect, it } from 'vitest';
import { relockApplies, relockMinutesFrom, shouldRelock, unlockProblem } from './owner-lock';

describe('Owner home re-lock (NAT-08)', () => {
  it('applies only to a personal phone in the app', () => {
    expect(relockApplies({ inApp: true, shared: false })).toBe(true);
    expect(relockApplies({ inApp: true, shared: true })).toBe(false);
    expect(relockApplies({ inApp: false, shared: false })).toBe(false);
  });

  it('locks after N minutes in the background, not before', () => {
    const t = 1_000_000;
    expect(shouldRelock(t, t + 5 * 60_000, 5)).toBe(true);
    expect(shouldRelock(t, t + 5 * 60_000 - 1, 5)).toBe(false);
    expect(shouldRelock(t, t + 60_000, 1)).toBe(true);
    expect(shouldRelock(null, t, 5)).toBe(false);
  });

  it('reads the preference, falling back to five minutes', () => {
    expect(relockMinutesFrom(15)).toBe(15);
    expect(relockMinutesFrom(7)).toBe(5);
    expect(relockMinutesFrom('15')).toBe(5);
    expect(relockMinutesFrom(null)).toBe(5);
  });

  it('says nothing for a cancel, and how to fix a phone with no lock', () => {
    expect(unlockProblem('BIOMETRIC_CANCELLED')).toBeNull();
    expect(unlockProblem('BIOMETRIC_UNAVAILABLE')).toMatch(/screen lock/);
    expect(unlockProblem('BIOMETRIC_FAILED')).toMatch(/Try again/);
  });
});

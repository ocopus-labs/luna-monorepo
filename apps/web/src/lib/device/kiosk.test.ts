import { describe, expect, it } from 'vitest';
import { isKioskMode, kioskPlan, lockSummary, shouldStartLock } from './kiosk';

describe('kiosk modes (NAT-06)', () => {
  it('kitchen screens and counters are kiosks; waiter phones and personal phones are not', () => {
    expect(isKioskMode('kitchen')).toBe(true);
    expect(isKioskMode('counter')).toBe(true);
    expect(isKioskMode('captain')).toBe(false);
    expect(isKioskMode(null)).toBe(false);
  });
});

describe('kioskPlan', () => {
  it('a kitchen screen keeps awake and locks by default; a counter keeps awake only', () => {
    expect(kioskPlan({ deviceId: 'd1', mode: 'kitchen' }, null)).toEqual({
      keepAwake: true,
      lock: true,
    });
    expect(kioskPlan({ deviceId: 'd1', mode: 'counter' }, null)).toEqual({
      keepAwake: true,
      lock: false,
    });
  });

  it('a waiter phone or an unpaired install gets nothing, whatever was stored', () => {
    const on = { deviceId: 'd1', enabled: true };
    expect(kioskPlan({ deviceId: 'd1', mode: 'captain' }, on)).toEqual({
      keepAwake: false,
      lock: false,
    });
    expect(kioskPlan(null, on)).toEqual({ keepAwake: false, lock: false });
  });

  it('the stored choice wins, but only for the device it was made on', () => {
    expect(
      kioskPlan({ deviceId: 'd1', mode: 'kitchen' }, { deviceId: 'd1', enabled: false }).lock,
    ).toBe(false);
    expect(
      kioskPlan({ deviceId: 'd1', mode: 'counter' }, { deviceId: 'd1', enabled: true }).lock,
    ).toBe(true);
    // Re-paired: the old device's choice doesn't carry over.
    expect(
      kioskPlan({ deviceId: 'd2', mode: 'kitchen' }, { deviceId: 'd1', enabled: false }).lock,
    ).toBe(true);
  });
});

describe('shouldStartLock', () => {
  const lock = { keepAwake: true, lock: true };

  it('asks an ordinary device once per launch, re-locks a device owner every time', () => {
    const base = { plan: lock, mode: 'none' as const };
    expect(shouldStartLock({ ...base, deviceOwner: false, askedThisLaunch: false })).toBe(true);
    expect(shouldStartLock({ ...base, deviceOwner: false, askedThisLaunch: true })).toBe(false);
    expect(shouldStartLock({ ...base, deviceOwner: true, askedThisLaunch: true })).toBe(true);
  });

  it('does nothing when already pinned or when the plan has no lock', () => {
    expect(
      shouldStartLock({ plan: lock, mode: 'pinned', deviceOwner: false, askedThisLaunch: false }),
    ).toBe(false);
    expect(
      shouldStartLock({
        plan: { keepAwake: true, lock: false },
        mode: 'none',
        deviceOwner: true,
        askedThisLaunch: false,
      }),
    ).toBe(false);
  });
});

describe('lockSummary', () => {
  it('says what the lock is and how strong', () => {
    expect(lockSummary('locked', true).title).toBe('Locked to the app');
    expect(lockSummary('pinned', false).body).toMatch(/unpin gesture/);
    expect(lockSummary('none', false).body).toMatch(/confirm/);
    expect(lockSummary('none', true).body).not.toMatch(/confirm/);
  });

  it('describes the desktop kiosk without Android terms', () => {
    expect(lockSummary('locked', true, true).body).toMatch(/Full screen/);
    expect(lockSummary('locked', true, true).body).not.toMatch(/Home|Recents|Android/);
    expect(lockSummary('none', true, true).title).toBe('Not locked');
  });
});

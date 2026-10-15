import { describe, expect, it } from 'vitest';
import {
  OFFLINE_CLOCK_TOLERANCE_MS,
  advanceOfflineClock,
  observeServerTime,
  offlineClockNow,
  offlinePinProblem,
  parseOfflineClock,
} from '../src/offline-clock';

const H = 3_600_000;
const T0 = Date.UTC(2026, 9, 15, 9, 0, 0);

describe('offline PIN shape', () => {
  it('takes exactly 6 digits that are not a repeat or a run', () => {
    expect(offlinePinProblem('482915')).toBeNull();
    expect(offlinePinProblem('48291')).toBe('length');
    expect(offlinePinProblem('4829150')).toBe('length');
    expect(offlinePinProblem('48a915')).toBe('length');
    expect(offlinePinProblem('111111')).toBe('weak');
    expect(offlinePinProblem('123456')).toBe('weak');
    expect(offlinePinProblem('654321')).toBe('weak');
    expect(offlinePinProblem('890123')).toBe('weak');
  });
});

describe('clock high-water mark', () => {
  it('follows the device clock forward', () => {
    let s = advanceOfflineClock(null, T0);
    s = advanceOfflineClock(s, T0 + H);
    expect(s).toEqual({ v: 1, highWater: T0 + H, skewMs: 0, back: false });
    expect(offlineClockNow(s, T0 + H)).toBe(T0 + H);
  });

  it('flags a clock set back two hours, and keeps the mark', () => {
    let s = advanceOfflineClock(null, T0 + 2 * H);
    s = advanceOfflineClock(s, T0);
    expect(s.back).toBe(true);
    expect(s.highWater).toBe(T0 + 2 * H);
    // Expiry is judged against the mark, not the rewound clock.
    expect(offlineClockNow(s, T0)).toBe(T0 + 2 * H);
    // Moving forward again doesn't clear it: only a server contact does.
    s = advanceOfflineClock(s, T0 + 3 * H);
    expect(s.back).toBe(true);
  });

  it('lets small corrections through but adds up repeated ones', () => {
    let s = advanceOfflineClock(null, T0);
    const step = OFFLINE_CLOCK_TOLERANCE_MS - 60_000;
    s = advanceOfflineClock(s, T0 - step);
    expect(s.back).toBe(false);
    expect(s.highWater).toBe(T0);
    s = advanceOfflineClock(s, T0 - 2 * step);
    expect(s.back).toBe(true);
  });

  it('a server contact re-anchors the mark, measures the offset and clears back', () => {
    let s = advanceOfflineClock(null, T0 + 2 * H);
    s = advanceOfflineClock(s, T0);
    expect(s.back).toBe(true);
    // The device clock runs 10 minutes slow; the server says so.
    s = observeServerTime(s, T0 + 10 * 60_000, T0);
    expect(s).toEqual({ v: 1, highWater: T0, skewMs: 10 * 60_000, back: false });
    // A slow clock is not a clock set back.
    s = advanceOfflineClock(s, T0 + 60_000);
    expect(s.back).toBe(false);
    expect(offlineClockNow(s, T0 + 60_000)).toBe(T0 + 11 * 60_000);
  });

  it('parses only well-formed stored states', () => {
    expect(parseOfflineClock({ v: 1, highWater: T0, skewMs: 0, back: false })).not.toBeNull();
    expect(parseOfflineClock({ v: 2, highWater: T0, skewMs: 0, back: false })).toBeNull();
    expect(parseOfflineClock({ v: 1, highWater: 'x', skewMs: 0, back: false })).toBeNull();
    expect(parseOfflineClock(null)).toBeNull();
  });
});

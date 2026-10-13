import { describe, expect, it } from 'vitest';
import {
  DEVICE_ONLINE_MS,
  deviceState,
  formatCountdown,
  relativeSeen,
  secondsLeft,
  type DeviceRow,
} from '../src/devices/api';

const NOW = Date.parse('2026-10-13T10:00:00Z');
const row = (over: Partial<DeviceRow> = {}): DeviceRow =>
  ({
    id: 'd',
    name: 'Counter',
    kind: 'shared',
    mode: 'counter',
    platform: 'windows',
    appVersion: null,
    lastSeenAt: null,
    createdAt: '2026-10-01T00:00:00Z',
    registeredBy: null,
    revokedAt: null,
    revokedBy: null,
    wipeRequested: false,
    activeSessions: 0,
    signedIn: null,
    ...over,
  }) as DeviceRow;

describe('deviceState', () => {
  it('online within 5 minutes, idle after, never without a heartbeat, revoked wins', () => {
    expect(deviceState(row({ lastSeenAt: new Date(NOW - 60_000).toISOString() }), NOW)).toBe(
      'online',
    );
    expect(
      deviceState(row({ lastSeenAt: new Date(NOW - DEVICE_ONLINE_MS - 1).toISOString() }), NOW),
    ).toBe('idle');
    expect(deviceState(row(), NOW)).toBe('never');
    expect(
      deviceState(
        row({ lastSeenAt: new Date(NOW).toISOString(), revokedAt: new Date(NOW).toISOString() }),
        NOW,
      ),
    ).toBe('revoked');
  });
});

describe('relativeSeen', () => {
  it('reads like a person would say it', () => {
    expect(relativeSeen(null, NOW)).toBe('Never');
    expect(relativeSeen(new Date(NOW - 20_000).toISOString(), NOW)).toBe('Just now');
    expect(relativeSeen(new Date(NOW - 12 * 60_000).toISOString(), NOW)).toBe('12 min ago');
    expect(relativeSeen(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe('3 h ago');
    expect(relativeSeen(new Date(NOW - 30 * 3_600_000).toISOString(), NOW)).toBe('Yesterday');
    expect(relativeSeen(new Date(NOW - 4 * 86_400_000).toISOString(), NOW)).toBe('4 days ago');
  });
});

describe('pairing countdown', () => {
  it('counts down and stops at zero', () => {
    expect(secondsLeft(new Date(NOW + 545_000).toISOString(), NOW)).toBe(545);
    expect(formatCountdown(545)).toBe('9:05');
    expect(secondsLeft(new Date(NOW - 1000).toISOString(), NOW)).toBe(0);
  });
});

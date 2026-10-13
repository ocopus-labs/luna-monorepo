import { describe, expect, it } from 'vitest';
import type { DeviceRow } from '@ocopus/client-core';
import { deviceIcon, deviceSummary, revokedText, seenText, signedInText } from './present';

const NOW = Date.parse('2026-10-13T10:00:00Z');
const row = (over: Partial<DeviceRow> = {}): DeviceRow =>
  ({
    id: 'd',
    name: 'Front counter',
    kind: 'shared',
    mode: 'counter',
    platform: 'windows',
    appVersion: '1.4.2',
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

describe('devices presentation', () => {
  it('picks an icon from platform and mode', () => {
    expect(deviceIcon(row())).toBe('device-desktop');
    expect(deviceIcon(row({ platform: 'android', mode: 'captain' }))).toBe('device-phone');
    expect(deviceIcon(row({ platform: 'android', mode: 'kitchen' }))).toBe('device-tablet');
  });

  it('summarises mode, platform and version', () => {
    expect(deviceSummary(row())).toBe('Counter · Windows · v1.4.2');
    expect(deviceSummary(row({ mode: 'captain', platform: 'ios', appVersion: null }))).toBe(
      'Waiter phone · iOS',
    );
  });

  it('says whether it is online', () => {
    expect(seenText(row({ lastSeenAt: new Date(NOW - 60_000).toISOString() }), NOW)).toEqual({
      text: 'Online',
      tone: 'success',
    });
    expect(seenText(row(), NOW).text).toBe('Not connected yet');
    expect(
      seenText(row({ lastSeenAt: new Date(NOW - 3 * 3_600_000).toISOString() }), NOW).text,
    ).toBe('Seen 3 h ago');
  });

  it('names who is signed in', () => {
    expect(signedInText(row())).toBe('No one signed in');
    expect(
      signedInText(
        row({ activeSessions: 3, signedIn: { userId: 'u', name: 'Asha', lastActiveAt: '' } }),
      ),
    ).toBe('Asha and 2 more');
  });

  it('describes a removal', () => {
    expect(
      revokedText(
        row({
          revokedAt: new Date(NOW - 2 * 86_400_000).toISOString(),
          revokedBy: { id: 'u', name: 'Ravi' },
          wipeRequested: true,
        }),
        NOW,
      ),
    ).toBe('Removed 2 days ago by Ravi · data erase requested');
  });
});

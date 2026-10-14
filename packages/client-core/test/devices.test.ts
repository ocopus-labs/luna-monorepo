import { describe, expect, it, vi } from 'vitest';
import { createStaffClient } from '../src';
import {
  DEVICE_ONLINE_MS,
  approveKioskExit,
  deviceState,
  fetchPersonalDevices,
  revokePersonalDevice,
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

describe('personal devices (NAT-03)', () => {
  it('lists and removes your own phones under the account', async () => {
    const seen: string[] = [];
    const fetch = vi.fn(async (req: Request) => {
      seen.push(`${req.method} ${new URL(req.url).pathname}`);
      const body =
        req.method === 'GET'
          ? { devices: [row({ kind: 'personal', mode: null, platform: 'android' })], limit: 10 }
          : row({ kind: 'personal', revokedAt: '2026-10-13T10:00:00Z' });
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof globalThis.fetch;
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const list = await fetchPersonalDevices(client);
    expect(list.devices[0]?.platform).toBe('android');
    const gone = await revokePersonalDevice(client, 'd');
    expect(gone.revokedAt).not.toBeNull();
    expect(seen).toEqual(['GET /api/v1/account/devices', 'DELETE /api/v1/account/devices/d']);
  });
});

describe('kiosk exit (NAT-06)', () => {
  it('posts the approver and PIN to the business and returns the approver', async () => {
    const seen: { path: string; body: unknown }[] = [];
    const fetch = vi.fn(async (req: Request) => {
      seen.push({ path: `${req.method} ${new URL(req.url).pathname}`, body: await req.json() });
      return new Response(
        JSON.stringify({
          approvedAt: '2026-10-14T10:00:00Z',
          approver: { memberId: 'bu-1', name: 'Meera' },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof globalThis.fetch;
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    const out = await approveKioskExit(client, 'b1', { approverMemberId: 'bu-1', pin: '2580' });
    expect(out).toEqual({ approverName: 'Meera' });
    expect(seen).toEqual([
      {
        path: 'POST /api/v1/business/b1/manager-approvals/kiosk-exit',
        body: { approverMemberId: 'bu-1', pin: '2580' },
      },
    ]);
  });

  it('surfaces a wrong PIN as the API error code', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ code: 'MANAGER_PIN_INVALID', message: 'No' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
    ) as unknown as typeof globalThis.fetch;
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    await expect(
      approveKioskExit(client, 'b1', { approverMemberId: 'bu-1', pin: '0000' }),
    ).rejects.toMatchObject({ code: 'MANAGER_PIN_INVALID' });
  });
});

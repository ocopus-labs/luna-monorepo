import { describe, expect, it } from 'vitest';
import {
  ApiError,
  BOARD_DEVICE_HEADER,
  MAINTENANCE_MAX_PROBE_MS,
  STORAGE_KEYS,
  announcementTone,
  boardDeviceId,
  formatClockTime,
  plannedWindowLabel,
  isMaintenanceError,
  maintenanceOverrun,
  maintenanceProbeDelay,
  maintenanceReturnPath,
  maintenanceUrl,
  pickShellNotice,
  plannedMaintenance,
  type ShellAnnouncement,
  type StorageAreas,
} from '../src';

/** public-display-tracking-brief §6 (D14–D17). */

const NOW = Date.parse('2026-10-11T14:00:00.000Z');
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();

describe('maintenance probe schedule (D14)', () => {
  it('starts at 10 s and grows ×1.5 to a 60 s cap without jitter', () => {
    const mid = () => 0.5; // jitter factor 1.0
    expect([0, 1, 2, 3, 4, 5, 9].map((n) => maintenanceProbeDelay(n, mid))).toEqual([
      10_000, 15_000, 22_500, 33_750, 50_625, 60_000, 60_000,
    ]);
  });

  it('stays within ±20 % at both ends of the jitter', () => {
    for (const attempt of [0, 3, 20]) {
      const base = Math.min(10_000 * 1.5 ** attempt, MAINTENANCE_MAX_PROBE_MS);
      expect(maintenanceProbeDelay(attempt, () => 0)).toBe(Math.round(base * 0.8));
      expect(maintenanceProbeDelay(attempt, () => 0.999999)).toBeLessThanOrEqual(
        Math.round(base * 1.2),
      );
      expect(maintenanceProbeDelay(attempt, () => 0.999999)).toBeGreaterThan(base * 1.19);
    }
  });

  it('spreads many tabs across the window instead of one second', () => {
    const delays = new Set(Array.from({ length: 50 }, () => maintenanceProbeDelay(5)));
    expect(delays.size).toBeGreaterThan(10);
    for (const d of delays) {
      expect(d).toBeGreaterThanOrEqual(48_000);
      expect(d).toBeLessThanOrEqual(72_000);
    }
  });
});

describe('maintenance return path (D15, G12)', () => {
  it('keeps a same-origin path with its query', () => {
    expect(maintenanceReturnPath('/order-online/chai?type=pickup')).toBe(
      '/order-online/chai?type=pickup',
    );
    expect(maintenanceReturnPath('/order/track/abc')).toBe('/order/track/abc');
  });

  it('falls back to / (never /dashboard) for missing or unsafe values', () => {
    for (const bad of [
      null,
      undefined,
      '',
      '//evil.com',
      'https://evil.com',
      '/\\evil.com',
      '/%2F%2Fevil.com',
      '/login',
    ]) {
      expect(maintenanceReturnPath(bad)).toBe('/');
    }
  });

  it('never returns to the maintenance page itself', () => {
    expect(maintenanceReturnPath('/maintenance')).toBe('/');
    expect(maintenanceReturnPath('/maintenance/?returnTo=/x')).toBe('/');
  });

  it('builds the maintenance URL with the return path', () => {
    expect(maintenanceUrl('/order/track/abc?paid=1')).toBe(
      '/maintenance?returnTo=%2Forder%2Ftrack%2Fabc%3Fpaid%3D1',
    );
    expect(maintenanceUrl('/')).toBe('/maintenance');
    expect(maintenanceUrl('//evil.com')).toBe('/maintenance');
  });
});

describe('isMaintenanceError', () => {
  it('is a 503 with the MAINTENANCE code or the maintenance flag', () => {
    expect(
      isMaintenanceError(new ApiError({ status: 503, message: 'x', code: 'MAINTENANCE' })),
    ).toBe(true);
    expect(
      isMaintenanceError(
        new ApiError({ status: 503, message: 'x', details: { maintenance: true } }),
      ),
    ).toBe(true);
    expect(isMaintenanceError(new ApiError({ status: 503, message: 'x' }))).toBe(false);
    expect(
      isMaintenanceError(new ApiError({ status: 500, message: 'x', code: 'MAINTENANCE' })),
    ).toBe(false);
    expect(isMaintenanceError(new Error('MAINTENANCE'))).toBe(false);
  });
});

describe('maintenanceOverrun', () => {
  it('only when on and the expected end has passed', () => {
    expect(maintenanceOverrun({ on: true, until: at(-1) }, NOW)).toBe(true);
    expect(maintenanceOverrun({ on: true, until: at(5) }, NOW)).toBe(false);
    expect(maintenanceOverrun({ on: true, until: null }, NOW)).toBe(false);
    expect(maintenanceOverrun({ on: false, until: at(-1) }, NOW)).toBe(false);
    expect(maintenanceOverrun(null, NOW)).toBe(false);
  });
});

describe('plannedMaintenance (D17, BE-PUB-11)', () => {
  it('shows a start in the next 24 h while maintenance is off', () => {
    expect(plannedMaintenance({ on: false, startsAt: at(90), until: at(120) }, NOW)).toEqual({
      startsAt: at(90),
      until: at(120),
    });
  });

  it('hides it when on, past, too far ahead, or unset', () => {
    expect(plannedMaintenance({ on: true, startsAt: at(90), until: null }, NOW)).toBeNull();
    expect(plannedMaintenance({ on: false, startsAt: at(-1), until: null }, NOW)).toBeNull();
    expect(
      plannedMaintenance({ on: false, startsAt: at(24 * 60 + 1), until: null }, NOW),
    ).toBeNull();
    expect(plannedMaintenance({ on: false, startsAt: null, until: at(30) }, NOW)).toBeNull();
    expect(plannedMaintenance({ on: false, startsAt: 'soon', until: null }, NOW)).toBeNull();
  });

  it('drops an end that is not after the start', () => {
    expect(plannedMaintenance({ on: false, startsAt: at(60), until: at(30) }, NOW)).toEqual({
      startsAt: at(60),
      until: null,
    });
  });
});

describe('the shell notice slot', () => {
  const ann = (id: string, type = 'info'): ShellAnnouncement => ({
    id,
    title: `Title ${id}`,
    content: 'Body',
    type,
    isPinned: false,
    publishAt: null,
    expiresAt: null,
    createdAt: at(-60),
  });
  const planned = { startsAt: at(90), until: at(120) };

  it('planned maintenance wins over announcements', () => {
    const n = pickShellNotice({ planned, announcements: [ann('a1')], dismissed: new Set() });
    expect(n?.kind).toBe('maintenance');
  });

  it('a dismissed window gives the slot to the first live announcement', () => {
    const n = pickShellNotice({
      planned,
      announcements: [ann('a1'), ann('a2')],
      dismissed: new Set([`maintenance:${planned.startsAt}`, 'announcement:a1']),
    });
    expect(n).toMatchObject({ kind: 'announcement', key: 'announcement:a2' });
  });

  it('a new start time shows again after an older one was dismissed', () => {
    const n = pickShellNotice({
      planned,
      announcements: [],
      dismissed: new Set([`maintenance:${at(30)}`]),
    });
    expect(n?.kind).toBe('maintenance');
  });

  it('nothing to show is null', () => {
    expect(
      pickShellNotice({ planned: null, announcements: null, dismissed: new Set() }),
    ).toBeNull();
  });

  it('maps announcement types to quiet tones', () => {
    expect(['info', 'warning', 'maintenance', 'critical', 'other'].map(announcementTone)).toEqual([
      'neutral',
      'warning',
      'warning',
      'destructive',
      'neutral',
    ]);
  });
});

describe('board device id (throttle per screen)', () => {
  function memoryAreas(): StorageAreas {
    const make = () => {
      const m = new Map<string, string>();
      return {
        get length() {
          return m.size;
        },
        key: (i: number) => [...m.keys()][i] ?? null,
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
        clear: () => m.clear(),
      } as Storage;
    };
    return { local: make(), session: make() };
  }

  it('is minted once and persisted as a device key, not PII', () => {
    const areas = memoryAreas();
    let n = 0;
    const mint = () => `board-device-uuid-${++n}`;
    const first = boardDeviceId(areas, mint);
    expect(boardDeviceId(areas, mint)).toBe(first);
    expect(n).toBe(1);
    expect(STORAGE_KEYS.boardDevice).toMatchObject({
      storage: 'local',
      scope: 'device',
      pii: false,
    });
    expect(BOARD_DEVICE_HEADER).toBe('x-board-device');
  });

  it('a minted id passes the API format check', () => {
    expect(boardDeviceId(memoryAreas())).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  });
});

describe('clock copy (IST)', () => {
  // 2026-10-11T14:00Z is 7:30 pm IST.
  it('formats a 12-hour clock with optional seconds', () => {
    expect(formatClockTime(NOW + 5_000)).toBe('7:30 pm');
    expect(formatClockTime(NOW + 5_000, { seconds: true })).toBe('7:30:05 pm');
  });

  it('labels the planned window the way staff say it', () => {
    // 2:00–2:30 am IST after a 7:30 pm "now": tonight.
    const night = { startsAt: '2026-10-11T20:30:00.000Z', until: '2026-10-11T21:00:00.000Z' };
    expect(plannedWindowLabel(night, NOW)).toBe('tonight, 2:00–2:30 am IST');
    // Later the same evening.
    expect(plannedWindowLabel({ startsAt: '2026-10-11T16:30:00.000Z', until: null }, NOW)).toBe(
      'tonight, from 10:00 pm IST',
    );
    // Tomorrow morning, a range across am/pm keeps both.
    expect(
      plannedWindowLabel(
        { startsAt: '2026-10-12T05:30:00.000Z', until: '2026-10-12T07:30:00.000Z' },
        NOW,
      ),
    ).toBe('tomorrow, 11:00 am–1:00 pm IST');
    // Same day, afternoon, seen in the morning.
    const morning = Date.parse('2026-10-11T03:30:00.000Z'); // 9:00 am IST
    expect(plannedWindowLabel({ startsAt: '2026-10-11T09:30:00.000Z', until: null }, morning)).toBe(
      'today, from 3:00 pm IST',
    );
  });
});

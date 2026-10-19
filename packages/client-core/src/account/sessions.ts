import { m } from '@ocopus/i18n/messages';

/**
 * Signed-in devices (PRD 01 AUTH-FR-21). Better Auth's `list-sessions`
 * returns raw rows; this turns them into what the security page shows and
 * finds the current one by id/token from `get-session`, never by position.
 */

export interface StaffDeviceSession {
  readonly id: string;
  /** Needed for `revoke-session`. */
  readonly token: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly expiresAt: string | null;
  readonly ipAddress: string | null;
  readonly userAgent: string | null;
  readonly impersonatedBy: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const iso = (v: unknown): string | null => {
  if (typeof v !== 'string' && !(v instanceof Date)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function parseDeviceSessions(raw: unknown): StaffDeviceSession[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.flatMap((s) =>
    isRecord(s) && typeof s.id === 'string' && typeof s.token === 'string'
      ? [
          {
            id: s.id,
            token: s.token,
            createdAt: iso(s.createdAt),
            updatedAt: iso(s.updatedAt),
            expiresAt: iso(s.expiresAt),
            ipAddress: strOrNull(s.ipAddress),
            userAgent: strOrNull(s.userAgent),
            impersonatedBy: strOrNull(s.impersonatedBy),
          },
        ]
      : [],
  );
}

/**
 * Current session first, then the most recently active. The current one is
 * matched by id or token; if neither matches, no row is marked current.
 */
export function orderDeviceSessions(
  sessions: readonly StaffDeviceSession[],
  current: { id?: string | null; token?: string | null } | null,
): { session: StaffDeviceSession; current: boolean }[] {
  const isCurrent = (s: StaffDeviceSession) =>
    !!current &&
    ((!!current.id && s.id === current.id) || (!!current.token && s.token === current.token));
  const recency = (s: StaffDeviceSession) => s.updatedAt ?? s.createdAt ?? '';
  return sessions
    .map((session) => ({ session, current: isCurrent(session) }))
    .sort(
      (a, b) =>
        Number(b.current) - Number(a.current) ||
        recency(b.session).localeCompare(recency(a.session)),
    );
}

export type DeviceKind = 'desktop' | 'phone' | 'tablet' | 'unknown';

export interface DeviceDescription {
  readonly browser: string | null;
  readonly os: string | null;
  readonly kind: DeviceKind;
  /** "Chrome on macOS", "Safari on iPhone", or "Unknown device". */
  readonly label: string;
}

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\bFirefox\/|\bFxiOS\//, 'Firefox'],
  [/\bCriOS\/|Chrome\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*Safari\//, 'Safari'],
];

const SYSTEMS: [RegExp, string, DeviceKind][] = [
  [/\biPad\b/, 'iPad', 'tablet'],
  [/\biPhone\b/, 'iPhone', 'phone'],
  [/\bAndroid\b.*\bMobile\b/, 'Android', 'phone'],
  [/\bAndroid\b/, 'Android', 'tablet'],
  [/\bWindows NT\b/, 'Windows', 'desktop'],
  [/\bCrOS\b/, 'ChromeOS', 'desktop'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS', 'desktop'],
  [/\bLinux\b/, 'Linux', 'desktop'],
];

/** A readable device name from a user agent; unknown parts stay null. */
export function describeUserAgent(userAgent: string | null | undefined): DeviceDescription {
  const ua = userAgent ?? '';
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1] ?? null;
  const system = SYSTEMS.find(([re]) => re.test(ua));
  const os = system?.[1] ?? null;
  const kind = system?.[2] ?? 'unknown';
  const label =
    browser && os
      ? m.account_cc_device_browser_on_os({ browser, os })
      : (browser ??
        os ??
        (ua ? m.account_cc_device_unknown_browser() : m.account_cc_device_unknown_device()));
  return { browser, os, kind, label };
}

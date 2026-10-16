import {
  DEVICE_MODE_DESCRIPTIONS,
  DEVICE_MODE_LABELS,
  DEVICE_MODES,
  DEVICE_PLATFORM_LABELS,
  type DeviceMode,
  type DevicePlatform,
} from '@ocopus/domain/browser';
import { deviceState, relativeSeen, type DeviceRow } from '@ocopus/client-core';
import type { IconName } from '@ocopus/ui';

/** Settings › Devices presentation (TAURI-03). Pure, so it is unit-tested. */

export const MODE_OPTIONS = DEVICE_MODES.map((mode) => ({
  value: mode,
  label: DEVICE_MODE_LABELS[mode],
  description: DEVICE_MODE_DESCRIPTIONS[mode],
}));

const DESKTOP: readonly string[] = ['windows', 'macos', 'linux'];

/** A laptop for the desktop app, a phone for a waiter phone, else a tablet. */
export function deviceIcon(d: Pick<DeviceRow, 'platform' | 'mode'>): IconName {
  if (DESKTOP.includes(d.platform)) return 'device-desktop';
  if (d.mode === 'captain' || d.mode === null) return 'device-phone';
  return 'device-tablet';
}

export function modeLabel(mode: string | null): string {
  return mode && mode in DEVICE_MODE_LABELS ? DEVICE_MODE_LABELS[mode as DeviceMode] : 'Personal';
}

export function platformLabel(platform: string): string {
  return DEVICE_PLATFORM_LABELS[platform as DevicePlatform] ?? platform;
}

/** "Counter · Windows · v1.4.2" */
export function deviceSummary(d: DeviceRow): string {
  return [modeLabel(d.mode), platformLabel(d.platform), d.appVersion ? `v${d.appVersion}` : null]
    .filter(Boolean)
    .join(' · ');
}

export interface SeenText {
  readonly text: string;
  readonly tone: 'success' | 'neutral' | 'warning';
}

export function seenText(d: DeviceRow, now: number = Date.now()): SeenText {
  const state = deviceState(d, now);
  if (state === 'online') return { text: 'Online', tone: 'success' };
  if (state === 'never') return { text: 'Not connected yet', tone: 'warning' };
  return { text: `Seen ${relativeSeen(d.lastSeenAt, now).toLowerCase()}`, tone: 'neutral' };
}

export function signedInText(d: DeviceRow): string {
  if (!d.signedIn) return 'No one signed in';
  const who = d.signedIn.name || 'A team member';
  return d.activeSessions > 1 ? `${who} and ${d.activeSessions - 1} more` : who;
}

// ── LAN hub (LAN-01) ──────────────────────────────────────────────────────

/** Only an active shared Windows device can be the outlet hub (it runs in the Windows app). */
export function canBeHub(d: Pick<DeviceRow, 'platform' | 'revokedAt' | 'kind'>): boolean {
  return d.kind === 'shared' && d.platform === 'windows' && !d.revokedAt;
}

/** A hub report older than this is stale: the hub PC is off or lost the cloud. */
const HUB_REPORT_FRESH_MS = 3 * 60_000;

export interface HubText {
  readonly text: string;
  readonly tone: 'success' | 'warning';
}

/** "Running · 3 devices connected" / "Last report 2 hours ago", from the hub's heartbeat. */
export function hubStatusText(d: Pick<DeviceRow, 'hubStatus'>, now: number = Date.now()): HubText {
  const s = d.hubStatus;
  if (!s) return { text: 'Waiting for the hub PC to start', tone: 'warning' };
  if (now - Date.parse(s.reportedAt) > HUB_REPORT_FRESH_MS) {
    return {
      text: `Last report ${relativeSeen(s.reportedAt, now).toLowerCase()}`,
      tone: 'warning',
    };
  }
  if (!s.running) return { text: 'Stopped', tone: 'warning' };
  const clients =
    s.clients === 0
      ? 'no devices connected'
      : `${s.clients} ${s.clients === 1 ? 'device' : 'devices'} connected`;
  return { text: `Running · ${clients}`, tone: 'success' };
}

/** "Removed 2 days ago by Asha · erase requested" */
export function revokedText(d: DeviceRow, now: number = Date.now()): string {
  const when = relativeSeen(d.revokedAt, now).toLowerCase();
  const by = d.revokedBy?.name ? ` by ${d.revokedBy.name}` : '';
  return `Removed ${when}${by}${d.wipeRequested ? ' · data erase requested' : ''}`;
}

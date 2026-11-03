import {
  DEVICE_MODE_DESCRIPTIONS,
  DEVICE_MODE_LABELS,
  DEVICE_MODES,
  DEVICE_PLATFORM_LABELS,
  type DeviceMode,
  type DevicePlatform,
  type Vertical,
} from '@ocopus/domain/browser';
import { deviceState, formatRelative, relativeSeen, type DeviceRow } from '@ocopus/client-core';
import { m } from '@ocopus/i18n/messages';
import { getLocale } from '@ocopus/i18n/runtime';
import type { IconName } from '@ocopus/ui';

/** Settings › Devices presentation (TAURI-03). Pure, so it is unit-tested. */

const MODE_WORDS: Record<DeviceMode, { label: () => string; description: () => string }> = {
  counter: { label: m.settings_dev_mode_counter, description: m.settings_dev_mode_counter_desc },
  captain: { label: m.settings_dev_mode_captain, description: m.settings_dev_mode_captain_desc },
  kitchen: { label: m.settings_dev_mode_kitchen, description: m.settings_dev_mode_kitchen_desc },
};

/** English keeps the domain's words; other languages read `MODE_WORDS`. */
const english = () => getLocale() === 'en';

/** Labels read the UI language when read (getters). */
export const MODE_OPTIONS = DEVICE_MODES.map((mode) => ({
  value: mode,
  get label() {
    return english()
      ? DEVICE_MODE_LABELS[mode]
      : (MODE_WORDS[mode]?.label() ?? DEVICE_MODE_LABELS[mode]);
  },
  get description() {
    return english()
      ? DEVICE_MODE_DESCRIPTIONS[mode]
      : (MODE_WORDS[mode]?.description() ?? DEVICE_MODE_DESCRIPTIONS[mode]);
  },
}));

/**
 * What a device can open as in this vertical (UI-4f): a kitchen screen and a
 * waiter phone are restaurant modes, so other verticals are offered the
 * counter only (hidden, not relabelled). `keep` is a device's current mode,
 * kept so editing an older device never drops it.
 */
export function modeOptionsFor(vertical: Vertical, keep?: string | null) {
  return MODE_OPTIONS.filter(
    (o) => vertical === 'restaurant' || o.value === 'counter' || o.value === keep,
  );
}

/** "2 days ago" in a sentence: the client-core English form, else the UI language's relative time. */
function ago(iso: string | null, now: number): string {
  if (english() || !iso) return relativeSeen(iso, now).toLowerCase();
  return formatRelative(iso, now);
}

const DESKTOP: readonly string[] = ['windows', 'macos', 'linux'];

/** A laptop for the desktop app, a phone for a waiter phone, else a tablet. */
export function deviceIcon(d: Pick<DeviceRow, 'platform' | 'mode'>): IconName {
  if (DESKTOP.includes(d.platform)) return 'device-desktop';
  if (d.mode === 'captain' || d.mode === null) return 'device-phone';
  return 'device-tablet';
}

export function modeLabel(mode: string | null): string {
  if (!mode || !(mode in DEVICE_MODE_LABELS)) return m.settings_dev_personal();
  return english()
    ? DEVICE_MODE_LABELS[mode as DeviceMode]
    : MODE_WORDS[mode as DeviceMode].label();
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
  if (state === 'online') return { text: m.settings_dev_online(), tone: 'success' };
  if (state === 'never') return { text: m.settings_dev_never_connected(), tone: 'warning' };
  return { text: m.settings_dev_seen({ when: ago(d.lastSeenAt, now) }), tone: 'neutral' };
}

export function signedInText(d: DeviceRow): string {
  if (!d.signedIn) return m.settings_dev_no_one();
  const who = d.signedIn.name || m.settings_dev_team_member();
  return d.activeSessions > 1 ? m.settings_dev_and_more({ who, count: d.activeSessions - 1 }) : who;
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
  if (!s) return { text: m.settings_dev_hub_waiting(), tone: 'warning' };
  if (now - Date.parse(s.reportedAt) > HUB_REPORT_FRESH_MS) {
    return {
      text: m.settings_dev_hub_last_report({ when: ago(s.reportedAt, now) }),
      tone: 'warning',
    };
  }
  if (!s.running) return { text: m.settings_dev_hub_stopped(), tone: 'warning' };
  return {
    text:
      s.clients === 0
        ? m.settings_dev_hub_running_none()
        : m.settings_dev_hub_running({ count: s.clients }),
    tone: 'success',
  };
}

/** "Removed 2 days ago by Asha · erase requested" */
export function revokedText(d: DeviceRow, now: number = Date.now()): string {
  const when = ago(d.revokedAt, now);
  const name = d.revokedBy?.name;
  const removed = name
    ? m.settings_dev_removed_by({ when, name })
    : m.settings_dev_removed({ when });
  return d.wipeRequested ? `${removed} · ${m.settings_dev_erase_requested()}` : removed;
}

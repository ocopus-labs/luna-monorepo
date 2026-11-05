/**
 * Android runtime permissions, asked just in time (native polish,
 * 2026-11-05). Nothing here is asked at app start: each permission is asked
 * from the tap that needs it (Use my location, Scan, Turn on alerts, Add a
 * Bluetooth printer), after a short screen saying why. Pure flow logic over
 * a bridge and a UI, so it is unit-tested; the Android bridge is
 * `luna-shell.ts` (the `LunaShell` plugin in apps/mobile), the UI is
 * `PermissionPrompt.svelte`.
 */

export const PERMISSION_NAMES = ['location', 'notifications', 'camera', 'nearby'] as const;
export type PermissionName = (typeof PERMISSION_NAMES)[number];

/** `apps/mobile` `PermissionStatus.wire`. */
export type PermissionStatus = 'granted' | 'prompt' | 'denied' | 'blocked' | 'unavailable';

export interface PermissionState {
  status: PermissionStatus;
  /** Location only: the device's location switch is on. */
  locationServices?: boolean;
}

export interface PermissionBridge {
  status(name: PermissionName): Promise<PermissionState>;
  /** Android's own dialog (or nothing when Android won't show one). */
  request(name: PermissionName): Promise<PermissionState>;
  openSettings(target: 'app' | 'location'): Promise<void>;
}

/**
 * What the explanation screen says: `ask` (why, then Android's dialog),
 * `settings` (refused for good: only Android settings can change it),
 * `location-off` (allowed, but the device's location switch is off).
 * Resolves true when the person continues.
 */
export type RationaleMode = 'ask' | 'settings' | 'location-off';
export interface RationaleUi {
  explain(name: PermissionName, mode: RationaleMode): Promise<boolean>;
}

/** `off`: allowed, but the device's location switch is off (location only). */
export type GateResult = 'granted' | 'denied' | 'unavailable' | 'off';

async function afterGranted(
  name: PermissionName,
  state: PermissionState,
  bridge: PermissionBridge,
  ui: RationaleUi,
): Promise<GateResult> {
  if (name !== 'location' || state.locationServices !== false) return 'granted';
  // Allowed, but the device can't locate: offer the system switch. The
  // person taps "Use my location" again once it's on.
  if (await ui.explain(name, 'location-off')) await bridge.openSettings('location');
  return 'off';
}

async function toSettings(
  name: PermissionName,
  bridge: PermissionBridge,
  ui: RationaleUi,
): Promise<GateResult> {
  if (await ui.explain(name, 'settings')) await bridge.openSettings('app');
  return 'denied';
}

/**
 * Make sure `name` is allowed before the feature uses it. Shows our reason
 * before Android's dialog, explains again after a refusal (Android asks
 * once more), and offers system settings once it is refused for good.
 */
export async function ensurePermission(
  name: PermissionName,
  bridge: PermissionBridge,
  ui: RationaleUi,
): Promise<GateResult> {
  const current = await bridge.status(name);
  switch (current.status) {
    case 'unavailable':
      return 'unavailable';
    case 'granted':
      return afterGranted(name, current, bridge, ui);
    case 'blocked':
      return toSettings(name, bridge, ui);
    default: {
      if (!(await ui.explain(name, 'ask'))) return 'denied';
      const answer = await bridge.request(name);
      if (answer.status === 'granted') return afterGranted(name, answer, bridge, ui);
      // Refused for good at this tap (or Android showed no dialog): say where to change it.
      if (answer.status === 'blocked') return toSettings(name, bridge, ui);
      return answer.status === 'unavailable' ? 'unavailable' : 'denied';
    }
  }
}

/** The action a Permissions screen row offers for a status. */
export function rowAction(status: PermissionStatus): 'allow' | 'settings' | null {
  if (status === 'prompt' || status === 'denied') return 'allow';
  if (status === 'blocked') return 'settings';
  return null;
}

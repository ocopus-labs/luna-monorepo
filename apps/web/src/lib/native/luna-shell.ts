import { registerPlugin } from '@capacitor/core';
import type {
  PermissionBridge,
  PermissionName,
  PermissionState,
  PermissionStatus,
} from './permissions';

/**
 * The Android app shell's own plugin (`LunaShell`, Kotlin in
 * `apps/mobile/android/app/.../shell/LunaShellPlugin.kt`): permission state
 * and asks, system settings links, notification categories, the widgets'
 * business context, launcher shortcuts and haptics. Loaded with a dynamic
 * `import()` only inside the Android app.
 */
interface ChannelState {
  id: string;
  name: string;
  enabled: boolean;
}

interface LunaShellPlugin {
  permissions(): Promise<
    Record<PermissionName, PermissionStatus> & {
      locationServices: boolean;
      preciseLocation: boolean;
    }
  >;
  requestPermission(o: { name: PermissionName }): Promise<{
    status: PermissionStatus;
    locationServices: boolean;
    preciseLocation: boolean;
  }>;
  openSettings(o: {
    target: 'app' | 'location' | 'notifications';
    channel?: string;
  }): Promise<{ opened: boolean }>;
  notificationChannels(): Promise<{ channels: ChannelState[] }>;
  setWidgetContext(o: WidgetContext): Promise<void>;
  clearWidgetContext(): Promise<void>;
  haptic(o: { kind: 'success' | 'error' }): Promise<void>;
}

/** The business on screen for the home-screen widgets and the "open <business>" shortcut. */
export interface WidgetContext {
  userId: string;
  businessId: string;
  businessName: string;
  /** Tenant base path, `/restaurant/<slug>`. */
  basePath: string;
  role: string;
  /** A paired (shared) device: its widgets never show money. */
  shared: boolean;
}

const LunaShell = registerPlugin<LunaShellPlugin>('LunaShell');

export type PermissionsSnapshot = Record<PermissionName, PermissionStatus> & {
  locationServices: boolean;
  preciseLocation: boolean;
};

export function readPermissions(): Promise<PermissionsSnapshot> {
  return LunaShell.permissions();
}

/** A plain object over the plugin (never hand the Capacitor proxy through a promise). */
export function permissionBridge(): PermissionBridge {
  return {
    status: async (name): Promise<PermissionState> => {
      const all = await LunaShell.permissions();
      return { status: all[name], locationServices: all.locationServices };
    },
    request: (name) => LunaShell.requestPermission({ name }),
    openSettings: async (target) => {
      await LunaShell.openSettings({ target });
    },
  };
}

export function notificationChannels(): Promise<ChannelState[]> {
  return LunaShell.notificationChannels().then((r) => r.channels);
}

export async function openNotificationSettings(channel?: string): Promise<void> {
  await LunaShell.openSettings({ target: 'notifications', ...(channel && { channel }) });
}

export async function openAppSettings(): Promise<void> {
  await LunaShell.openSettings({ target: 'app' });
}

let lastContext = '';

export async function setWidgetContext(context: WidgetContext): Promise<void> {
  const key = JSON.stringify(context);
  if (key === lastContext) return;
  await LunaShell.setWidgetContext(context);
  lastContext = key;
}

export async function clearWidgetContext(): Promise<void> {
  lastContext = '';
  await LunaShell.clearWidgetContext();
}

export function haptic(kind: 'success' | 'error'): Promise<void> {
  return LunaShell.haptic({ kind });
}

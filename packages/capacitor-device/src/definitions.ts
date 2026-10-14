/**
 * `@ocopus/capacitor-device` (NAT-03, native-apps-brief §4.3): the staff
 * app's device identity and secrets on Android.
 *
 * - **Session token**: the Better Auth bearer token, encrypted with an
 *   AES-256-GCM key that lives in the Android Keystore (never exportable);
 *   only the ciphertext is in app-private storage, which is excluded from
 *   backups. Never `localStorage` or `@capacitor/preferences`.
 * - **Device key**: a P-256 signing key generated inside the Keystore
 *   (StrongBox when the device has one, else the TEE). The private key never
 *   leaves it: JS passes the bytes to sign (`deviceSigningPayload` from
 *   `@ocopus/domain`) and gets a base64url raw `r||s` signature, the format
 *   the API verifies (TAURI-03 `device-auth.ts`).
 * - **Device id**: the registered id (not a secret).
 * - **Biometric gate** (optional, API only): when on, the token can't be read
 *   until the user passes the system biometric / screen-lock prompt; NAT-08's
 *   owner re-lock builds its UI on this.
 *
 * The method shapes are a superset of client-core's `NativeDeviceBridge`, so
 * `keystoreStores(OcopusDevice)` gives the bearer transport its stores.
 */

export type KeySecurity = 'strongbox' | 'tee' | 'software' | 'unknown';

export interface DeviceKeyInfo {
  /** Always `p256` on Android (StrongBox and every TEE support it; Ed25519 they don't). */
  algorithm: 'p256';
  /** base64 (not url) SPKI DER, as `x-ocopus-device-key` carries it. */
  publicKey: string;
  security: KeySecurity;
}

export interface AppInfo {
  platform: 'android';
  /** The applicationId (NAT-01 / D-N19: not final). */
  appId: string;
  /** versionName, e.g. `0.1.0`. */
  version: string;
  /** versionCode. */
  build: number;
  /** "Pixel Tablet". */
  model: string;
  manufacturer: string;
  /** Android release, e.g. `16`. */
  osVersion: string;
  sdkInt: number;
  /** The WebView provider package and version, e.g. `com.google.android.webview` `141.0.7390.0`. */
  webViewPackage: string | null;
  webViewVersion: string | null;
  /** Major version, or 0 when unknown. */
  webViewMajor: number;
  /** The minimum WebView major the app runs on (native-apps-brief §3.4). */
  minWebViewMajor: number;
  hasStrongBox: boolean;
  /** The App Links host in the manifest (app-identity.properties), or null. */
  appLinkHost: string | null;
  /** Android 12+ verified the App Links host for this app (else the app uses its scheme). */
  appLinkVerified: boolean;
}

/** What `saveFile` did with the bytes. */
export interface SavedFile {
  /** `downloads`: in the shared Downloads folder (Android 10+); `shared`: handed to the share sheet. */
  location: 'downloads' | 'shared';
  /** The content uri. */
  uri: string;
  /** The name it was saved under (made safe). */
  filename: string;
}

export type BiometricUnavailableReason =
  | 'no_hardware'
  | 'hardware_unavailable'
  | 'none_enrolled'
  | 'security_update_required'
  | 'unsupported'
  | 'unknown';

export interface BiometricStatus {
  /** A strong biometric or the device screen lock can authenticate now. */
  available: boolean;
  reason?: BiometricUnavailableReason;
  /** Whether the gate on the session token is on. */
  gateEnabled: boolean;
  /** Whether the gate is currently unlocked for this app process. */
  unlocked: boolean;
}

export interface AuthenticateOptions {
  title?: string;
  subtitle?: string;
}

/**
 * Error codes the plugin rejects with (`error.code`):
 * - `LOCKED`: the biometric gate is on and the user cancelled the prompt.
 * - `NO_KEY`: `sign` before `createDeviceKey`.
 * - `KEYSTORE`: the Keystore refused (key invalidated, device reset).
 * - `BIOMETRIC_UNAVAILABLE`, `BIOMETRIC_CANCELLED`, `BIOMETRIC_FAILED`.
 * - `KIOSK`: Android refused to start or stop the lock task.
 * - `FILE`: a file couldn't be saved.
 */
export type OcopusDeviceErrorCode =
  | 'LOCKED'
  | 'NO_KEY'
  | 'KEYSTORE'
  | 'BIOMETRIC_UNAVAILABLE'
  | 'BIOMETRIC_CANCELLED'
  | 'BIOMETRIC_FAILED'
  | 'KIOSK'
  | 'FILE';

export interface SystemBarsTheme {
  /** The page background behind the status and navigation bars, `#rrggbb`. */
  color: string;
  /** Dark page: light bar icons. */
  dark: boolean;
}

/**
 * Kiosk state (NAT-06, native-apps-brief §4.6).
 *
 * - `lockTaskMode`: `pinned` is screen pinning (the person confirmed it and
 *   can leave with the system gesture); `locked` is lock task as device
 *   owner (no way out but the app's PIN-gated exit).
 * - `deviceOwner`: the app was provisioned as device owner (`adb shell dpm
 *   set-device-owner <adminComponent>`), so `startLockTask` locks fully.
 * - `lockPreference`: whether this paired device wants the lock, as last
 *   set with `setKioskLock`; null for the mode's default. Keyed by device id
 *   so a re-pair starts fresh.
 */
export interface KioskStatus {
  lockTaskMode: 'none' | 'pinned' | 'locked';
  deviceOwner: boolean;
  lockTaskPermitted: boolean;
  keepAwake: boolean;
  bootStart: boolean;
  /** "Display over other apps": lets a reboot open the app without device owner. */
  canDrawOverlays: boolean;
  ignoringBatteryOptimizations: boolean;
  /** `<appId>/com.ocopuslabs.capacitor.device.KioskAdminReceiver`, as `dpm set-device-owner` takes it. */
  adminComponent: string;
  lockPreference: { deviceId: string; enabled: boolean } | null;
}

export type KioskSettingsScreen = 'battery' | 'overlay' | 'security' | 'app';

export interface OcopusDevicePlugin {
  // Session token (Keystore-wrapped)
  /** With the biometric gate on and locked, shows the prompt first (rejects `LOCKED` on cancel). */
  getSessionToken(): Promise<{ token: string | null }>;
  setSessionToken(options: { token: string }): Promise<void>;
  clearSessionToken(): Promise<void>;

  // Device id
  getDeviceId(): Promise<{ deviceId: string | null }>;
  setDeviceId(options: { deviceId: string }): Promise<void>;
  clearDeviceId(): Promise<void>;

  // Device key (Keystore, StrongBox when available)
  getDeviceKey(): Promise<{ key: DeviceKeyInfo | null }>;
  createDeviceKey(): Promise<{ key: DeviceKeyInfo }>;
  clearDeviceKey(): Promise<void>;
  /** base64url raw r||s (64 bytes) ECDSA-SHA256 signature of `payload` (UTF-8). */
  sign(options: { payload: string }): Promise<{ signature: string }>;

  // Biometric gate (optional)
  biometricStatus(): Promise<BiometricStatus>;
  /** Show the system prompt (strong biometric or screen lock). Resolves on success. */
  authenticate(options?: AuthenticateOptions): Promise<void>;
  /** Turn the token gate on or off. Turning it on needs a successful prompt first. */
  setBiometricGate(options: { enabled: boolean } & AuthenticateOptions): Promise<void>;
  /** Lock the gate now (it also locks after 5 minutes in the background). */
  lock(): Promise<void>;

  // Shell
  getInfo(): Promise<AppInfo>;
  /** Colour the status and navigation bar areas to match the page (edge-to-edge, NAT-03). */
  setSystemBarsTheme(options: SystemBarsTheme): Promise<void>;
  /** Open a URL in the user's browser, never back in this app (App Links). */
  openInBrowser(options: { url: string }): Promise<void>;
  /** Open this app's store listing (the 426 "update the app" screen). */
  openStoreListing(): Promise<void>;
  /**
   * Sign-in through the system browser (TAURI-07): open the API's sign-in URL
   * in a Custom Tab (else the browser). The result comes back as an App Link
   * or `<applicationId>://auth/callback` (`appUrlOpen`).
   */
  openAuthSession(options: { url: string }): Promise<void>;
  /**
   * Save bytes the app downloaded (base64) as a file the user can open:
   * Downloads on Android 10+, the share sheet below. Rejects `FILE`.
   */
  saveFile(options: { filename: string; mimeType: string; data: string }): Promise<SavedFile>;

  // Kiosk (NAT-06)
  kioskStatus(): Promise<KioskStatus>;
  /** `FLAG_KEEP_SCREEN_ON` on the app's window (kept across WebView reloads). */
  setKeepAwake(options: { enabled: boolean }): Promise<void>;
  /** Screen pinning (asks the person), or a full lock task as device owner. Rejects `KIOSK`. */
  startLockTask(): Promise<KioskStatus>;
  /** Only after the API approved a manager's PIN. Rejects `KIOSK`. */
  stopLockTask(): Promise<KioskStatus>;
  setKioskLock(options: { deviceId: string; enabled: boolean }): Promise<KioskStatus>;
  clearKioskLock(): Promise<KioskStatus>;
  /** Open the app after a reboot (device owner or overlay allowed), else a notification to tap. */
  setBootStart(options: { enabled: boolean }): Promise<KioskStatus>;
  openKioskSettings(options: { screen: KioskSettingsScreen }): Promise<void>;
}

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
 * - **Device PINs** (OFF-02c): each person's own 6-digit PIN on a shared
 *   device, kept as an Argon2id hash (m = 64 MiB, t = 3) sealed with a
 *   Keystore key. JS sends a PIN once to set or check it and only ever gets
 *   back right / wrong / locked; the hash never crosses. While the app is
 *   locked, or someone other than the signed-in person unlocked it offline,
 *   `getSessionToken` rejects (`LOCKED` / `OTHER_USER`). Also the clock
 *   high-water mark that stops offline writes after the clock goes back.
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
 * - `OTHER_USER`: someone other than the signed-in person unlocked the app
 *   offline (no session token for them).
 * - `NO_PIN`, `NOT_SIGNED_IN_USER`, `SIGNED_OUT`, `PIN_USERS_FULL`,
 *   `INVALID_INPUT`: device PIN refusals.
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
  | 'FILE'
  | 'OTHER_USER'
  | 'NO_PIN'
  | 'NOT_SIGNED_IN_USER'
  | 'SIGNED_OUT'
  | 'PIN_USERS_FULL'
  | 'INVALID_INPUT';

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

/** One person with a device PIN here (OFF-02c). Never the hash. */
export interface OfflinePinUser {
  userId: string;
  /** Kept after they sign out. */
  keep: boolean;
  /** Tries left before the PIN locks (0 while locked). */
  remaining: number;
  /** Server-clock ms while locked after 5 wrong tries. */
  lockedUntil: number | null;
  /** Locked until they sign in online (a second lockout). */
  needsOnline: boolean;
  setAt: number;
}

/** The clock high-water mark (offline-write-brief §6.4). */
export interface OfflineClockStatus {
  /** Device clock ms. */
  highWater: number;
  /** `server − device` at the last server contact. */
  skewMs: number;
  /** The clock went back: no offline writes until the next server contact. */
  back: boolean;
  /** Best estimate of the server clock now. */
  now: number;
}

export interface OfflinePinStatus {
  /** The app is locked: no session token until someone enters their PIN. */
  locked: boolean;
  /** Who unlocked it last (null since start or sign-in). */
  activeUser: string | null;
  /** The person signed in online here. */
  sessionUser: string | null;
  /** The signed-in person has a PIN here. */
  set: boolean;
  users: OfflinePinUser[];
  clock: OfflineClockStatus;
}

export interface OfflineUnlockResult {
  unlocked: boolean;
  remaining: number;
  lockedUntil: number | null;
  /** Locked until that person signs in online with their password. */
  needsOnline: boolean;
}

/** A manager's PIN check for an approval (OFF-07). */
export interface OfflineApproverResult {
  verified: boolean;
  remaining: number;
  lockedUntil: number | null;
  needsOnline: boolean;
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
  /**
   * `sign` plus the session token in one call, on the plugin's own signing
   * threads (perf plan §2.6.6/§2.6.7). Same release rules as
   * `getSessionToken` (rejects `LOCKED` / `OTHER_USER`); rejects `GATE` when
   * the biometric gate is locked (call `getSessionToken`, which prompts).
   */
  signRequest(options: { payload: string }): Promise<{ signature: string; token: string | null }>;

  // Device PINs, the lock and the clock (OFF-02c)
  offlineStatus(): Promise<OfflinePinStatus>;
  /** Who the session token belongs to (after reading the session online). */
  offlineSessionUser(options: { userId: string }): Promise<OfflinePinStatus>;
  /** The signed-in person's own PIN: 6 digits, not a repeat or a run. */
  offlinePinSet(options: { userId: string; pin: string; keep: boolean }): Promise<OfflinePinStatus>;
  offlinePinClear(options: { userId: string }): Promise<OfflinePinStatus>;
  offlineUnlock(options: { userId: string; pin: string }): Promise<OfflineUnlockResult>;
  /**
   * OFF-07: a manager's own PIN to approve someone else's action, without
   * unlocking the app as them. Same record and lockout as `offlineUnlock`;
   * rejects `LOCKED` while the app is locked.
   */
  offlineVerifyApprover(options: { userId: string; pin: string }): Promise<OfflineApproverResult>;
  /** Lock now (needs a PIN on the device and a session). */
  offlineLock(): Promise<OfflinePinStatus>;
  /** A tick, or a server contact when `serverMs` is the server's clock. */
  offlineClock(options?: { serverMs?: number }): Promise<OfflineClockStatus>;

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

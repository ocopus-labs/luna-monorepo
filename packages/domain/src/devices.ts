/**
 * Registered devices (tauri-offline-brief §3.3, §5.1 BE-TAURI-02/03, §5.2;
 * native-apps-brief §4.2–4.3, §7.1): the Tauri desktop app and the Capacitor
 * staff app. Shared by the API (verification) and the clients (signing), so
 * both build the exact same bytes.
 *
 * Two kinds:
 * - `shared`: a counter, kitchen screen or waiter phone a MANAGER+ pairs to
 *   one business with a short-lived code. Staff sign in on it; it only ever
 *   reaches that business.
 * - `personal`: a person's own phone. It doesn't pair: it enrols itself on a
 *   successful sign-in and belongs to that user, not to a business.
 *
 * A device proves itself by signing every request with its private key (kept
 * in the OS keystore: Windows Credential Manager, Android Keystore, iOS
 * Keychain). The bearer session token is only honoured together with a valid
 * signature from the device the session was created on.
 */

export const DEVICE_KINDS = ['shared', 'personal'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const DEVICE_PLATFORMS = ['windows', 'macos', 'linux', 'android', 'ios'] as const;
export type DevicePlatform = (typeof DEVICE_PLATFORMS)[number];

/**
 * What a shared device opens as (native-apps-brief §2.1), chosen at pairing
 * and changeable by a manager in Settings › Devices or on the device itself
 * (NAT-04). Personal devices have no server mode: see {@link APP_MODES}.
 */
export const DEVICE_MODES = ['counter', 'captain', 'kitchen'] as const;
export type DeviceMode = (typeof DEVICE_MODES)[number];

/**
 * What the staff app opens as on this device (native-apps-brief §2.1,
 * NAT-04): the shared modes plus Owner home, which only a person's own phone
 * offers (a shared device never shows figures). Kept on the device for a
 * personal phone; on the device row for a shared one. A mode is an entry
 * point and a nav order only: it never grants anything the role doesn't.
 */
export const APP_MODES = [...DEVICE_MODES, 'owner'] as const;
export type AppMode = (typeof APP_MODES)[number];

export function isAppMode(v: unknown): v is AppMode {
  return typeof v === 'string' && (APP_MODES as readonly string[]).includes(v);
}

export function isDeviceMode(v: unknown): v is DeviceMode {
  return typeof v === 'string' && (DEVICE_MODES as readonly string[]).includes(v);
}

/** What the app calls each mode (the device row's labels say "Waiter phone"). */
export const APP_MODE_LABELS: Record<AppMode, string> = {
  counter: 'Counter POS',
  captain: 'Captain',
  kitchen: 'Kitchen display',
  owner: 'Owner home',
};

export const APP_MODE_DESCRIPTIONS: Record<AppMode, string> = {
  counter: 'Opens the till, for the billing counter.',
  captain: 'Opens the floor: pick a table, take the order, send it to the kitchen.',
  kitchen: 'Opens the kitchen display in large type and keeps the screen on.',
  owner: 'Today’s figures, approvals from the till and your alerts, for owners and managers.',
};

/**
 * Key algorithms a device may register: Ed25519 (Tauri, Android Keystore) or
 * P-256 ECDSA (iOS Secure Enclave supports nothing else).
 */
export const DEVICE_KEY_ALGORITHMS = ['ed25519', 'p256'] as const;
export type DeviceKeyAlgorithm = (typeof DEVICE_KEY_ALGORITHMS)[number];

export const DEVICE_MODE_LABELS: Record<DeviceMode, string> = {
  counter: 'Counter',
  captain: 'Waiter phone',
  kitchen: 'Kitchen screen',
};

export const DEVICE_MODE_DESCRIPTIONS: Record<DeviceMode, string> = {
  counter: 'Opens the till. For the billing counter.',
  captain: 'Opens tables first. For waiters taking orders at the table.',
  kitchen: 'Opens the kitchen display, large type, screen kept awake.',
};

export const DEVICE_PLATFORM_LABELS: Record<DevicePlatform, string> = {
  windows: 'Windows',
  macos: 'macOS',
  linux: 'Linux',
  android: 'Android',
  ios: 'iOS',
};

/** Request headers a device sends. All lower case (Node lower-cases them). */
export const DEVICE_HEADERS = {
  /** The registered device id. */
  id: 'x-ocopus-device',
  /** Unix time in milliseconds the signature was made at. */
  timestamp: 'x-ocopus-device-ts',
  /** base64url signature of {@link deviceSigningPayload}. */
  signature: 'x-ocopus-device-sig',
  /**
   * Personal enrolment only (sign-in without a device id):
   * `<algorithm>:<base64 SPKI DER public key>`.
   */
  key: 'x-ocopus-device-key',
  /** Personal enrolment only: a {@link DevicePlatform}. */
  platform: 'x-ocopus-device-platform',
  /** Personal enrolment only: a name to show ("Asha's Pixel"), URI-encoded. */
  name: 'x-ocopus-device-name',
  /** Optional on every request: the app version (`1.4.2`). */
  appVersion: 'x-ocopus-device-version',
} as const;

/**
 * The app build a native client sends on every API call
 * (tauri-offline-brief §3.12, native-apps-brief §7.1): `<channel>/<version>`,
 * e.g. `desktop/1.4.2`, `android/0.1.0`, `ios/1.0.0`. The API will compare it
 * with a per-channel minimum and answer {@link CLIENT_TOO_OLD_STATUS} below
 * it. TODO(TAURI-04): the API side (`minVersion` per channel and the 426) is
 * not built yet; today the API only lets the header through CORS.
 */
export const CLIENT_HEADER = 'x-ocopus-client';

/** Native app channels for {@link CLIENT_HEADER}. */
export const CLIENT_CHANNELS = ['desktop', 'android', 'ios'] as const;
export type ClientChannel = (typeof CLIENT_CHANNELS)[number];

/** `android` + `0.1.0` → `android/0.1.0`. */
export function clientHeaderValue(channel: ClientChannel, version: string): string {
  return `${channel}/${version.trim().slice(0, 32) || '0.0.0'}`;
}

/** HTTP status the API answers when the app build is below the minimum (426 Upgrade Required). */
export const CLIENT_TOO_OLD_STATUS = 426;

/** The `id` a personal device signs with before it has one. */
export const DEVICE_ENROLL_ID = 'enroll';

/** What a socket signs: the handshake isn't an HTTP route of its own. */
export const DEVICE_SOCKET_SIGNING = { method: 'GET', path: '/socket.io' } as const;

export const DEVICE_LIMITS = {
  /** A pairing code works this long (BE-TAURI-03: 10 minutes). */
  pairingCodeTtlMinutes: 10,
  /** Unused, unexpired codes a business may hold at once. */
  maxActivePairingCodes: 5,
  /** Shared devices (not revoked) per business. */
  maxSharedDevicesPerBusiness: 50,
  /** Personal devices (not revoked) per user. */
  maxPersonalDevicesPerUser: 10,
  /** How far a signature's timestamp may be from the server clock. */
  signatureSkewMs: 5 * 60_000,
  nameMaxLength: 60,
  /** Revoked devices stay listed this long. */
  revokedListedDays: 30,
} as const;

/**
 * Pairing code alphabet: no 0/O, 1/I/L, so a code read off a screen and typed
 * on a tablet can't be misread. 8 characters, shown as `XXXX-XXXX`
 * (31^8 ≈ 8.5 × 10^11; single use, 10 minutes, rate-limited).
 */
export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 8;

/** `abcd efgh` / `ABCD-EFGH` → `ABCDEFGH`; null when it can't be a code. */
export function normalizePairingCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== PAIRING_CODE_LENGTH) return null;
  for (const ch of code) if (!PAIRING_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

/** `ABCDEFGH` → `ABCD-EFGH`. */
export function formatPairingCode(code: string): string {
  return code.length === PAIRING_CODE_LENGTH ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/**
 * What the Settings › Devices QR encodes: `https://<app host>/pair/ABCD-EFGH`.
 * A phone camera opens it in the app through App Links (the intent filter
 * claims `/pair/`), or the web `/pair` page when the app isn't installed.
 * `origin` is the web app's public origin (config; the domain isn't chosen).
 */
export function pairingLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, '')}/pair/${formatPairingCode(code)}`;
}

/**
 * The code in whatever was typed, pasted or scanned: a bare code
 * (`abcd efgh`, `ABCD-EFGH`) or a pairing link from any host
 * (`https://app.example.in/pair/ABCD-EFGH`). Null when there's no code in it.
 */
export function pairingCodeFromText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  const link = /\/pair\/([A-Za-z0-9-]+)\/?(?:[?#].*)?$/.exec(text);
  return normalizePairingCode(link ? link[1] : text);
}

/**
 * The bytes a device signs on every request. `path` is the URL path without
 * the query string (`/api/v1/business/…`); `method` is upper case.
 */
export function deviceSigningPayload(input: {
  deviceId: string;
  timestamp: string | number;
  method: string;
  path: string;
}): string {
  return [
    'ocopus-device-v1',
    input.deviceId,
    String(input.timestamp),
    input.method.toUpperCase(),
    input.path,
  ].join('\n');
}

/** The bytes a device signs to register with a pairing code. */
export function devicePairingPayload(input: {
  code: string;
  timestamp: string | number;
  publicKey: string;
}): string {
  return ['ocopus-device-register-v1', input.code, String(input.timestamp), input.publicKey].join(
    '\n',
  );
}

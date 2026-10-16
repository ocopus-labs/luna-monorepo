import { unwrap, type Schema } from '@ocopus/contract';
import type { DeviceMode } from '@ocopus/domain/browser';
import type { PolicyClient } from '../http/clients';

/**
 * Settings › Devices (TAURI-03, tauri-offline-brief §5.1 BE-TAURI-03): the
 * desktop and mobile app installs paired to a business. MANAGER+ only (the
 * API refuses everyone else). Shapes come straight from the contract.
 */

export type DeviceRow = Schema<'DeviceDto'>;
export type DeviceList = Schema<'DeviceListResponseDto'>;
export type PairingCode = Schema<'PairingCodeResponseDto'>;
export type PairingCodeStatus = Schema<'PairingCodeStatusResponseDto'>;
export type DevicePatch = Schema<'UpdateDeviceDto'>;

export type PersonalDeviceList = Schema<'PersonalDeviceListResponseDto'>;

export const devicesKeys = {
  list: (businessId: string) => ['biz', businessId, 'devices'] as const,
  /** The caller's own phones (account-scoped, `kind: personal`). */
  personal: () => ['account', 'devices'] as const,
  pairing: (businessId: string, codeId: string) =>
    ['biz', businessId, 'devices', 'pairing', codeId] as const,
};

export async function fetchDevices(client: PolicyClient, businessId: string): Promise<DeviceList> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/devices', {
      params: { path: { businessId } },
    }),
  );
}

/** A 10-minute, single-use code; 429 `PAIRING_CODE_LIMIT` with 5 waiting. */
export async function createPairingCode(
  client: PolicyClient,
  businessId: string,
  input: { mode: DeviceMode; name?: string },
): Promise<PairingCode> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/devices/pair', {
      params: { path: { businessId } },
      body: input,
    }),
  );
}

export async function fetchPairingStatus(
  client: PolicyClient,
  businessId: string,
  codeId: string,
): Promise<PairingCodeStatus> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/devices/pair/{codeId}', {
      params: { path: { businessId, codeId } },
    }),
  );
}

export async function updateDevice(
  client: PolicyClient,
  businessId: string,
  deviceId: string,
  patch: DevicePatch,
): Promise<DeviceRow> {
  return unwrap(
    client.api.PATCH('/api/v1/business/{businessId}/devices/{deviceId}', {
      params: { path: { businessId, deviceId } },
      body: patch,
    }),
  );
}

/** Signs everyone out of it and drops its live connection; `wipe` also clears its data. */
export async function revokeDevice(
  client: PolicyClient,
  businessId: string,
  deviceId: string,
  wipe: boolean,
): Promise<DeviceRow> {
  return unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/devices/{deviceId}', {
      params: { path: { businessId, deviceId }, query: { wipe } },
    }),
  );
}

// ── LAN hub (LAN-01, offline-write-brief §10) ─────────────────────────────

export type DeviceKeys = Schema<'DeviceKeysResponseDto'>;

/**
 * Make a shared Windows device the outlet hub (MANAGER+). One hub per
 * business: designating another device moves the role. 409
 * `HUB_DEVICE_INELIGIBLE` for a phone or a removed device.
 */
export async function designateHub(
  client: PolicyClient,
  businessId: string,
  deviceId: string,
): Promise<DeviceRow> {
  return unwrap(
    client.api.POST('/api/v1/business/{businessId}/devices/{deviceId}/hub', {
      params: { path: { businessId, deviceId } },
    }),
  );
}

/** Stop a device being the hub (MANAGER+). */
export async function clearHub(
  client: PolicyClient,
  businessId: string,
  deviceId: string,
): Promise<DeviceRow> {
  return unwrap(
    client.api.DELETE('/api/v1/business/{businessId}/devices/{deviceId}/hub', {
      params: { path: { businessId, deviceId } },
    }),
  );
}

/**
 * The outlet trust list (STAFF+): shared devices with their public keys and
 * the hub flag. The apps' native code fetches it itself for the hub; the
 * page reads it to know whether a hub exists.
 */
export async function fetchDeviceKeys(
  client: PolicyClient,
  businessId: string,
): Promise<DeviceKeys> {
  return unwrap(
    client.api.GET('/api/v1/business/{businessId}/devices/keys', {
      params: { path: { businessId } },
    }),
  );
}

/**
 * The caller's own phones (native-apps-brief §4.3, NAT-03): the app enrols a
 * personal device on sign-in; it belongs to the user, not to a business, so
 * it lists under the account, not under Settings › Devices.
 */
export async function fetchPersonalDevices(client: PolicyClient): Promise<PersonalDeviceList> {
  return unwrap(client.api.GET('/api/v1/account/devices'));
}

/** Remove one of your phones: it is signed out everywhere at once. */
export async function revokePersonalDevice(
  client: PolicyClient,
  deviceId: string,
): Promise<DeviceRow> {
  return unwrap(
    client.api.DELETE('/api/v1/account/devices/{deviceId}', {
      params: { path: { deviceId } },
    }),
  );
}

// ── The device itself (NAT-04) ───────────────────────────────────────────

export type RegisterDeviceBody = Schema<'RegisterDeviceDto'>;
export type RegisteredDevice = Schema<'RegisterDeviceResponseDto'>;
export type DeviceSelf = Schema<'DeviceHeartbeatResponseDto'>;

/**
 * Redeem a pairing code from Settings › Devices (public: the code plus a
 * signature by the key being registered is the credential). Send it through
 * the bearer transport so the native origin's CORS answers (device-signed
 * requests only). 400 `PAIRING_CODE_INVALID` for a wrong, expired or used code.
 */
export async function registerDevice(
  client: PolicyClient,
  body: RegisterDeviceBody,
): Promise<RegisteredDevice> {
  return unwrap(client.api.POST('/api/v1/devices/register', { body }));
}

/** "I'm alive": what the device is now (its mode may have changed in Settings › Devices). */
export async function deviceHeartbeat(
  client: PolicyClient,
  deviceId: string,
  appVersion?: string,
  /** OFF-06: unsent outbox commands (the drawer close screen warns about this till). */
  outboxPending?: number,
): Promise<DeviceSelf> {
  return unwrap(
    client.api.POST('/api/v1/devices/{deviceId}/heartbeat', {
      params: { path: { deviceId } },
      body: {
        ...(appVersion ? { appVersion } : {}),
        ...(outboxPending !== undefined ? { outboxPending } : {}),
      },
    }),
  );
}

/** A shared device changing what it opens as, from its own device settings. */
export async function setOwnDeviceMode(
  client: PolicyClient,
  deviceId: string,
  mode: DeviceMode,
): Promise<DeviceSelf> {
  return unwrap(
    client.api.PUT('/api/v1/devices/{deviceId}/mode', {
      params: { path: { deviceId } },
      body: { mode },
    }),
  );
}

/**
 * Leave kiosk on a shared device (NAT-06): a manager's PIN, checked by the
 * API with the same picker, lockout and audit as a discount approval
 * (`fetchApprovers` lists who can). Resolves when the device may unlock;
 * rejects `MANAGER_PIN_INVALID` / `MANAGER_PIN_LOCKED`. The PIN goes in this
 * one request body and nowhere else.
 */
export async function approveKioskExit(
  client: PolicyClient,
  businessId: string,
  body: { approverMemberId: string; pin: string },
): Promise<{ approverName: string }> {
  const raw = await unwrap(
    client.api.POST('/api/v1/business/{businessId}/manager-approvals/kiosk-exit', {
      params: { path: { businessId } },
      body,
    }),
  );
  return { approverName: raw.approver.name || 'Manager' };
}

// ── Presentation ─────────────────────────────────────────────────────────

/** A device counts as online when it was seen in the last 5 minutes. */
export const DEVICE_ONLINE_MS = 5 * 60_000;

export type DeviceState = 'online' | 'idle' | 'never' | 'revoked';

export function deviceState(d: DeviceRow, now: number = Date.now()): DeviceState {
  if (d.revokedAt) return 'revoked';
  if (!d.lastSeenAt) return 'never';
  return now - new Date(d.lastSeenAt).getTime() <= DEVICE_ONLINE_MS ? 'online' : 'idle';
}

/** "Just now", "12 min ago", "3 h ago", "Yesterday", "4 days ago". */
export function relativeSeen(iso: string | null, now: number = Date.now()): string {
  if (!iso) return 'Never';
  const diff = Math.max(0, now - new Date(iso).getTime());
  const min = Math.floor(diff / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const days = Math.floor(h / 24);
  return days === 1 ? 'Yesterday' : `${days} days ago`;
}

/** Seconds left on a pairing code (0 once expired). */
export function secondsLeft(expiresAt: string, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000));
}

/** `9:05` */
export function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

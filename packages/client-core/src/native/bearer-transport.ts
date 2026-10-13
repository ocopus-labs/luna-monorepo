import {
  DEVICE_ENROLL_ID,
  DEVICE_HEADERS,
  DEVICE_SOCKET_SIGNING,
  deviceSigningPayload,
  type DevicePlatform,
} from '@ocopus/domain/browser';
import type { DeviceIdStore, DeviceKeyStore, SessionTokenStore } from './stores';

/**
 * The SPA build's API transport (TAURI-02 over the TAURI-03 API): a device-
 * bound Better Auth bearer session instead of the session cookie.
 *
 * The SPA is served from an origin that isn't the API's (Tauri's
 * `tauri.localhost`, Capacitor's `https://localhost`, or a static host), so
 * `SameSite=Lax` cookies don't ride along (tauri-offline-brief §3.3). The API
 * only honours `Authorization: Bearer` together with a signature from the
 * device the session was created on, and only answers CORS for those native
 * origins on device-signed requests. So every request this transport sends
 * is signed:
 *
 * - before the device has an id it signs as `enroll` with its public key, so
 *   the sign-in that follows registers it as the user's personal device; the
 *   response carries the id (`x-ocopus-device-id`) and the session token
 *   (`set-auth-token`), both kept here;
 * - after that it signs with its id and sends the token.
 *
 * Cookies are never sent (`credentials: 'omit'`): the native origins get
 * uncredentialed CORS only.
 */

export const SET_AUTH_TOKEN_HEADER = 'set-auth-token';
export const DEVICE_ID_RESPONSE_HEADER = 'x-ocopus-device-id';

export interface BearerTransportOptions {
  tokens: SessionTokenStore;
  keys: DeviceKeyStore;
  deviceIds: DeviceIdStore;
  /** Sent on enrolment only (`x-ocopus-device-platform`). */
  platform: DevicePlatform;
  /** A name for Settings › Devices on enrolment ("Chrome on Windows"). */
  deviceName?: string;
  /** `x-ocopus-device-version`, optional on every request. */
  appVersion?: string;
  now?: () => number;
}

/** What a native socket sends as Socket.IO `auth` (TAURI-03, brief §3.3 step 4). */
export interface SocketDeviceAuth {
  token: string;
  deviceId: string;
  timestamp: string;
  signature: string;
}

export interface BearerTransport {
  /** A `fetch` that signs, authenticates and reads back session headers. */
  wrap(fetchImpl: typeof fetch): typeof fetch;
  /** The device headers for one request (method + path without query). */
  deviceHeaders(method: string, path: string): Promise<Record<string, string>>;
  /** Socket.IO handshake `auth`, or null with no session or no device id yet. */
  socketAuth(): Promise<SocketDeviceAuth | null>;
  /** Whether a session token is held. */
  hasSession(): Promise<boolean>;
  /** Drop the session token (sign-out, or the API said the session is gone). */
  forgetSession(): Promise<void>;
}

const DEVICE_ERROR_CODES = new Set(['DEVICE_REVOKED', 'DEVICE_SIGNATURE_INVALID']);

async function errorCode(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.clone().json();
    return body && typeof body === 'object' && typeof (body as { code?: unknown }).code === 'string'
      ? (body as { code: string }).code
      : null;
  } catch {
    return null;
  }
}

export function createBearerTransport(options: BearerTransportOptions): BearerTransport {
  const now = options.now ?? Date.now;
  const { tokens, keys, deviceIds } = options;

  const key = async () => (await keys.load()) ?? (await keys.create());

  async function deviceHeaders(method: string, path: string): Promise<Record<string, string>> {
    const signer = await key();
    const id = await deviceIds.get();
    const timestamp = String(now());
    const deviceId = id ?? DEVICE_ENROLL_ID;
    const signature = await signer.sign(
      deviceSigningPayload({ deviceId, timestamp, method, path }),
    );
    const headers: Record<string, string> = {
      [DEVICE_HEADERS.id]: deviceId,
      [DEVICE_HEADERS.timestamp]: timestamp,
      [DEVICE_HEADERS.signature]: signature,
    };
    if (!id) {
      headers[DEVICE_HEADERS.key] = `${signer.algorithm}:${signer.publicKey}`;
      headers[DEVICE_HEADERS.platform] = options.platform;
      if (options.deviceName) headers[DEVICE_HEADERS.name] = encodeURIComponent(options.deviceName);
    }
    if (options.appVersion) headers[DEVICE_HEADERS.appVersion] = options.appVersion;
    return headers;
  }

  async function capture(response: Response, signedWithId: boolean): Promise<void> {
    const issuedId = response.headers.get(DEVICE_ID_RESPONSE_HEADER);
    if (issuedId) await deviceIds.set(issuedId);
    const token = response.headers.get(SET_AUTH_TOKEN_HEADER);
    if (token) await tokens.set(token);
    if (response.status !== 401) return;
    const code = await errorCode(response);
    if (!code || !DEVICE_ERROR_CODES.has(code)) return;
    // The device was removed (or its row is gone): its session went with it.
    // Enrol again on the next sign-in; a removed device's key is retired too.
    await tokens.clear();
    if (signedWithId) await deviceIds.clear();
    if (code === 'DEVICE_REVOKED') await keys.clear();
  }

  return {
    deviceHeaders,
    wrap(fetchImpl) {
      return async (input, init) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);
        headers.delete('cookie');
        const signed = await deviceHeaders(request.method, new URL(request.url).pathname);
        for (const [name, value] of Object.entries(signed)) headers.set(name, value);
        const token = await tokens.get();
        if (token) headers.set('authorization', `Bearer ${token}`);
        else headers.delete('authorization');
        const response = await fetchImpl(new Request(request, { headers, credentials: 'omit' }));
        await capture(response, signed[DEVICE_HEADERS.id] !== DEVICE_ENROLL_ID);
        return response;
      };
    },
    async socketAuth() {
      const [token, deviceId] = await Promise.all([tokens.get(), deviceIds.get()]);
      if (!token || !deviceId) return null;
      const timestamp = String(now());
      const signature = await (
        await key()
      ).sign(
        deviceSigningPayload({
          deviceId,
          timestamp,
          method: DEVICE_SOCKET_SIGNING.method,
          path: DEVICE_SOCKET_SIGNING.path,
        }),
      );
      return { token, deviceId, timestamp, signature };
    },
    async hasSession() {
      return !!(await tokens.get());
    },
    async forgetSession() {
      await tokens.clear();
    },
  };
}

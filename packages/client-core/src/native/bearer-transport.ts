import {
  CLIENT_HEADER,
  CLIENT_TOO_OLD_STATUS,
  DEVICE_ENROLL_ID,
  DEVICE_HEADERS,
  DEVICE_SOCKET_SIGNING,
  TWO_FACTOR_PENDING_HEADER,
  devicePairingPayload,
  deviceSigningPayload,
  normalizePairingCode,
  type DeviceKeyAlgorithm,
  type DevicePlatform,
} from '@ocopus/domain/browser';
import type { DeviceIdStore, DeviceKey, DeviceKeyStore, SessionTokenStore } from './stores';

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
 *
 * Two-step verification: a password sign-in that needs a second factor
 * answers with the pending challenge sealed to this device
 * (`x-ocopus-two-factor`, where the web gets a cookie). The transport keeps
 * it **in memory only** (never in storage: it is half a sign-in) and sends it
 * back on the code step (`/api/auth/two-factor/…`). A new session or a new
 * password step replaces it; it expires on the server after 10 minutes.
 */

export const SET_AUTH_TOKEN_HEADER = 'set-auth-token';
export const DEVICE_ID_RESPONSE_HEADER = 'x-ocopus-device-id';

export interface BearerTransportOptions {
  tokens: SessionTokenStore;
  keys: DeviceKeyStore;
  deviceIds: DeviceIdStore;
  /** Sent on enrolment only (`x-ocopus-device-platform`). */
  platform: DevicePlatform;
  /**
   * A name for Settings › Devices on enrolment ("Chrome on Windows"). A
   * function is called once, on first use (a native shell asks its plugin).
   */
  deviceName?: LazyString;
  /** `x-ocopus-device-version`, optional on every request. Same lazy rule. */
  appVersion?: LazyString;
  /**
   * `x-ocopus-client` (`android/0.1.0`, tauri-offline-brief §3.12): the app
   * build, on every request. Native shells only. Same lazy rule.
   */
  client?: LazyString;
  /**
   * Called when the API answers `426` (the app build is below its minimum,
   * §3.12): the app shows "update the app" instead of the screen.
   */
  onClientTooOld?: (response: Response) => void;
  now?: () => number;
}

/** A value, or a function that resolves it once (memoised). */
export type LazyString = string | (() => Promise<string | undefined> | string | undefined);

function lazy(value: LazyString | undefined): () => Promise<string | undefined> {
  if (typeof value !== 'function') return async () => value;
  let pending: Promise<string | undefined> | null = null;
  return () => {
    pending ??= Promise.resolve()
      .then(value)
      .catch(() => undefined);
    return pending;
  };
}

/** What a native socket sends as Socket.IO `auth` (TAURI-03, brief §3.3 step 4). */
export interface SocketDeviceAuth {
  token: string;
  deviceId: string;
  timestamp: string;
  signature: string;
}

/** What `POST /devices/register` needs besides the code (TAURI-03, NAT-04). */
export interface PairingProof {
  /** The normalised code (`ABCDEFGH`). */
  code: string;
  publicKey: string;
  keyAlgorithm: DeviceKeyAlgorithm;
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
  /** The registered device id, or null before enrolment / pairing. */
  deviceId(): Promise<string | null>;
  /**
   * Sign a pairing code with this device's key (`devicePairingPayload`), for
   * `POST /devices/register`. Null when the code can't be a code.
   */
  pairingProof(code: string): Promise<PairingProof | null>;
  /**
   * Become the shared device the API just registered: keep its id and drop
   * any session token (a session is bound to the device it was made on, so
   * an earlier personal session can't carry over). Staff then sign in.
   */
  adoptPairedDevice(deviceId: string): Promise<void>;
}

const DEVICE_ERROR_CODES = new Set(['DEVICE_REVOKED', 'DEVICE_SIGNATURE_INVALID']);

/** How long a request signature is reused for the same method and path. */
export const SIGNATURE_REUSE_MS = 60_000;

/** Where the pending second factor goes back (Better Auth's code step). */
const TWO_FACTOR_PATH_PREFIX = '/api/auth/two-factor/';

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
  const deviceName = lazy(options.deviceName);
  const appVersion = lazy(options.appVersion);
  const client = lazy(options.client);

  // One load-or-create at a time: the first page load fires several requests
  // at once, and each creating its own key would leave signatures from keys
  // that were already replaced (the API then refuses them).
  let pendingKey: Promise<DeviceKey> | null = null;
  const key = (): Promise<DeviceKey> => {
    pendingKey ??= (async () => (await keys.load()) ?? (await keys.create()))().catch(
      (error: unknown) => {
        pendingKey = null;
        throw error;
      },
    );
    return pendingKey;
  };
  const retireKey = async () => {
    pendingKey = null;
    signatures.clear();
    await keys.clear();
  };

  /**
   * Signatures reused per device, method and path for `SIGNATURE_REUSE_MS`
   * (perf plan §2.6.8, 1.2.2): the payload has no body, query or nonce and
   * the API accepts a timestamp within ±5 min, so re-sending a 60 s old
   * signature for the same call widens nothing. Most requests then make no
   * Keystore call. Enrolment requests are always signed afresh.
   */
  const signatures = new Map<string, { timestamp: string; signature: string; at: number }>();

  /**
   * The device headers, and the session token when the key can hand it over
   * in the same native call (`signRequest`, Android). `token` is undefined
   * when it wasn't fetched (the caller asks `tokens` itself).
   */
  async function signedHeaders(
    method: string,
    path: string,
    withToken: boolean,
  ): Promise<{ headers: Record<string, string>; token?: string | null }> {
    const signer = await key();
    const id = await deviceIds.get();
    const deviceId = id ?? DEVICE_ENROLL_ID;
    const memoKey = `${deviceId} ${method} ${path}`;
    const at = now();
    let timestamp: string;
    let signature: string;
    let token: string | null | undefined;
    const memo = id ? signatures.get(memoKey) : undefined;
    if (memo && at - memo.at >= 0 && at - memo.at < SIGNATURE_REUSE_MS) {
      ({ timestamp, signature } = memo);
    } else {
      timestamp = String(at);
      const payload = deviceSigningPayload({ deviceId, timestamp, method, path });
      const both = withToken && signer.signRequest ? await signer.signRequest(payload) : null;
      if (both) {
        signature = both.signature;
        token = both.token;
      } else {
        signature = await signer.sign(payload);
      }
      if (id) {
        if (signatures.size > 256) signatures.clear();
        signatures.set(memoKey, { timestamp, signature, at });
      }
    }
    const headers: Record<string, string> = {
      [DEVICE_HEADERS.id]: deviceId,
      [DEVICE_HEADERS.timestamp]: timestamp,
      [DEVICE_HEADERS.signature]: signature,
    };
    if (!id) {
      headers[DEVICE_HEADERS.key] = `${signer.algorithm}:${signer.publicKey}`;
      headers[DEVICE_HEADERS.platform] = options.platform;
      const name = await deviceName();
      if (name) headers[DEVICE_HEADERS.name] = encodeURIComponent(name);
    }
    const version = await appVersion();
    if (version) headers[DEVICE_HEADERS.appVersion] = version;
    const build = await client();
    if (build) headers[CLIENT_HEADER] = build;
    return token === undefined ? { headers } : { headers, token };
  }

  async function deviceHeaders(method: string, path: string): Promise<Record<string, string>> {
    return (await signedHeaders(method, path, false)).headers;
  }

  // The sealed pending second factor (see above). Memory only.
  let pendingTwoFactor: string | null = null;

  async function capture(response: Response, signedWithId: boolean): Promise<void> {
    const issuedId = response.headers.get(DEVICE_ID_RESPONSE_HEADER);
    if (issuedId) {
      signatures.clear();
      await deviceIds.set(issuedId);
    }
    const token = response.headers.get(SET_AUTH_TOKEN_HEADER);
    if (token) {
      await tokens.set(token);
      pendingTwoFactor = null;
    }
    const pending = response.headers.get(TWO_FACTOR_PENDING_HEADER);
    if (pending) pendingTwoFactor = pending;
    if (response.status !== 401) return;
    const code = await errorCode(response);
    if (!code || !DEVICE_ERROR_CODES.has(code)) return;
    // The device was removed (or its row is gone): its session went with it.
    // Enrol again on the next sign-in; a removed device's key is retired too.
    await tokens.clear();
    signatures.clear();
    if (signedWithId) await deviceIds.clear();
    if (code === 'DEVICE_REVOKED') await retireKey();
  }

  return {
    deviceHeaders,
    wrap(fetchImpl) {
      return async (input, init) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);
        headers.delete('cookie');
        const { headers: signed, token: given } = await signedHeaders(
          request.method,
          new URL(request.url).pathname,
          true,
        );
        for (const [name, value] of Object.entries(signed)) headers.set(name, value);
        const token = given === undefined ? await tokens.get() : given;
        if (token) headers.set('authorization', `Bearer ${token}`);
        else headers.delete('authorization');
        headers.delete(TWO_FACTOR_PENDING_HEADER);
        const path = new URL(request.url).pathname;
        if (pendingTwoFactor && path.startsWith(TWO_FACTOR_PATH_PREFIX)) {
          headers.set(TWO_FACTOR_PENDING_HEADER, pendingTwoFactor);
        }
        const response = await fetchImpl(new Request(request, { headers, credentials: 'omit' }));
        await capture(response, signed[DEVICE_HEADERS.id] !== DEVICE_ENROLL_ID);
        if (response.status === CLIENT_TOO_OLD_STATUS) options.onClientTooOld?.(response);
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
      pendingTwoFactor = null;
      await tokens.clear();
    },
    deviceId: () => deviceIds.get(),
    async pairingProof(raw) {
      const code = normalizePairingCode(raw);
      if (!code) return null;
      const signer = await key();
      const timestamp = String(now());
      const signature = await signer.sign(
        devicePairingPayload({ code, timestamp, publicKey: signer.publicKey }),
      );
      return {
        code,
        publicKey: signer.publicKey,
        keyAlgorithm: signer.algorithm,
        timestamp,
        signature,
      };
    },
    async adoptPairedDevice(deviceId) {
      signatures.clear();
      await tokens.clear();
      await deviceIds.set(deviceId);
    },
  };
}

import type { DeviceKeyAlgorithm } from '@ocopus/domain/browser';
import type { DeviceIdStore, DeviceKey, DeviceKeyStore, SessionTokenStore } from './stores';

/**
 * The native shells' implementations of the bearer-transport stores
 * (TAURI-02 seam, filled by NAT-03 on Android): the session token, the device
 * signing key and the device id live in the OS keystore behind a small
 * native bridge, never in web storage.
 *
 * `NativeDeviceBridge` is the shape both shells expose. The Capacitor app
 * implements it with `@ocopus/capacitor-device` (Android Keystore, StrongBox
 * when the device has one); the Tauri app (TAURI-04) implements the same
 * shape with Rust commands (`apps/web/src/lib/native/tauri.ts`).
 * client-core never imports a shell: the app passes the bridge in.
 *
 * The private key never crosses the bridge. JS hands over the exact bytes to
 * sign (`deviceSigningPayload` / `devicePairingPayload`) and gets back a
 * base64url signature in the format the API verifies (P-256: raw `r||s`,
 * 64 bytes; Ed25519: 64 bytes).
 */

/** The device key as the native side reports it. */
export interface NativeDeviceKeyInfo {
  algorithm: DeviceKeyAlgorithm;
  /** base64 (not url) SPKI DER. */
  publicKey: string;
  /** Where the private key lives: a StrongBox / Secure Enclave chip, the TEE, or software. */
  security?: 'strongbox' | 'tee' | 'software' | 'unknown';
}

export interface NativeDeviceBridge {
  getSessionToken(): Promise<{ token: string | null }>;
  setSessionToken(options: { token: string }): Promise<void>;
  clearSessionToken(): Promise<void>;

  getDeviceId(): Promise<{ deviceId: string | null }>;
  setDeviceId(options: { deviceId: string }): Promise<void>;
  clearDeviceId(): Promise<void>;

  getDeviceKey(): Promise<{ key: NativeDeviceKeyInfo | null }>;
  createDeviceKey(): Promise<{ key: NativeDeviceKeyInfo }>;
  clearDeviceKey(): Promise<void>;
  /** base64url signature of `payload` (UTF-8) with the device key. */
  sign(options: { payload: string }): Promise<{ signature: string }>;
  /**
   * Optional: `sign` plus the session token in one call (perf plan §2.6.6),
   * under `getSessionToken`'s release rules. Rejects `GATE` when the
   * biometric gate would have to prompt. Absent on a shell that doesn't have
   * it (the deferred bridge then answers null).
   */
  signRequest?(options: {
    payload: string;
  }): Promise<{ signature: string; token: string | null } | null>;
}

export function keystoreSessionTokenStore(bridge: NativeDeviceBridge): SessionTokenStore {
  return {
    get: async () => (await bridge.getSessionToken()).token ?? null,
    set: (token) => bridge.setSessionToken({ token }),
    clear: () => bridge.clearSessionToken(),
  };
}

/**
 * The device id, read once per page and kept in step with `set`/`clear`
 * (perf plan §2.6.5): every signed request needs it, and only this page
 * writes it.
 */
export function keystoreDeviceIdStore(bridge: NativeDeviceBridge): DeviceIdStore {
  let cached: Promise<string | null> | null = null;
  return {
    get: () => {
      cached ??= bridge.getDeviceId().then(
        ({ deviceId }) => deviceId ?? null,
        (error: unknown) => {
          cached = null;
          throw error;
        },
      );
      return cached;
    },
    set: async (deviceId) => {
      cached = null;
      await bridge.setDeviceId({ deviceId });
      cached = Promise.resolve(deviceId);
    },
    clear: async () => {
      cached = null;
      await bridge.clearDeviceId();
      cached = Promise.resolve(null);
    },
  };
}

function nativeKey(bridge: NativeDeviceBridge, info: NativeDeviceKeyInfo): DeviceKey {
  const key: DeviceKey = {
    algorithm: info.algorithm,
    publicKey: info.publicKey,
    sign: async (payload) => (await bridge.sign({ payload })).signature,
  };
  if (!bridge.signRequest) return key;
  const signRequest = bridge.signRequest.bind(bridge);
  return {
    ...key,
    signRequest: async (payload) => {
      try {
        return await signRequest({ payload });
      } catch (error) {
        // The biometric gate must prompt: `sign` + `getSessionToken` do that.
        if ((error as { code?: unknown } | null)?.code === 'GATE') return null;
        throw error;
      }
    },
  };
}

/**
 * The device key in the OS keystore. `load` is cached for the page's life
 * (the public half doesn't change); `create` and `clear` reset the cache.
 */
export function keystoreDeviceKeyStore(bridge: NativeDeviceBridge): DeviceKeyStore {
  let cached: DeviceKey | null = null;
  return {
    async load() {
      if (cached) return cached;
      const { key } = await bridge.getDeviceKey();
      cached = key ? nativeKey(bridge, key) : null;
      return cached;
    },
    async create() {
      const { key } = await bridge.createDeviceKey();
      cached = nativeKey(bridge, key);
      return cached;
    },
    async clear() {
      cached = null;
      await bridge.clearDeviceKey();
    },
  };
}

/** All three stores over one bridge. */
export function keystoreStores(bridge: NativeDeviceBridge): {
  tokens: SessionTokenStore;
  keys: DeviceKeyStore;
  deviceIds: DeviceIdStore;
} {
  return {
    tokens: keystoreSessionTokenStore(bridge),
    keys: keystoreDeviceKeyStore(bridge),
    deviceIds: keystoreDeviceIdStore(bridge),
  };
}

const BRIDGE_METHODS = [
  'getSessionToken',
  'setSessionToken',
  'clearSessionToken',
  'getDeviceId',
  'setDeviceId',
  'clearDeviceId',
  'getDeviceKey',
  'createDeviceKey',
  'clearDeviceKey',
  'sign',
] as const satisfies readonly (keyof NativeDeviceBridge)[];

/** Methods a shell may not have: the deferred bridge answers null for them. */
const OPTIONAL_BRIDGE_METHODS = [
  'signRequest',
] as const satisfies readonly (keyof NativeDeviceBridge)[];

/**
 * A bridge whose implementation is loaded on first use, so the app can build
 * the transport synchronously while the shell's plugin code stays in a
 * lazily imported chunk (the plain web build never loads it). A failed load
 * is retried on the next call.
 */
export function deferredBridge(load: () => Promise<NativeDeviceBridge>): NativeDeviceBridge {
  let pending: Promise<NativeDeviceBridge> | null = null;
  const get = () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
  const bridge = {} as Record<string, (options?: unknown) => Promise<unknown>>;
  for (const method of BRIDGE_METHODS) {
    bridge[method] = async (options?: unknown) => {
      const impl = (await get()) as unknown as Record<
        (typeof BRIDGE_METHODS)[number],
        (o?: unknown) => Promise<unknown>
      >;
      return impl[method](options);
    };
  }
  for (const method of OPTIONAL_BRIDGE_METHODS) {
    bridge[method] = async (options?: unknown) => {
      const impl = (await get()) as unknown as Partial<
        Record<(typeof OPTIONAL_BRIDGE_METHODS)[number], (o?: unknown) => Promise<unknown>>
      >;
      return impl[method] ? impl[method](options) : null;
    };
  }
  return bridge as unknown as NativeDeviceBridge;
}

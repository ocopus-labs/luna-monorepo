import type { DeviceKeyAlgorithm } from '@ocopus/domain/browser';
import {
  STORAGE_KEYS,
  readStored,
  removeStored,
  writeStored,
  type StorageAreas,
} from '../storage/registry';

/**
 * Storage seams for the SPA build's device-bound bearer session (TAURI-02 on
 * top of TAURI-03). Each is an interface so the native shells can swap the
 * browser implementations for their own without touching the transport:
 *
 * - `SessionTokenStore`: the Better Auth session token. Browser storage for
 *   now (`webSessionTokenStore`); the Tauri and Capacitor shells replace it
 *   with the OS keystore (Windows Credential Manager, Android Keystore, iOS
 *   Keychain) exposed through a native bridge: `keystoreStores()` in
 *   `keystore-stores.ts` (NAT-03 on Android, TAURI-04 on Windows).
 * - `DeviceKeyStore`: the device's signing key. In a browser a non-extractable
 *   WebCrypto P-256 key kept in IndexedDB (`indexedDbDeviceKeyStore`); the
 *   shells keep the key natively (Android Keystore P-256, StrongBox when
 *   present; NAT-03) behind the same bridge.
 * - `DeviceIdStore`: the registered device id (not a secret).
 *
 * The web (cookie) build never constructs any of these: FND-FR-104 (no tokens
 * in web storage) still holds for it.
 */

export interface SessionTokenStore {
  get(): Promise<string | null>;
  set(token: string): Promise<void>;
  clear(): Promise<void>;
}

export interface DeviceIdStore {
  get(): Promise<string | null>;
  set(id: string): Promise<void>;
  clear(): Promise<void>;
}

/** A device signing key: its public half (base64 SPKI DER) and a signer. */
export interface DeviceKey {
  readonly algorithm: DeviceKeyAlgorithm;
  /** base64 (not url) SPKI DER, as `x-ocopus-device-key` carries it. */
  readonly publicKey: string;
  /** base64url signature of `payload` (UTF-8). */
  sign(payload: string): Promise<string>;
  /**
   * Optional (the Android app, perf plan §2.6.6): the signature and the
   * session token in one native call, under the token store's release rules
   * (it rejects as `tokens.get()` would). Null when the native side can't
   * answer both at once (the biometric gate must prompt): the caller falls
   * back to `sign` + `tokens.get()`.
   */
  signRequest?(payload: string): Promise<{ signature: string; token: string | null } | null>;
}

export interface DeviceKeyStore {
  /** The stored key, or null when this device has none yet. */
  load(): Promise<DeviceKey | null>;
  /** Make, store and return a new key (replacing any old one). */
  create(): Promise<DeviceKey>;
  clear(): Promise<void>;
}

// ── In-memory (tests, and a last resort when storage is blocked) ────────

export function memorySessionTokenStore(initial: string | null = null): SessionTokenStore {
  let token = initial;
  return {
    get: async () => token,
    set: async (t) => {
      token = t;
    },
    clear: async () => {
      token = null;
    },
  };
}

export function memoryDeviceIdStore(initial: string | null = null): DeviceIdStore {
  let id = initial;
  return {
    get: async () => id,
    set: async (v) => {
      id = v;
    },
    clear: async () => {
      id = null;
    },
  };
}

export function memoryDeviceKeyStore(
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): DeviceKeyStore {
  let key: DeviceKey | null = null;
  return {
    load: async () => key,
    create: async () => {
      key = await webCryptoDeviceKey(await generateDeviceKeyPair(subtle), subtle);
      return key;
    },
    clear: async () => {
      key = null;
    },
  };
}

// ── Browser storage (registry keys; interim for the token) ──────────────

/**
 * The bearer token in `localStorage` under the registry's
 * `nativeSessionToken` key (cleared by `clearUserStorage` on sign-out).
 * Only for an SPA running in a plain browser (a static host). The
 * Capacitor and Tauri apps inject
 * `keystoreSessionTokenStore` instead (NAT-03, TAURI-04).
 */
export function webSessionTokenStore(areas: StorageAreas): SessionTokenStore {
  return {
    get: async () => readStored<string>(areas, STORAGE_KEYS.nativeSessionToken),
    set: async (token) => writeStored(areas, STORAGE_KEYS.nativeSessionToken, token),
    clear: async () => removeStored(areas, STORAGE_KEYS.nativeSessionToken),
  };
}

export function webDeviceIdStore(areas: StorageAreas): DeviceIdStore {
  return {
    get: async () => readStored<string>(areas, STORAGE_KEYS.nativeDeviceId),
    set: async (id) => writeStored(areas, STORAGE_KEYS.nativeDeviceId, id),
    clear: async () => removeStored(areas, STORAGE_KEYS.nativeDeviceId),
  };
}

// ── WebCrypto P-256 keys ────────────────────────────────────────────────

const P256: EcKeyGenParams = { name: 'ECDSA', namedCurve: 'P-256' };

/**
 * A new P-256 pair with a **non-extractable** private key: script on the page
 * can sign with it but never read it out. P-256, because every browser
 * WebView has it (Ed25519 in WebCrypto is not universal yet); the API accepts
 * both (`DEVICE_KEY_ALGORITHMS`).
 */
export function generateDeviceKeyPair(
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<CryptoKeyPair> {
  return subtle.generateKey(P256, false, ['sign', 'verify']) as Promise<CryptoKeyPair>;
}

function base64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of view) s += String.fromCharCode(b);
  return btoa(s);
}

export function base64Url(bytes: ArrayBuffer | Uint8Array): string {
  return base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Wrap a stored WebCrypto pair as a `DeviceKey` (raw `r||s` signatures). */
export async function webCryptoDeviceKey(
  pair: CryptoKeyPair,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): Promise<DeviceKey> {
  const spki = await subtle.exportKey('spki', pair.publicKey);
  const publicKey = base64(spki);
  return {
    algorithm: 'p256',
    publicKey,
    async sign(payload) {
      const sig = await subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        pair.privateKey,
        new TextEncoder().encode(payload),
      );
      return base64Url(sig);
    },
  };
}

const IDB_NAME = 'ocopus-device';
const IDB_STORE = 'keys';
const IDB_KEY = 'signing';

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function openDeviceDb(factory: IDBFactory): Promise<IDBDatabase> {
  const open = factory.open(IDB_NAME, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(IDB_STORE);
  return idbRequest(open);
}

/**
 * The device key in IndexedDB as a structured-cloned `CryptoKeyPair` (the
 * private half stays non-extractable). Device scope: kept across sign-out,
 * like the device id. The Capacitor app uses `keystoreDeviceKeyStore`
 * (NAT-03), and so does the Tauri app (TAURI-04).
 */
export function indexedDbDeviceKeyStore(
  factory: IDBFactory = globalThis.indexedDB,
  subtle: SubtleCrypto = globalThis.crypto.subtle,
): DeviceKeyStore {
  let cached: DeviceKey | null = null;
  const tx = async <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> => {
    const db = await openDeviceDb(factory);
    try {
      return await idbRequest(run(db.transaction(IDB_STORE, mode).objectStore(IDB_STORE)));
    } finally {
      db.close();
    }
  };
  return {
    async load() {
      if (cached) return cached;
      const pair = await tx<CryptoKeyPair | undefined>('readonly', (s) => s.get(IDB_KEY));
      cached = pair?.privateKey && pair.publicKey ? await webCryptoDeviceKey(pair, subtle) : null;
      return cached;
    },
    async create() {
      const pair = await generateDeviceKeyPair(subtle);
      await tx('readwrite', (s) => s.put(pair, IDB_KEY));
      cached = await webCryptoDeviceKey(pair, subtle);
      return cached;
    },
    async clear() {
      cached = null;
      await tx('readwrite', (s) => s.delete(IDB_KEY));
    },
  };
}

/**
 * Value encryption for the web read cache (read-layer-brief §4.5, §9.3,
 * tauri-offline-brief §3.11): AES-GCM-256 under a per-user, **non-extractable**
 * WebCrypto key kept in IndexedDB (`device-keys`). The native stores encrypt
 * the whole database (SQLCipher) and use no value cipher.
 *
 * What it protects against: reading values through DevTools or a copied
 * profile without running our origin's code, moving a value between
 * namespaces (the AAD binds namespace + key + buster), and leftovers after an
 * interrupted wipe (deleting the key crypto-shreds them). What it does not:
 * code running in our origin (XSS can call `decrypt`), someone using the
 * unlocked browser profile, or forensic recovery of the key bytes:
 * non-extractable only blocks `exportKey`, the browser still stores the key.
 */

export interface Cipher {
  /** Key id, recorded in `StoredEntry.meta.kid`. */
  readonly id: string;
  /** `iv ‖ ciphertext ‖ tag`. */
  encrypt(plain: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
  decrypt(sealed: Uint8Array, aad: Uint8Array): Promise<Uint8Array>;
}

/** Where per-user keys live (the IndexedDB adapter's `device-keys` store). */
export interface UserKeyVault {
  get(userId: string): Promise<CryptoKey | undefined>;
  put(userId: string, key: CryptoKey): Promise<void>;
  delete(userId: string): Promise<void>;
}

const IV_BYTES = 12;

function subtle(): SubtleCrypto | null {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  return c?.subtle ?? null;
}

/** Whether WebCrypto is usable here (a secure context; not some old WebViews). */
export function webCryptoAvailable(): boolean {
  return subtle() !== null;
}

/** A fresh AES-GCM-256 key that can encrypt and decrypt but never be exported. */
export async function generateValueKey(): Promise<CryptoKey> {
  const s = subtle();
  if (!s) throw new Error('WebCrypto is unavailable');
  return s.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** AES-GCM over one key. */
export function aesGcmCipher(key: CryptoKey, id: string): Cipher {
  const s = subtle();
  if (!s) throw new Error('WebCrypto is unavailable');
  return {
    id,
    async encrypt(plain, aad) {
      const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
      const ct = new Uint8Array(
        await s.encrypt(
          { name: 'AES-GCM', iv, additionalData: aad as BufferSource },
          key,
          plain as BufferSource,
        ),
      );
      const out = new Uint8Array(IV_BYTES + ct.byteLength);
      out.set(iv, 0);
      out.set(ct, IV_BYTES);
      return out;
    },
    async decrypt(sealed, aad) {
      if (sealed.byteLength <= IV_BYTES) throw new Error('Sealed value is too short');
      const iv = sealed.subarray(0, IV_BYTES);
      const ct = sealed.subarray(IV_BYTES);
      return new Uint8Array(
        await s.decrypt(
          { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
          key,
          ct as BufferSource,
        ),
      );
    },
  };
}

/** Resolves the value cipher for a user, or `null` (store values as plain JSON). */
export type CipherProvider = (userId: string) => Promise<Cipher | null>;

/**
 * Per-user ciphers backed by a key vault: the first call for a user loads
 * their key or makes one. `forget` drops the cached cipher (after a wipe
 * deleted the key). A vault failure degrades to `null`, and the read cache
 * then skips persisting rather than writing plain values on a store that
 * promised encryption (see `ReadCache`).
 */
export function vaultCipherProvider(vault: UserKeyVault): CipherProvider & {
  forget(userId?: string): void;
} {
  const cache = new Map<string, Promise<Cipher | null>>();
  const provider = ((userId: string) => {
    let hit = cache.get(userId);
    if (!hit) {
      hit = (async () => {
        if (!webCryptoAvailable()) return null;
        try {
          let key = await vault.get(userId);
          if (!key) {
            key = await generateValueKey();
            await vault.put(userId, key);
          }
          return aesGcmCipher(key, `u1:${userId}`);
        } catch {
          return null;
        }
      })();
      cache.set(userId, hit);
      // A failure is not cached: the next write retries.
      void hit.then((c) => {
        if (!c) cache.delete(userId);
      });
    }
    return hit;
  }) as CipherProvider & { forget(userId?: string): void };
  provider.forget = (userId?: string) => {
    if (userId === undefined) cache.clear();
    else cache.delete(userId);
  };
  return provider;
}

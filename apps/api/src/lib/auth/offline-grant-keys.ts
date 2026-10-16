import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'crypto';
import {
  OFFLINE_GRANT_ALG,
  OFFLINE_GRANT_KID_RE,
  OFFLINE_GRANT_TYPE,
  offlineGrantSigningInput,
  type OfflineGrantClaims,
  type OfflineGrantHeader,
  type OfflineGrantPublicKey,
} from '@ocopus/domain';

/**
 * The offline grant signing keys (OFF-02b, offline-write-brief §6.3).
 *
 * - `OFFLINE_GRANT_SIGNING_KEY` (secret): the active Ed25519 private key,
 *   `<kid>:<base64 PKCS#8 DER>`. Comes from the secrets manager only; never
 *   committed, never logged, never returned.
 * - `OFFLINE_GRANT_VERIFY_KEYS` (public, optional): extra keys still to be
 *   accepted, comma-separated `<kid>:<base64 SPKI DER>` (or the base64url raw
 *   32-byte key). Rotation: add the NEXT key here a release ahead so apps
 *   learn it; then make it the signing key and move the OLD public key here
 *   until every grant it signed has expired (the window is at most 5 days);
 *   then drop it.
 *
 * `GET /devices/grant-keys` publishes the signing key's public half plus
 * these. Outside production, with no signing key configured, a throwaway key
 * is generated per process (`dev-…` kid) so development and tests work
 * without any secret; production then refuses to issue grants
 * (`OFFLINE_GRANT_UNAVAILABLE`) instead.
 *
 * Generate a key pair (prints the env value and the public key):
 *   node -e "const c=require('crypto');const k=c.generateKeyPairSync('ed25519');console.log('OFFLINE_GRANT_SIGNING_KEY=<kid>:'+k.privateKey.export({type:'pkcs8',format:'der'}).toString('base64'));console.log('public: <kid>:'+k.publicKey.export({type:'spki',format:'der'}).toString('base64'))"
 */
export const OFFLINE_GRANT_SIGNING_KEY_ENV = 'OFFLINE_GRANT_SIGNING_KEY';
/** DI token for the signing keyring (OfflineModule provides it; LAN-01's sync receipts use it too). */
export const OFFLINE_GRANT_KEYRING = Symbol('OFFLINE_GRANT_KEYRING');
export const OFFLINE_GRANT_VERIFY_KEYS_ENV = 'OFFLINE_GRANT_VERIFY_KEYS';

export interface OfflineGrantSigningKey {
  kid: string;
  privateKey: KeyObject;
  publicKey: OfflineGrantPublicKey;
}

export interface OfflineGrantKeyring {
  /** Null: grants can't be issued (production without a configured key). */
  signing: OfflineGrantSigningKey | null;
  /** Keys clients should accept, the signing key's first. */
  published: OfflineGrantPublicKey[];
  /** A per-process development key (not production). */
  ephemeral: boolean;
  /** Configuration problems, for a boot warning (never contains key material). */
  problems: string[];
}

/** JWK-shaped public key from a Node Ed25519 key object, or null. */
export function toPublicJwk(
  kid: string,
  key: KeyObject,
): OfflineGrantPublicKey | null {
  if (key.asymmetricKeyType !== 'ed25519') return null;
  const jwk = key.export({ format: 'jwk' }) as { x?: string };
  if (!jwk.x) return null;
  return { kid, kty: 'OKP', crv: 'Ed25519', alg: OFFLINE_GRANT_ALG, x: jwk.x };
}

function splitKid(entry: string): [string, string] | null {
  const i = entry.indexOf(':');
  if (i <= 0) return null;
  const kid = entry.slice(0, i).trim();
  const material = entry.slice(i + 1).trim();
  if (!OFFLINE_GRANT_KID_RE.test(kid) || !material) return null;
  return [kid, material];
}

/** `<kid>:<base64 PKCS#8 DER>` → the signing key, or null when invalid. */
export function parseSigningKey(value: string): OfflineGrantSigningKey | null {
  const parts = splitKid(value);
  if (!parts) return null;
  const [kid, material] = parts;
  try {
    const privateKey = createPrivateKey({
      key: Buffer.from(material, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
    if (privateKey.asymmetricKeyType !== 'ed25519') return null;
    const publicKey = toPublicJwk(kid, createPublicKey(privateKey));
    return publicKey ? { kid, privateKey, publicKey } : null;
  } catch {
    return null;
  }
}

/** One `<kid>:<base64 SPKI DER | base64url raw>` entry → a public key, or null. */
export function parseVerifyKey(entry: string): OfflineGrantPublicKey | null {
  const parts = splitKid(entry);
  if (!parts) return null;
  const [kid, material] = parts;
  try {
    const raw = Buffer.from(material, 'base64url');
    if (raw.length === 32 && /^[A-Za-z0-9_-]{43}$/.test(material)) {
      return {
        kid,
        kty: 'OKP',
        crv: 'Ed25519',
        alg: OFFLINE_GRANT_ALG,
        x: material,
      };
    }
    const key = createPublicKey({
      key: Buffer.from(material, 'base64'),
      format: 'der',
      type: 'spki',
    });
    return toPublicJwk(kid, key);
  } catch {
    return null;
  }
}

export function loadOfflineGrantKeyring(
  read: (name: string) => string | undefined,
  production: boolean,
): OfflineGrantKeyring {
  const problems: string[] = [];
  let signing: OfflineGrantSigningKey | null = null;
  let ephemeral = false;

  const configured = read(OFFLINE_GRANT_SIGNING_KEY_ENV)?.trim();
  if (configured) {
    signing = parseSigningKey(configured);
    if (!signing) {
      problems.push(
        `${OFFLINE_GRANT_SIGNING_KEY_ENV} is not "<kid>:<base64 PKCS#8 DER Ed25519 key>"; offline grants are disabled.`,
      );
    }
  } else if (!production) {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const kid = `dev-${randomBytes(4).toString('hex')}`;
    const jwk = toPublicJwk(kid, publicKey);
    if (jwk) {
      signing = { kid, privateKey, publicKey: jwk };
      ephemeral = true;
    }
  } else {
    problems.push(
      `${OFFLINE_GRANT_SIGNING_KEY_ENV} is not set; offline grants are disabled.`,
    );
  }

  const published: OfflineGrantPublicKey[] = signing ? [signing.publicKey] : [];
  const extra = read(OFFLINE_GRANT_VERIFY_KEYS_ENV)?.trim();
  if (extra) {
    for (const entry of extra.split(',')) {
      if (!entry.trim()) continue;
      const key = parseVerifyKey(entry);
      if (!key) {
        problems.push(
          `${OFFLINE_GRANT_VERIFY_KEYS_ENV}: an entry is not "<kid>:<base64 SPKI>"; skipped.`,
        );
        continue;
      }
      const same = published.find((k) => k.kid === key.kid);
      if (same) {
        if (same.x !== key.x) {
          problems.push(
            `${OFFLINE_GRANT_VERIFY_KEYS_ENV}: kid "${key.kid}" is already used by another key; skipped.`,
          );
        }
        continue;
      }
      published.push(key);
    }
  }
  return { signing, published, ephemeral, problems };
}

/** Sign claims into a compact JWS (`EdDSA`) under the active key. */
export function signOfflineGrant(
  claims: OfflineGrantClaims,
  key: Pick<OfflineGrantSigningKey, 'kid' | 'privateKey'>,
): string {
  const header: OfflineGrantHeader = {
    alg: OFFLINE_GRANT_ALG,
    kid: key.kid,
    typ: OFFLINE_GRANT_TYPE,
  };
  const input = offlineGrantSigningInput(header, claims);
  const signature = sign(null, Buffer.from(input, 'utf8'), key.privateKey);
  return `${input}.${signature.toString('base64url')}`;
}

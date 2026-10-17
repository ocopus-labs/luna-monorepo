/**
 * Field-level AES-256-GCM encryption for PII fields, with key versioning
 * (compliance PR-2, docs/compliance/key-rotation.md).
 *
 * Envelope written today: `v1:<kid>:<iv>:<authTag>:<ciphertext>` (base64
 * parts). `kid` is 8 hex chars of a SHA-256 over the key (never the key
 * itself), so a value names the key that sealed it. Legacy envelopes
 * `iv:authTag:ciphertext` (no prefix) still decrypt, trying the current key
 * and then every previous one.
 *
 * Blind index: HMAC-SHA256 for searchable encrypted fields. Version 1 (the
 * default) is the bare hex digest; after a rotation it is `b<N>:<hex>`, and
 * lookups try the current version then the previous one
 * (`blindIndexCandidates`).
 *
 * Env vars:
 *   FIELD_ENCRYPTION_KEY        — 64-char hex (32 bytes): the key new values use
 *   FIELD_ENCRYPTION_KEYS       — optional, comma-separated 64-char hex keys
 *                                 still accepted for decryption (previous keys)
 *   FIELD_ENCRYPTION_SUBKEY_KID — optional kid of the key `deriveSubkey` uses
 *                                 (pin it to the old key during a rotation so
 *                                 coupon/QR HMACs stay stable)
 *   BLIND_INDEX_KEY             — HMAC key for search indexes (≥32 chars)
 *   BLIND_INDEX_KEY_VERSION     — optional integer ≥1 (default 1)
 *   BLIND_INDEX_KEY_PREVIOUS    — optional previous HMAC key (version N-1)
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'crypto';
import { Logger } from '@nestjs/common';

const ALGORITHM = 'aes-256-gcm';
const ENVELOPE_VERSION = 'v1';
const logger = new Logger('FieldEncryption');

const HEX64 = /^[0-9a-fA-F]{64}$/;

function getEncryptionKey(): Buffer {
  const hex = process.env.FIELD_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error(
      'FIELD_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)',
    );
  }
  return Buffer.from(hex, 'hex');
}

/** The key id an envelope carries: 8 hex chars of SHA-256 over the key. */
export function keyIdOf(key: Buffer): string {
  return createHash('sha256')
    .update('ocopus-field-kid\0')
    .update(key)
    .digest('hex')
    .slice(0, 8);
}

interface KeyringEntry {
  kid: string;
  key: Buffer;
}

/**
 * Every key that may decrypt: the current one first, then the previous keys
 * from FIELD_ENCRYPTION_KEYS (deduplicated; a malformed entry is refused).
 */
function keyring(): KeyringEntry[] {
  const current = getEncryptionKey();
  const out: KeyringEntry[] = [{ kid: keyIdOf(current), key: current }];
  for (const raw of (process.env.FIELD_ENCRYPTION_KEYS ?? '').split(',')) {
    const hex = raw.trim();
    if (!hex) continue;
    if (!HEX64.test(hex)) {
      throw new Error(
        'FIELD_ENCRYPTION_KEYS must be comma-separated 64-character hex keys',
      );
    }
    const key = Buffer.from(hex, 'hex');
    const kid = keyIdOf(key);
    if (!out.some((e) => e.kid === kid)) out.push({ kid, key });
  }
  return out;
}

/** The kid new values are sealed with ('' when encryption is off). */
export function currentKeyId(): string {
  return isEncryptionEnabled() ? keyIdOf(getEncryptionKey()) : '';
}

/** The kids of every key that can decrypt (current first). For ops output. */
export function keyringIds(): string[] {
  return isEncryptionEnabled() ? keyring().map((e) => e.kid) : [];
}

function getBlindIndexKey(): string {
  const key = process.env.BLIND_INDEX_KEY;
  if (!key || key.length < 32) {
    throw new Error('BLIND_INDEX_KEY must be at least 32 characters');
  }
  return key;
}

/**
 * Check if encryption keys are configured. Returns false if not,
 * allowing graceful fallback to plaintext in development.
 */
export function isEncryptionEnabled(): boolean {
  return !!(
    process.env.FIELD_ENCRYPTION_KEY &&
    process.env.FIELD_ENCRYPTION_KEY.length === 64
  );
}

/**
 * Encrypt a plaintext string with the current key. Returns
 * `v1:<kid>:<iv>:<tag>:<ciphertext>` (base64 parts).
 */
export function encryptField(plaintext: string): string {
  if (!isEncryptionEnabled()) {
    // In production, never silently persist PII as plaintext — fail loudly.
    // Dev keeps the plaintext convenience when no key is configured.
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'FIELD_ENCRYPTION_KEY is not configured — refusing to store PII as plaintext in production',
      );
    }
    return plaintext;
  }

  const key = getEncryptionKey();
  const iv = randomBytes(16);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return `${ENVELOPE_VERSION}:${keyIdOf(key)}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
const KID = /^[0-9a-f]{8}$/;

interface ParsedEnvelope {
  kid: string | null;
  iv: Buffer;
  tag: Buffer;
  data: Buffer;
}

function parseEnvelope(value: unknown): ParsedEnvelope | null {
  if (typeof value !== 'string') return null;
  const parts = value.split(':');
  let kid: string | null = null;
  let body: string[];
  if (parts.length === 5) {
    if (parts[0] !== ENVELOPE_VERSION || !KID.test(parts[1])) return null;
    kid = parts[1];
    body = parts.slice(2);
  } else if (parts.length === 3) {
    body = parts;
  } else {
    return null;
  }
  const [ivB64, tagB64, dataB64] = body;
  if (!ivB64 || !tagB64) return null;
  if (!B64.test(ivB64) || !B64.test(tagB64) || !B64.test(dataB64)) {
    return null;
  }
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  if (iv.length !== 16 || tag.length !== 16) return null;
  return { kid, iv, tag, data: Buffer.from(dataB64, 'base64') };
}

/**
 * True when `value` has the shape encryptField produces: the versioned
 * `v1:<kid>:iv:tag:ct` or the legacy `iv:tag:ct`, with an IV and an auth tag
 * of 16 bytes each. Plaintext that merely contains a colon (a legacy row, an
 * address) is not an envelope.
 */
export function isCiphertextEnvelope(value: string): boolean {
  return parseEnvelope(value) !== null;
}

/** The kid of a versioned envelope, or null (legacy or not an envelope). */
export function envelopeKeyId(value: string): string | null {
  return parseEnvelope(value)?.kid ?? null;
}

/**
 * True when an envelope is not sealed with the current key (a legacy
 * un-prefixed value, or another kid): the rekey script re-encrypts these.
 */
export function needsRekey(value: string): boolean {
  if (!isEncryptionEnabled()) return false;
  const env = parseEnvelope(value);
  if (!env) return false;
  return env.kid !== keyIdOf(getEncryptionKey());
}

function tryDecrypt(env: ParsedEnvelope, key: Buffer): string | null {
  try {
    const decipher = createDecipheriv(ALGORITHM, key, env.iv);
    decipher.setAuthTag(env.tag);
    return (
      decipher.update(env.data, undefined, 'utf8') + decipher.final('utf8')
    );
  } catch {
    return null;
  }
}

/**
 * Decrypt an envelope with whichever keyring key sealed it, or null when no
 * key opens it. A versioned envelope goes to the key with its kid; a legacy
 * one tries the current key, then each previous key.
 */
function openEnvelope(env: ParsedEnvelope): string | null {
  const ring = keyring();
  if (env.kid) {
    const entry = ring.find((e) => e.kid === env.kid);
    return entry ? tryDecrypt(env, entry.key) : null;
  }
  for (const entry of ring) {
    const out = tryDecrypt(env, entry.key);
    if (out !== null) return out;
  }
  return null;
}

let decryptFailures = 0;

/** Failed decrypts since boot (BE-CUS-49). For health/metrics and tests. */
export function getPiiDecryptFailureCount(): number {
  return decryptFailures;
}

/** Test-only reset of the failure counter. */
export function resetPiiDecryptFailureCount(): void {
  decryptFailures = 0;
}

/**
 * Decrypt an encrypted field. Returns the original plaintext.
 *
 * A value that isn't a ciphertext envelope is returned as-is (plaintext rows
 * from before encryption). An envelope that no keyring key opens (unknown
 * kid, tampered tag) is counted and logged as `PII_DECRYPT_FAILED` with no
 * value at all, then returns `''` in production — never the ciphertext — and
 * the original value elsewhere for dev compatibility (BE-CUS-49).
 */
export function decryptField(value: string): string {
  if (!isEncryptionEnabled()) return value;
  const env = parseEnvelope(value);
  if (!env) return value; // plaintext — not yet encrypted

  const out = openEnvelope(env);
  if (out !== null) return out;
  decryptFailures += 1;
  logger.warn(
    `PII_DECRYPT_FAILED: a field failed to decrypt (${decryptFailures} since boot)`,
  );
  return process.env.NODE_ENV === 'production' ? '' : value;
}

/**
 * Re-encrypt an envelope under the current key. Returns the new envelope, or
 * null when nothing should change: not an envelope, already current, or no
 * key opens it (that row is left alone and reported, never overwritten).
 */
export function rekeyField(value: string): string | null {
  if (!needsRekey(value)) return null;
  const env = parseEnvelope(value);
  if (!env) return null;
  const plain = openEnvelope(env);
  if (plain === null) return null;
  return encryptField(plain);
}

function blindIndexVersion(): number {
  const raw = process.env.BLIND_INDEX_KEY_VERSION;
  if (!raw) return 1;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error('BLIND_INDEX_KEY_VERSION must be an integer >= 1');
  }
  return n;
}

function formatIndex(version: number, key: string, value: string): string {
  const hex = createHmac('sha256', key)
    .update(value.toLowerCase().trim())
    .digest('hex');
  return version === 1 ? hex : `b${version}:${hex}`;
}

/**
 * Generate a blind index (HMAC-SHA256) for searchable encrypted fields under
 * the current blind-index key. Always normalizes to lowercase and trims
 * whitespace. Version 1 is the bare hex digest; later versions carry a
 * `b<N>:` prefix so a stale index is recognisable.
 */
export function blindIndex(value: string): string {
  if (!process.env.BLIND_INDEX_KEY) return '';
  return formatIndex(blindIndexVersion(), getBlindIndexKey(), value);
}

/**
 * Every index a stored row may hold for `value` during a blind-index
 * rotation: the current version first, then the previous version (under
 * BLIND_INDEX_KEY_PREVIOUS) until the rekey script has rewritten every row.
 * `[]` with no key.
 */
export function blindIndexCandidates(value: string): string[] {
  const current = blindIndex(value);
  if (!current) return [];
  const prevKey = process.env.BLIND_INDEX_KEY_PREVIOUS;
  const version = blindIndexVersion();
  if (!prevKey || version < 2) return [current];
  const previous = formatIndex(version - 1, prevKey, value);
  return previous === current ? [current] : [current, previous];
}

/** True when a stored index is not in the current version's format. */
export function isStaleBlindIndex(index: string | null | undefined): boolean {
  if (!index || !process.env.BLIND_INDEX_KEY) return false;
  const version = blindIndexVersion();
  if (version === 1) return !/^[0-9a-f]{64}$/.test(index);
  return !index.startsWith(`b${version}:`);
}

/**
 * A Prisma string filter over a blind-index column: equality with one
 * candidate (the usual case), `in` during a rotation.
 */
export function blindIndexFilter(
  candidates: string[],
): string | { in: string[] } {
  return candidates.length === 1 ? candidates[0] : { in: candidates };
}

/**
 * Encrypt a JSON object field (address, customerInfo, etc.)
 */
export function encryptJsonField(obj: unknown): string {
  return encryptField(JSON.stringify(obj));
}

/**
 * Decrypt a JSON object field. Returns parsed object.
 * If value is already an object (not yet encrypted), returns as-is.
 */
export function decryptJsonField<T = unknown>(value: unknown): T {
  if (typeof value === 'object' && value !== null) return value as T;
  if (typeof value !== 'string') return value as T;
  const decrypted = decryptField(value);
  try {
    return JSON.parse(decrypted) as T;
  } catch {
    return decrypted as T;
  }
}

/**
 * A purpose-bound 32-byte subkey derived via HKDF (SHA-256, `info` names the
 * purpose, e.g. `coupon-customer-key-v1`). Lets a feature have its own HMAC
 * key without a new env var, and keeps that key independent of
 * BLIND_INDEX_KEY. Derived from FIELD_ENCRYPTION_KEY, or from the keyring key
 * FIELD_ENCRYPTION_SUBKEY_KID names (so a rotation doesn't reset coupon
 * limits or QR device hashes). Throws if FIELD_ENCRYPTION_KEY is unset.
 */
export function deriveSubkey(info: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', subkeyRoot(), Buffer.alloc(0), info, 32),
  );
}

function subkeyRoot(): Buffer {
  const pinned = process.env.FIELD_ENCRYPTION_SUBKEY_KID?.trim();
  if (!pinned) return getEncryptionKey();
  const entry = keyring().find((e) => e.kid === pinned);
  if (!entry) {
    throw new Error(
      'FIELD_ENCRYPTION_SUBKEY_KID names no key in FIELD_ENCRYPTION_KEY(S)',
    );
  }
  return entry.key;
}

/**
 * Boot check of the rotation settings (docs/compliance/key-rotation.md):
 * every FIELD_ENCRYPTION_KEYS entry is 64 hex, FIELD_ENCRYPTION_SUBKEY_KID
 * names a configured key, BLIND_INDEX_KEY_VERSION is an integer ≥ 1 and
 * BLIND_INDEX_KEY_PREVIOUS is long enough. Throws naming the setting, never
 * a key. A no-op with encryption off.
 */
export function assertKeyRotationConfig(): void {
  if (isEncryptionEnabled()) {
    keyring();
    subkeyRoot();
  }
  if (process.env.BLIND_INDEX_KEY) {
    blindIndexVersion();
    const prev = process.env.BLIND_INDEX_KEY_PREVIOUS;
    if (prev && prev.length < 32) {
      throw new Error(
        'BLIND_INDEX_KEY_PREVIOUS must be at least 32 characters',
      );
    }
  }
}

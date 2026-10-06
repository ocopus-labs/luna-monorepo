/**
 * Field-level AES-256-GCM encryption for PII fields.
 *
 * Encrypted format: iv:authTag:ciphertext (all base64)
 * Blind index: HMAC-SHA256 hash for searchable encrypted fields.
 *
 * Env vars:
 *   FIELD_ENCRYPTION_KEY — 64-char hex (32 bytes for AES-256)
 *   BLIND_INDEX_KEY      — 64-char hex (HMAC key for search indexes)
 */

import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
} from 'crypto';

const ALGORITHM = 'aes-256-gcm';

function getEncryptionKey(): Buffer {
  const hex = process.env.FIELD_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error(
      'FIELD_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)',
    );
  }
  return Buffer.from(hex, 'hex');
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
 * Encrypt a plaintext string. Returns iv:tag:ciphertext in base64.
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

  return `${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt an encrypted field. Returns the original plaintext.
 * If the value doesn't look encrypted (no colons), returns as-is (migration compat).
 */
export function decryptField(value: string): string {
  if (!isEncryptionEnabled()) return value;
  if (!value.includes(':')) return value; // plaintext — not yet encrypted

  try {
    const [ivB64, tagB64, dataB64] = value.split(':');
    const key = getEncryptionKey();
    const iv = Buffer.from(ivB64, 'base64');
    const tag = Buffer.from(tagB64, 'base64');
    const data = Buffer.from(dataB64, 'base64');
    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(data, undefined, 'utf8') + decipher.final('utf8');
  } catch {
    // If decryption fails, return original (may be plaintext from before encryption)
    return value;
  }
}

/**
 * Generate a blind index (HMAC-SHA256) for searchable encrypted fields.
 * Always normalizes to lowercase and trims whitespace.
 */
export function blindIndex(value: string): string {
  if (!process.env.BLIND_INDEX_KEY) return '';
  return createHmac('sha256', getBlindIndexKey())
    .update(value.toLowerCase().trim())
    .digest('hex');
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
 * A purpose-bound 32-byte subkey derived from FIELD_ENCRYPTION_KEY via HKDF
 * (SHA-256, `info` names the purpose, e.g. `coupon-customer-key-v1`). Lets a
 * feature have its own HMAC key without a new env var, and keeps that key
 * independent of BLIND_INDEX_KEY. Throws if FIELD_ENCRYPTION_KEY is unset.
 */
export function deriveSubkey(info: string): Buffer {
  return Buffer.from(
    hkdfSync('sha256', getEncryptionKey(), Buffer.alloc(0), info, 32),
  );
}

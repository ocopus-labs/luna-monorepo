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
import { Logger } from '@nestjs/common';

const ALGORITHM = 'aes-256-gcm';
const logger = new Logger('FieldEncryption');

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

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/**
 * True when `value` has the shape encryptField produces: three base64 parts
 * joined by `:`, an IV and an auth tag of 16 bytes each. Plaintext that
 * merely contains a colon (a legacy row, an address) is not an envelope.
 */
export function isCiphertextEnvelope(value: string): boolean {
  if (typeof value !== 'string') return false;
  const parts = value.split(':');
  if (parts.length !== 3) return false;
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64) return false;
  if (!B64.test(ivB64) || !B64.test(tagB64) || !B64.test(dataB64)) {
    return false;
  }
  return (
    Buffer.from(ivB64, 'base64').length === 16 &&
    Buffer.from(tagB64, 'base64').length === 16
  );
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
 * from before encryption). An envelope that fails to decrypt (wrong key,
 * tampered tag) is counted and logged as `PII_DECRYPT_FAILED` with no value
 * at all, then returns `''` in production — never the ciphertext — and the
 * original value elsewhere for dev compatibility (BE-CUS-49).
 */
export function decryptField(value: string): string {
  if (!isEncryptionEnabled()) return value;
  if (!isCiphertextEnvelope(value)) return value; // plaintext — not yet encrypted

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
    decryptFailures += 1;
    logger.warn(
      `PII_DECRYPT_FAILED: a field failed to decrypt (${decryptFailures} since boot)`,
    );
    return process.env.NODE_ENV === 'production' ? '' : value;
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

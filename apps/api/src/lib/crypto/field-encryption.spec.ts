import { Logger } from '@nestjs/common';
import {
  blindIndex,
  decryptField,
  encryptField,
  getPiiDecryptFailureCount,
  isCiphertextEnvelope,
  resetPiiDecryptFailureCount,
} from './field-encryption';

const TEST_ENC_KEY = '0123456789abcdef'.repeat(4); // 64 hex chars
const OTHER_ENC_KEY = 'fedcba9876543210'.repeat(4);
const TEST_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';

describe('field-encryption (keys on)', () => {
  const saved = {
    FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
    BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
    NODE_ENV: process.env.NODE_ENV,
  };
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.BLIND_INDEX_KEY = TEST_INDEX_KEY;
    resetPiiDecryptFailureCount();
    warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('round-trips a value', () => {
    const ct = encryptField('+919876543210');
    expect(ct).not.toContain('9876543210');
    expect(isCiphertextEnvelope(ct)).toBe(true);
    expect(decryptField(ct)).toBe('+919876543210');
    expect(blindIndex('+919876543210')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('round-trips an empty string', () => {
    const ct = encryptField('');
    expect(isCiphertextEnvelope(ct)).toBe(true);
    expect(decryptField(ct)).toBe('');
  });

  describe('isCiphertextEnvelope', () => {
    it('rejects plaintext, including plaintext with colons', () => {
      expect(isCiphertextEnvelope('+919876543210')).toBe(false);
      expect(isCiphertextEnvelope('12:30 pm')).toBe(false);
      expect(isCiphertextEnvelope('a:b:c')).toBe(false);
      expect(isCiphertextEnvelope('Flat 4: Block B: MG Road')).toBe(false);
      expect(isCiphertextEnvelope('')).toBe(false);
    });

    it('rejects an IV or tag of the wrong length', () => {
      const short = Buffer.alloc(8).toString('base64');
      const ok = Buffer.alloc(16).toString('base64');
      expect(isCiphertextEnvelope(`${short}:${ok}:AAAA`)).toBe(false);
      expect(isCiphertextEnvelope(`${ok}:${short}:AAAA`)).toBe(false);
      expect(isCiphertextEnvelope(`${ok}:${ok}:AAAA`)).toBe(true);
    });
  });

  it('passes plaintext legacy values through untouched without counting a failure', () => {
    expect(decryptField('Flat 4: Block B')).toBe('Flat 4: Block B');
    expect(getPiiDecryptFailureCount()).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  describe('failed decrypt (BE-CUS-49)', () => {
    const encryptWithOtherKey = (plain: string) => {
      process.env.FIELD_ENCRYPTION_KEY = OTHER_ENC_KEY;
      const ct = encryptField(plain);
      process.env.FIELD_ENCRYPTION_KEY = TEST_ENC_KEY;
      return ct;
    };

    it('returns empty string in production, never the ciphertext', () => {
      process.env.NODE_ENV = 'production';
      const ct = encryptWithOtherKey('+919876543210');
      expect(decryptField(ct)).toBe('');
      expect(getPiiDecryptFailureCount()).toBe(1);
    });

    it('returns the original value outside production', () => {
      process.env.NODE_ENV = 'development';
      const ct = encryptWithOtherKey('+919876543210');
      expect(decryptField(ct)).toBe(ct);
      expect(getPiiDecryptFailureCount()).toBe(1);
    });

    it('logs PII_DECRYPT_FAILED with neither the ciphertext nor the plaintext', () => {
      process.env.NODE_ENV = 'production';
      const ct = encryptWithOtherKey('+919876543210');
      decryptField(ct);
      decryptField(ct);
      expect(getPiiDecryptFailureCount()).toBe(2);
      expect(warnSpy).toHaveBeenCalledTimes(2);
      const logged = warnSpy.mock.calls.flat().map(String).join('\n');
      expect(logged).toContain('PII_DECRYPT_FAILED');
      expect(logged).not.toContain(ct);
      for (const part of ct.split(':')) expect(logged).not.toContain(part);
      expect(logged).not.toContain('9876543210');
    });

    it('treats a tampered tag as a failure', () => {
      process.env.NODE_ENV = 'production';
      const [iv, , data] = encryptField('secret').split(':');
      const badTag = Buffer.alloc(16, 1).toString('base64');
      expect(decryptField(`${iv}:${badTag}:${data}`)).toBe('');
      expect(getPiiDecryptFailureCount()).toBe(1);
    });
  });
});

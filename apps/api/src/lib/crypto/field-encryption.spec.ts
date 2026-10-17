import { Logger } from '@nestjs/common';
import { createCipheriv, randomBytes } from 'crypto';
import {
  blindIndex,
  blindIndexCandidates,
  blindIndexFilter,
  currentKeyId,
  decryptField,
  deriveSubkey,
  encryptField,
  envelopeKeyId,
  getPiiDecryptFailureCount,
  isCiphertextEnvelope,
  isStaleBlindIndex,
  keyringIds,
  needsRekey,
  rekeyField,
  resetPiiDecryptFailureCount,
  assertKeyRotationConfig,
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
      const [v, kid, iv, , data] = encryptField('secret').split(':');
      const badTag = Buffer.alloc(16, 1).toString('base64');
      expect(decryptField(`${v}:${kid}:${iv}:${badTag}:${data}`)).toBe('');
      expect(decryptField(`${iv}:${badTag}:${data}`)).toBe('');
      expect(getPiiDecryptFailureCount()).toBe(2);
    });
  });
});

/** The legacy `iv:tag:ct` envelope, as written before PR-2. */
function legacyEnvelope(plain: string, hexKey: string): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(hexKey, 'hex'), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${ct.toString('base64')}`;
}

describe('key versioning (compliance PR-2)', () => {
  const KEYS = [
    'FIELD_ENCRYPTION_KEY',
    'FIELD_ENCRYPTION_KEYS',
    'FIELD_ENCRYPTION_SUBKEY_KID',
    'BLIND_INDEX_KEY',
    'BLIND_INDEX_KEY_VERSION',
    'BLIND_INDEX_KEY_PREVIOUS',
    'NODE_ENV',
  ] as const;
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  // Generated per run: no real key material in the repo.
  const OLD = randomBytes(32).toString('hex');
  const NEW = randomBytes(32).toString('hex');
  const OLD_INDEX = randomBytes(24).toString('hex');
  const NEW_INDEX = randomBytes(24).toString('hex');

  beforeEach(() => {
    for (const k of KEYS) delete process.env[k];
    process.env.FIELD_ENCRYPTION_KEY = OLD;
    process.env.BLIND_INDEX_KEY = OLD_INDEX;
    resetPiiDecryptFailureCount();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('assertKeyRotationConfig fails boot on malformed rotation settings', () => {
    expect(() => assertKeyRotationConfig()).not.toThrow();
    process.env.FIELD_ENCRYPTION_KEYS = `${NEW},not-hex`;
    expect(() => assertKeyRotationConfig()).toThrow(/FIELD_ENCRYPTION_KEYS/);
    process.env.FIELD_ENCRYPTION_KEYS = NEW;
    process.env.FIELD_ENCRYPTION_SUBKEY_KID = '00000000';
    expect(() => assertKeyRotationConfig()).toThrow(
      /FIELD_ENCRYPTION_SUBKEY_KID/,
    );
    delete process.env.FIELD_ENCRYPTION_SUBKEY_KID;
    process.env.BLIND_INDEX_KEY_VERSION = '0';
    expect(() => assertKeyRotationConfig()).toThrow(/BLIND_INDEX_KEY_VERSION/);
    process.env.BLIND_INDEX_KEY_VERSION = '2';
    process.env.BLIND_INDEX_KEY_PREVIOUS = 'short';
    expect(() => assertKeyRotationConfig()).toThrow(/BLIND_INDEX_KEY_PREVIOUS/);
    process.env.BLIND_INDEX_KEY_PREVIOUS = NEW_INDEX;
    expect(() => assertKeyRotationConfig()).not.toThrow();
  });

  it('writes v1:<kid>:iv:tag:ct with the current key id, never the key', () => {
    const ct = encryptField('+919876543210');
    const parts = ct.split(':');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('v1');
    expect(parts[1]).toBe(currentKeyId());
    expect(parts[1]).toMatch(/^[0-9a-f]{8}$/);
    expect(ct).not.toContain(OLD);
    expect(envelopeKeyId(ct)).toBe(currentKeyId());
  });

  it('still reads legacy un-prefixed envelopes', () => {
    const legacy = legacyEnvelope('+919876543210', OLD);
    expect(isCiphertextEnvelope(legacy)).toBe(true);
    expect(envelopeKeyId(legacy)).toBeNull();
    expect(decryptField(legacy)).toBe('+919876543210');
  });

  it('decrypts values sealed with a previous key listed in FIELD_ENCRYPTION_KEYS', () => {
    const v1Old = encryptField('old-versioned');
    const legacyOld = legacyEnvelope('old-legacy', OLD);
    process.env.FIELD_ENCRYPTION_KEY = NEW;
    process.env.FIELD_ENCRYPTION_KEYS = OLD;
    expect(decryptField(v1Old)).toBe('old-versioned');
    expect(decryptField(legacyOld)).toBe('old-legacy');
    expect(keyringIds()).toHaveLength(2);
    expect(getPiiDecryptFailureCount()).toBe(0);
  });

  it('fails closed on an unknown kid once the old key is gone', () => {
    process.env.NODE_ENV = 'production';
    const v1Old = encryptField('x');
    process.env.FIELD_ENCRYPTION_KEY = NEW;
    expect(decryptField(v1Old)).toBe('');
    expect(getPiiDecryptFailureCount()).toBe(1);
  });

  it('rejects a malformed FIELD_ENCRYPTION_KEYS entry', () => {
    const ct = encryptField('x');
    process.env.FIELD_ENCRYPTION_KEYS = 'not-a-key';
    expect(() => decryptField(legacyEnvelope('y', OLD))).toThrow(
      /FIELD_ENCRYPTION_KEYS/,
    );
    expect(ct).toBeTruthy();
  });

  it('needsRekey/rekeyField move old and legacy values to the current key, once', () => {
    const v1Old = encryptField('a');
    const legacyOld = legacyEnvelope('b', OLD);
    expect(needsRekey(v1Old)).toBe(false);
    expect(needsRekey(legacyOld)).toBe(true);
    process.env.FIELD_ENCRYPTION_KEY = NEW;
    process.env.FIELD_ENCRYPTION_KEYS = OLD;
    const r1 = rekeyField(v1Old)!;
    const r2 = rekeyField(legacyOld)!;
    expect(envelopeKeyId(r1)).toBe(currentKeyId());
    expect(envelopeKeyId(r2)).toBe(currentKeyId());
    expect(decryptField(r1)).toBe('a');
    expect(decryptField(r2)).toBe('b');
    expect(rekeyField(r1)).toBeNull();
    expect(rekeyField('plain text')).toBeNull();
    // After the old key is dropped, the rekeyed values still read.
    delete process.env.FIELD_ENCRYPTION_KEYS;
    expect(decryptField(r1)).toBe('a');
  });

  it('never rewrites a value no key opens', () => {
    const v1Old = encryptField('a');
    process.env.FIELD_ENCRYPTION_KEY = NEW;
    expect(rekeyField(v1Old)).toBeNull();
  });

  it('blind index v1 is the bare digest; later versions are prefixed and stale ones detected', () => {
    const v1 = blindIndex('+919876543210');
    expect(v1).toMatch(/^[0-9a-f]{64}$/);
    expect(blindIndexCandidates('+919876543210')).toEqual([v1]);
    expect(isStaleBlindIndex(v1)).toBe(false);

    process.env.BLIND_INDEX_KEY = NEW_INDEX;
    process.env.BLIND_INDEX_KEY_VERSION = '2';
    process.env.BLIND_INDEX_KEY_PREVIOUS = OLD_INDEX;
    const v2 = blindIndex('+919876543210');
    expect(v2).toMatch(/^b2:[0-9a-f]{64}$/);
    // Lookups try current, then previous (the stored v1 row still matches).
    expect(blindIndexCandidates('+919876543210')).toEqual([v2, v1]);
    expect(blindIndexFilter([v2, v1])).toEqual({ in: [v2, v1] });
    expect(blindIndexFilter([v2])).toBe(v2);
    expect(isStaleBlindIndex(v1)).toBe(true);
    expect(isStaleBlindIndex(v2)).toBe(false);
  });

  it('deriveSubkey can stay pinned to the old key during a rotation', () => {
    const before = deriveSubkey('coupon-customer-key-v1').toString('hex');
    const oldKid = currentKeyId();
    process.env.FIELD_ENCRYPTION_KEY = NEW;
    process.env.FIELD_ENCRYPTION_KEYS = OLD;
    expect(deriveSubkey('coupon-customer-key-v1').toString('hex')).not.toBe(
      before,
    );
    process.env.FIELD_ENCRYPTION_SUBKEY_KID = oldKid;
    expect(deriveSubkey('coupon-customer-key-v1').toString('hex')).toBe(before);
    process.env.FIELD_ENCRYPTION_SUBKEY_KID = 'deadbeef';
    expect(() => deriveSubkey('x')).toThrow(/SUBKEY_KID/);
  });
});

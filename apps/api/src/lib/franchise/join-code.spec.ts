import { createHash } from 'crypto';
import {
  JOIN_CODE_ALPHABET,
  formatJoinCode,
  generateJoinCode,
  hashJoinCode,
  normalizeJoinCode,
} from './join-code';

describe('RX-35 join codes', () => {
  it('generates 8 characters from the look-alike-free alphabet', () => {
    for (let i = 0; i < 200; i++) {
      const c = generateJoinCode();
      expect(c).toHaveLength(8);
      for (const ch of c) expect(JOIN_CODE_ALPHABET).toContain(ch);
    }
    expect(JOIN_CODE_ALPHABET).not.toMatch(/[01IOL]/);
  });

  it('normalises what a person types, and rejects what can’t be a code', () => {
    expect(normalizeJoinCode(' k7qm-2xra ')).toBe('K7QM2XRA');
    expect(normalizeJoinCode('K7QM 2XRA')).toBe('K7QM2XRA');
    expect(normalizeJoinCode('K7QM2XR')).toBeNull();
    expect(normalizeJoinCode('K7QM2XR0')).toBeNull();
    expect(normalizeJoinCode(42)).toBeNull();
  });

  it('hashes with a key, per kind, never the plain SHA-256', () => {
    const outlet = hashJoinCode('K7QM2XRA', 'outlet');
    expect(outlet).toMatch(/^[0-9a-f]{64}$/);
    expect(hashJoinCode('K7QM2XRA', 'transfer')).not.toBe(outlet);
    expect(outlet).not.toBe(
      createHash('sha256').update('K7QM2XRA').digest('hex'),
    );
    expect(formatJoinCode('K7QM2XRA')).toBe('K7QM-2XRA');
  });
});

import { describe, expect, it } from 'vitest';
import {
  CLIENT_HEADER,
  PAIRING_CODE_ALPHABET,
  clientHeaderValue,
  deviceSigningPayload,
  devicePairingPayload,
  formatPairingCode,
  normalizePairingCode,
} from '../src/devices';

describe('pairing codes', () => {
  it('normalises case, spaces and the dash', () => {
    expect(normalizePairingCode('abcd-efgh')).toBe('ABCDEFGH');
    expect(normalizePairingCode(' ABCD EFGH ')).toBe('ABCDEFGH');
  });

  it('refuses wrong lengths and ambiguous characters', () => {
    expect(normalizePairingCode('ABCDEFG')).toBeNull();
    expect(normalizePairingCode('ABCDEFG0')).toBeNull(); // 0 is not in the alphabet
    expect(normalizePairingCode('ABCDEFGI')).toBeNull(); // nor I
    expect(normalizePairingCode(12345678)).toBeNull();
  });

  it('formats as XXXX-XXXX', () => {
    expect(formatPairingCode('ABCDEFGH')).toBe('ABCD-EFGH');
  });

  it('has no look-alike characters', () => {
    for (const ch of '01OIL') expect(PAIRING_CODE_ALPHABET).not.toContain(ch);
  });
});

describe('signing payloads', () => {
  it('upper-cases the method and joins with newlines', () => {
    expect(
      deviceSigningPayload({ deviceId: 'd1', timestamp: 5, method: 'get', path: '/api/v1/x' }),
    ).toBe('ocopus-device-v1\nd1\n5\nGET\n/api/v1/x');
  });

  it('binds the pairing signature to the code and the key', () => {
    expect(devicePairingPayload({ code: 'ABCDEFGH', timestamp: 7, publicKey: 'k' })).toBe(
      'ocopus-device-register-v1\nABCDEFGH\n7\nk',
    );
  });
});

describe('client build header (tauri-offline-brief §3.12)', () => {
  it('is <channel>/<version>, trimmed and capped', () => {
    expect(CLIENT_HEADER).toBe('x-ocopus-client');
    expect(clientHeaderValue('android', '0.1.0')).toBe('android/0.1.0');
    expect(clientHeaderValue('desktop', '  ')).toBe('desktop/0.0.0');
    expect(clientHeaderValue('ios', '1'.repeat(40))).toBe(`ios/${'1'.repeat(32)}`);
  });
});

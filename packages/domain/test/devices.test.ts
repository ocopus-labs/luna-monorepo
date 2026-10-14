import { describe, expect, it } from 'vitest';
import {
  APP_MODES,
  APP_MODE_DESCRIPTIONS,
  APP_MODE_LABELS,
  CLIENT_HEADER,
  isAppMode,
  isDeviceMode,
  PAIRING_CODE_ALPHABET,
  clientHeaderValue,
  deviceSigningPayload,
  devicePairingPayload,
  formatPairingCode,
  normalizePairingCode,
  pairingCodeFromText,
  pairingLink,
} from '../src/devices';

describe('pairing links (NAT-06)', () => {
  it('builds https://<host>/pair/ABCD-EFGH from the app origin', () => {
    expect(pairingLink('https://app.example.in', 'ABCDEFGH')).toBe(
      'https://app.example.in/pair/ABCD-EFGH',
    );
    expect(pairingLink('https://app.example.in/', 'ABCD-EFGH')).toBe(
      'https://app.example.in/pair/ABCD-EFGH',
    );
  });

  it('reads the code from a bare code or a scanned/pasted link', () => {
    expect(pairingCodeFromText('abcd efgh')).toBe('ABCDEFGH');
    expect(pairingCodeFromText(' https://app.example.in/pair/ABCD-EFGH ')).toBe('ABCDEFGH');
    expect(pairingCodeFromText('http://localhost:5173/pair/abcdefgh/')).toBe('ABCDEFGH');
    expect(pairingCodeFromText('https://x.test/pair/ABCD-EFGH?src=qr#a')).toBe('ABCDEFGH');
    expect(pairingCodeFromText(pairingLink('https://a.b', 'WXYZ2345'))).toBe('WXYZ2345');
  });

  it('finds no code in anything else', () => {
    expect(pairingCodeFromText('https://app.example.in/pair/')).toBeNull();
    expect(pairingCodeFromText('https://app.example.in/invite/ABCDEFGH')).toBeNull();
    expect(pairingCodeFromText('https://app.example.in/pair/ABCD-EFG0')).toBeNull();
    expect(pairingCodeFromText(42)).toBeNull();
  });
});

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

describe('app modes (NAT-04)', () => {
  it('are the shared device modes plus Owner home, each labelled and described', () => {
    expect(APP_MODES).toEqual(['counter', 'captain', 'kitchen', 'owner']);
    for (const m of APP_MODES) {
      expect(APP_MODE_LABELS[m]).toBeTruthy();
      expect(APP_MODE_DESCRIPTIONS[m]).toBeTruthy();
    }
    expect(isAppMode('owner')).toBe(true);
    expect(isDeviceMode('owner')).toBe(false);
    expect(isDeviceMode('captain')).toBe(true);
    expect(isAppMode('admin')).toBe(false);
    expect(isAppMode(null)).toBe(false);
  });
});

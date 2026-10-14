import { describe, expect, it } from 'vitest';
import { NATIVE_AUTH_DEFAULT_SCHEMES, isNativeCallbackUri } from '../src/native-auth';

const allowed = { schemes: [...NATIVE_AUTH_DEFAULT_SCHEMES], hosts: ['app.example.in'] };

describe('isNativeCallbackUri', () => {
  it('accepts the app scheme and the App Link callback', () => {
    expect(isNativeCallbackUri('ocopus://auth/callback', allowed)).toBe(true);
    expect(isNativeCallbackUri('com.ocopuslabs.luna://auth/callback', allowed)).toBe(true);
    expect(isNativeCallbackUri('com.ocopuslabs.luna.spike://auth/callback', allowed)).toBe(true);
    expect(isNativeCallbackUri('https://app.example.in/auth/callback', allowed)).toBe(true);
  });

  it('refuses other schemes, hosts, paths, queries and tricks', () => {
    for (const uri of [
      'evil://auth/callback',
      'http://app.example.in/auth/callback',
      'https://evil.example/auth/callback',
      'https://app.example.in.evil.test/auth/callback',
      'https://app.example.in:8443/auth/callback',
      'https://user@app.example.in/auth/callback',
      'https://app.example.in/auth/callback?x=1',
      'https://app.example.in/auth/callback#x',
      'https://app.example.in/auth/other',
      'ocopus://auth/other',
      'ocopus://evil/callback',
      'javascript://auth/callback',
      'ocopus:/auth/callback',
      '',
      42,
      null,
    ]) {
      expect(isNativeCallbackUri(uri, allowed), String(uri)).toBe(false);
    }
  });
});

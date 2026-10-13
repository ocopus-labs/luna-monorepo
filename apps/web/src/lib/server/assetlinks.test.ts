import { describe, expect, it } from 'vitest';
import { parseServerEnv } from '$lib/env-schema';
import { buildAssetLinks } from './assetlinks';

const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join(':');

describe('/.well-known/assetlinks.json (NAT-03)', () => {
  it('claims nothing until the package and a fingerprint are configured', () => {
    expect(buildAssetLinks(parseServerEnv({}))).toEqual([]);
    expect(
      buildAssetLinks(parseServerEnv({ ANDROID_APP_LINKS_PACKAGE: 'com.ocopuslabs.luna' })),
    ).toEqual([]);
  });

  it('names the app and its signing certificates', () => {
    const env = parseServerEnv({
      ANDROID_APP_LINKS_PACKAGE: 'com.ocopuslabs.luna',
      ANDROID_APP_LINKS_SHA256: ` ${FP.toLowerCase()} , ${FP.toUpperCase()}`,
    });
    expect(buildAssetLinks(env)).toEqual([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'com.ocopuslabs.luna',
          sha256_cert_fingerprints: [FP.toUpperCase(), FP.toUpperCase()],
        },
      },
    ]);
  });

  it('rejects a malformed package or fingerprint at boot', () => {
    expect(() => parseServerEnv({ ANDROID_APP_LINKS_PACKAGE: 'luna' })).toThrow();
    expect(() => parseServerEnv({ ANDROID_APP_LINKS_SHA256: 'AA:BB' })).toThrow();
  });
});

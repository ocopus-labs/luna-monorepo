import { describe, expect, it } from 'vitest';
import {
  assertGoogleServicesFor,
  parseAppIdSuffix,
  readGoogleServices,
} from '../scripts/google-services.cjs';

/** A minimal google-services.json (no API key: not needed for the check). */
const file = (...packages: string[]) =>
  JSON.stringify({
    project_info: { project_id: 'hyper-test' },
    client: packages.map((p) => ({ client_info: { android_client_info: { package_name: p } } })),
  });

const APP = 'com.example.app';

describe('google-services.json check (NAT-02)', () => {
  it('reads the project and its Android packages', () => {
    expect(readGoogleServices(file(APP, `${APP}.spike`))).toEqual({
      projectId: 'hyper-test',
      packages: [APP, `${APP}.spike`],
    });
  });

  it('passes when the file has the package being built', () => {
    expect(() => assertGoogleServicesFor(file(APP), APP, APP)).not.toThrow();
    expect(() => assertGoogleServicesFor(file(`${APP}.spike`), `${APP}.spike`, APP)).not.toThrow();
  });

  it('fails with the fix spelled out when the package is missing', () => {
    expect(() => assertGoogleServicesFor(file(`${APP}.spike`), APP, APP)).toThrow(
      /has no Android app "com\.example\.app"[\s\S]*add an Android app[\s\S]*--app-id-suffix=\.spike/,
    );
  });

  it('rejects broken files', () => {
    expect(() => readGoogleServices('{')).toThrow(/not valid JSON/);
    expect(() => readGoogleServices('{}')).toThrow(/no project id/);
  });

  it('accepts only a dotted lower-case suffix', () => {
    expect(parseAppIdSuffix(undefined)).toBe('');
    expect(parseAppIdSuffix('.spike')).toBe('.spike');
    expect(() => parseAppIdSuffix('spike')).toThrow();
    expect(() => parseAppIdSuffix('.Spike-1')).toThrow();
  });
});

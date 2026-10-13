import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IDENTITY_FILE, parseIdentity, readIdentity } from '../scripts/identity.cjs';

const root = join(__dirname, '..');

describe('app identity: one place (NAT-01 / D-N19)', () => {
  it('reads appId, appName and the App Links host from app-identity.properties', () => {
    expect(readIdentity({})).toEqual({
      appId: 'com.ocopuslabs.luna',
      appName: 'Luna',
      appLinkHost: 'app.example.in',
    });
    expect(readIdentity({ MOBILE_APP_LINK_HOST: 'App.Luna.Example' }).appLinkHost).toBe(
      'app.luna.example',
    );
  });

  it('rejects an invalid id or host', () => {
    expect(() => parseIdentity('appId=luna\nappName=Luna\nappLinkHost=a.example')).toThrow(
      /applicationId/,
    );
    expect(() =>
      parseIdentity('appId=com.x.y\nappName=Luna\nappLinkHost=https://a.example'),
    ).toThrow(/host/);
    expect(() => parseIdentity('appId=com.x.y\nappName=\nappLinkHost=a.example')).toThrow(
      /appName/,
    );
  });

  it('no other app file hardcodes the applicationId', () => {
    const id = readIdentity({}).appId;
    const files = [
      'capacitor.config.ts',
      'android/app/build.gradle',
      'android/app/src/main/AndroidManifest.xml',
      'android/app/src/main/res/values/strings.xml',
    ];
    for (const f of files) {
      expect(readFileSync(join(root, f), 'utf8'), f).not.toContain(id);
    }
    expect(readFileSync(IDENTITY_FILE, 'utf8')).toMatch(/NAT-01 \/ D-N19/);
  });
});

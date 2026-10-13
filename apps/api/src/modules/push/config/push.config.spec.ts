import { generateKeyPairSync } from 'node:crypto';
import {
  configuredChannels,
  isAllowedWebPushEndpoint,
  readPushConfig,
} from './push.config';

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();
const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  .privateKey.export({ type: 'pkcs8', format: 'pem' })
  .toString();

const SERVICE_ACCOUNT = JSON.stringify({
  type: 'service_account',
  project_id: 'hyper-test',
  private_key_id: 'k1',
  private_key: rsa,
  client_email: 'luna-push-sender@hyper-test.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token',
});

const files: Record<string, string> = {
  '/secrets/fcm.json': SERVICE_ACCOUNT,
  '/secrets/AuthKey.p8': ec,
  '/secrets/rsa.p8': rsa,
};
const readFile = (p: string) => {
  if (!(p in files)) throw new Error('ENOENT');
  return files[p];
};

describe('readPushConfig', () => {
  it('is off, with no problems, when nothing is set', () => {
    const c = readPushConfig({}, readFile);
    expect(c.enabled).toBe(false);
    expect(c.problems).toEqual([]);
    expect(configuredChannels(c)).toEqual({
      webpush: false,
      fcm: false,
      apns: false,
    });
  });

  it('reads the FCM service account from a file (preferred) or inline JSON', () => {
    const fromFile = readPushConfig(
      { FCM_SERVICE_ACCOUNT_FILE: '/secrets/fcm.json' },
      readFile,
    );
    expect(fromFile.enabled).toBe(true);
    expect(fromFile.fcm).toMatchObject({
      projectId: 'hyper-test',
      tokenUri: 'https://oauth2.googleapis.com/token',
    });
    const inline = readPushConfig(
      { FCM_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT },
      readFile,
    );
    expect(configuredChannels(inline).fcm).toBe(true);
  });

  it('refuses a service account pointing its token at another host', () => {
    const evil = JSON.stringify({
      ...JSON.parse(SERVICE_ACCOUNT),
      token_uri: 'https://evil.test/token',
    });
    const c = readPushConfig({ FCM_SERVICE_ACCOUNT_JSON: evil }, readFile);
    expect(c.fcm).toBeNull();
    expect(c.problems.join(' ')).toContain('token_uri');
  });

  it('reports problems without echoing a secret', () => {
    const c = readPushConfig(
      {
        FCM_SERVICE_ACCOUNT_FILE: '/missing.json',
        VAPID_PUBLIC_KEY: 'BPubKey',
        VAPID_PRIVATE_KEY: 'secret-private-value',
        APNS_KEY_ID: 'ABC123DEFG',
      },
      readFile,
    );
    expect(c.enabled).toBe(false);
    const text = c.problems.join('\n');
    expect(text).toContain('FCM_SERVICE_ACCOUNT_FILE could not be read');
    expect(text).toContain('VAPID_SUBJECT');
    expect(text).toContain('APNS_KEY_FILE');
    expect(text).not.toContain('secret-private-value');
    expect(text).not.toContain('PRIVATE KEY');
  });

  it('reads a complete APNs config and refuses a non-EC key', () => {
    const base = {
      APNS_KEY_ID: 'ABC123DEFG',
      APNS_TEAM_ID: 'TEAM123456',
      APNS_BUNDLE_ID: 'com.ocopuslabs.luna',
    };
    const ok = readPushConfig(
      {
        ...base,
        APNS_KEY_FILE: '/secrets/AuthKey.p8',
        APNS_ENV: 'development',
      },
      readFile,
    );
    expect(ok.apns).toMatchObject({
      keyId: 'ABC123DEFG',
      environment: 'development',
    });
    expect(
      readPushConfig({ ...base, APNS_KEY_FILE: '/secrets/rsa.p8' }, readFile)
        .apns,
    ).toBeNull();
  });

  it('PUSH_ENABLED=false turns every channel off', () => {
    const c = readPushConfig(
      { PUSH_ENABLED: 'false', FCM_SERVICE_ACCOUNT_JSON: SERVICE_ACCOUNT },
      readFile,
    );
    expect(c.enabled).toBe(false);
    expect(c.fcm).toBeNull();
  });

  it('accepts complete VAPID settings', () => {
    const c = readPushConfig(
      {
        VAPID_PUBLIC_KEY: 'BPub_key-1',
        VAPID_PRIVATE_KEY: 'priv_key-1',
        VAPID_SUBJECT: 'mailto:support@example.in',
      },
      readFile,
    );
    expect(configuredChannels(c).webpush).toBe(true);
  });
});

describe('isAllowedWebPushEndpoint (SSRF allow-list)', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://wns2-db5p.notify.windows.com/w/?token=abc',
    'https://web.push.apple.com/QGx',
  ])('allows %s', (url) => expect(isAllowedWebPushEndpoint(url)).toBe(true));

  it.each([
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://googleapis.com.evil.test/x',
    'https://evil.test/fcm.googleapis.com',
    'https://user:pw@fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://169.254.169.254/latest/meta-data',
    'not a url',
  ])('refuses %s', (url) => expect(isAllowedWebPushEndpoint(url)).toBe(false));
});

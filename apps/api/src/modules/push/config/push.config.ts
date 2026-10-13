import { readFileSync } from 'node:fs';
import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';
import type { PushChannel } from '@ocopus/domain';

/**
 * Push configuration (pwa-brief §6.5, native-apps-brief §6.1, NAT-02). Every
 * variable is optional: a channel without credentials is **off**, and with
 * none at all push is off (`GET /push/config` says so, so clients hide push
 * rather than show a toggle that never delivers, GAPS-40). Read once at boot
 * by `PushConfigService`; tests pass their own env.
 *
 * | Env | Meaning |
 * |---|---|
 * | `PUSH_ENABLED` | `false` turns every channel off (kill switch). Default on. |
 * | `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | Web Push keys (base64url P-256, `npx web-push generate-vapid-keys`). Never logged. |
 * | `VAPID_SUBJECT` | `mailto:` the support address or an https URL (Apple refuses a missing one). |
 * | `FCM_SERVICE_ACCOUNT_FILE` | Path to the FCM sender's service-account JSON (least privilege: Firebase Cloud Messaging API Admin only, NAT-01 §3.1). |
 * | `FCM_SERVICE_ACCOUNT_JSON` | The same JSON inline (secret stores that only hold strings). The file wins when both are set. |
 * | `APNS_KEY_FILE` | Path to the APNs token key (`AuthKey_<id>.p8`). |
 * | `APNS_KEY_ID` / `APNS_TEAM_ID` | The key's id and the Apple team id (10 characters each). |
 * | `APNS_BUNDLE_ID` | The app's bundle id, the `apns-topic` (`com.ocopuslabs.luna`). |
 * | `APNS_ENV` | `production` (default) or `development` (the sandbox gateway, for Xcode builds). |
 *
 * A half-configured channel stays off and `problems` says why, as sentences
 * without values: a key, token or private key is never echoed.
 */

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === '' ? undefined : v))
  .optional();

const PushEnvSchema = z.object({
  PUSH_ENABLED: optionalString,
  VAPID_PUBLIC_KEY: optionalString,
  VAPID_PRIVATE_KEY: optionalString,
  VAPID_SUBJECT: optionalString,
  FCM_SERVICE_ACCOUNT_FILE: optionalString,
  FCM_SERVICE_ACCOUNT_JSON: optionalString,
  APNS_KEY_FILE: optionalString,
  APNS_KEY_ID: optionalString,
  APNS_TEAM_ID: optionalString,
  APNS_BUNDLE_ID: optionalString,
  APNS_ENV: optionalString,
});

const BASE64URL = /^[A-Za-z0-9_-]+$/;

const ServiceAccountSchema = z.object({
  type: z.literal('service_account'),
  project_id: z.string().regex(/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/),
  client_email: z.email(),
  private_key: z.string().includes('PRIVATE KEY'),
  // Pinned to Google's token endpoint: a config file can't point the
  // server's signed assertion somewhere else.
  token_uri: z
    .literal('https://oauth2.googleapis.com/token')
    .default('https://oauth2.googleapis.com/token'),
});

export interface FcmCredentials {
  projectId: string;
  clientEmail: string;
  /** PEM. Never logged. */
  privateKey: string;
  tokenUri: string;
}

export interface ApnsCredentials {
  /** PEM (PKCS#8 EC P-256). Never logged. */
  key: string;
  keyId: string;
  teamId: string;
  bundleId: string;
  environment: 'production' | 'development';
}

export interface VapidCredentials {
  publicKey: string;
  /** Never logged. */
  privateKey: string;
  subject: string;
}

export interface PushConfig {
  enabled: boolean;
  vapid: VapidCredentials | null;
  fcm: FcmCredentials | null;
  apns: ApnsCredentials | null;
  /** Problems found, as sentences without values (boot log). */
  problems: string[];
}

export type FileReader = (path: string) => string;

const defaultReader: FileReader = (path) => readFileSync(path, 'utf8');

export function readPushConfig(
  env: NodeJS.ProcessEnv = process.env,
  readFile: FileReader = defaultReader,
): PushConfig {
  const problems: string[] = [];
  const parsed = PushEnvSchema.safeParse(env);
  const e = parsed.success
    ? parsed.data
    : ({} as z.infer<typeof PushEnvSchema>);
  if (!parsed.success)
    problems.push('Push env could not be read; push is off.');

  const killed = e.PUSH_ENABLED?.toLowerCase() === 'false';
  const vapid = readVapid(e, problems);
  const fcm = readFcm(e, problems, readFile);
  const apns = readApns(e, problems, readFile);
  const anyChannel = !!(vapid || fcm || apns);
  return {
    enabled: !killed && anyChannel,
    vapid: killed ? null : vapid,
    fcm: killed ? null : fcm,
    apns: killed ? null : apns,
    problems,
  };
}

function readVapid(
  e: z.infer<typeof PushEnvSchema>,
  problems: string[],
): VapidCredentials | null {
  const {
    VAPID_PUBLIC_KEY: pub,
    VAPID_PRIVATE_KEY: priv,
    VAPID_SUBJECT: subject,
  } = e;
  if (!pub && !priv && !subject) return null;
  if (!pub || !priv) {
    problems.push(
      'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must both be set; Web Push is off.',
    );
    return null;
  }
  if (!BASE64URL.test(pub) || !BASE64URL.test(priv)) {
    problems.push('VAPID keys must be base64url; Web Push is off.');
    return null;
  }
  if (!subject || !/^(mailto:\S+@\S+|https:\/\/\S+)$/.test(subject)) {
    problems.push(
      'VAPID_SUBJECT must be a mailto: address or an https URL; Web Push is off.',
    );
    return null;
  }
  return { publicKey: pub, privateKey: priv, subject };
}

function readFcm(
  e: z.infer<typeof PushEnvSchema>,
  problems: string[],
  readFile: FileReader,
): FcmCredentials | null {
  let raw: string | undefined;
  if (e.FCM_SERVICE_ACCOUNT_FILE) {
    try {
      raw = readFile(e.FCM_SERVICE_ACCOUNT_FILE);
    } catch {
      problems.push(
        'FCM_SERVICE_ACCOUNT_FILE could not be read; Android push is off.',
      );
      return null;
    }
  } else if (e.FCM_SERVICE_ACCOUNT_JSON) {
    raw = e.FCM_SERVICE_ACCOUNT_JSON;
  }
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    problems.push(
      'The FCM service account is not valid JSON; Android push is off.',
    );
    return null;
  }
  const account = ServiceAccountSchema.safeParse(json);
  if (!account.success) {
    const fields = [
      ...new Set(account.error.issues.map((i) => i.path.join('.'))),
    ];
    problems.push(
      `The FCM service account is missing or has invalid ${fields.join(', ')}; Android push is off.`,
    );
    return null;
  }
  try {
    createPrivateKey(account.data.private_key);
  } catch {
    problems.push(
      "The FCM service account's private key can't be read; Android push is off.",
    );
    return null;
  }
  return {
    projectId: account.data.project_id,
    clientEmail: account.data.client_email,
    privateKey: account.data.private_key,
    tokenUri: account.data.token_uri,
  };
}

function readApns(
  e: z.infer<typeof PushEnvSchema>,
  problems: string[],
  readFile: FileReader,
): ApnsCredentials | null {
  const {
    APNS_KEY_FILE: file,
    APNS_KEY_ID: keyId,
    APNS_TEAM_ID: teamId,
    APNS_BUNDLE_ID: bundleId,
  } = e;
  if (!file && !keyId && !teamId && !bundleId) return null;
  if (!file || !keyId || !teamId || !bundleId) {
    problems.push(
      'APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID and APNS_BUNDLE_ID must all be set; iOS push is off.',
    );
    return null;
  }
  if (!/^[A-Z0-9]{10}$/.test(keyId) || !/^[A-Z0-9]{10}$/.test(teamId)) {
    problems.push(
      'APNS_KEY_ID and APNS_TEAM_ID must be 10-character Apple ids; iOS push is off.',
    );
    return null;
  }
  if (!/^[A-Za-z0-9.-]+$/.test(bundleId)) {
    problems.push('APNS_BUNDLE_ID is not a bundle id; iOS push is off.');
    return null;
  }
  const environment = (e.APNS_ENV ?? 'production').toLowerCase();
  if (environment !== 'production' && environment !== 'development') {
    problems.push(
      'APNS_ENV must be production or development; iOS push is off.',
    );
    return null;
  }
  let key: string;
  try {
    key = readFile(file);
    const parsed = createPrivateKey(key);
    if (parsed.asymmetricKeyType !== 'ec') throw new Error('not EC');
  } catch {
    problems.push(
      'APNS_KEY_FILE is not a readable .p8 EC key; iOS push is off.',
    );
    return null;
  }
  return { key, keyId, teamId, bundleId, environment };
}

/** Which channels can deliver right now. */
export function configuredChannels(
  config: PushConfig,
): Record<PushChannel, boolean> {
  return {
    webpush: config.enabled && !!config.vapid,
    fcm: config.enabled && !!config.fcm,
    apns: config.enabled && !!config.apns,
  };
}

/**
 * Web Push endpoint allow-list (SSRF guard, pwa-brief §6.5): we POST to
 * whatever URL a browser hands us, so only the known push services pass.
 * FCM and APNs tokens are opaque and only ever sent to fixed Google/Apple
 * hosts, so this applies to `webpush` alone.
 */
export const WEB_PUSH_HOST_SUFFIXES = [
  '.googleapis.com',
  '.push.services.mozilla.com',
  '.notify.windows.com',
  '.push.apple.com',
] as const;

export function isAllowedWebPushEndpoint(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  return WEB_PUSH_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

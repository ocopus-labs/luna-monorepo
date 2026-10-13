import { createSign } from 'node:crypto';
import type { FcmCredentials } from '../config/push.config';
import type { PushContent } from '../push-payload';
import { renderFcm } from '../push-render';
import {
  retryAfterMs,
  type PushSender,
  type PushTarget,
  type SendOutcome,
} from './push-sender';

/**
 * FCM HTTP v1 (`projects/<id>/messages:send`) with an OAuth2 access token
 * minted from the service account (native-apps-brief §6.1, NAT-02). The JWT
 * is signed here with `node:crypto` (RS256), so neither `firebase-admin` nor
 * `google-auth-library` is needed for Android push.
 */

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FCM_ORIGIN = 'https://fcm.googleapis.com';
/** Refresh this long before Google's expiry. */
const TOKEN_SLACK_MS = 5 * 60_000;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** The signed JWT-bearer assertion (RFC 7523) for Google's token endpoint. */
export function googleServiceAccountAssertion(
  creds: FcmCredentials,
  nowMs: number,
): string {
  const iat = Math.floor(nowMs / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: creds.clientEmail,
      scope: FCM_SCOPE,
      aud: creds.tokenUri,
      iat,
      exp: iat + 3600,
    }),
  );
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  return `${header}.${claims}.${b64url(signer.sign(creds.privateKey))}`;
}

interface FcmErrorBody {
  error?: {
    code?: number;
    status?: string;
    message?: string;
    details?: { '@type'?: string; errorCode?: string }[];
  };
}

/**
 * FCM v1 answer → outcome (native-apps-brief §6.2 PUSH-04).
 * - `UNREGISTERED` (404), `SENDER_ID_MISMATCH` (403): the token is dead or
 *   another project's → prune.
 * - `INVALID_ARGUMENT` (400) about the registration token → prune; any other
 *   `INVALID_ARGUMENT` is our payload → drop (a bug; retrying won't help).
 * - `QUOTA_EXCEEDED` (429), `UNAVAILABLE` (503), `INTERNAL` (500) → retry.
 * - `THIRD_PARTY_AUTH_ERROR`, `PERMISSION_DENIED`, 401/403 → our credentials:
 *   count it.
 */
export function mapFcmResponse(
  status: number,
  body: FcmErrorBody | null,
  retryAfter?: string | null,
): SendOutcome {
  if (status >= 200 && status < 300) return { kind: 'sent' };
  const err = body?.error;
  const code =
    err?.details?.find((d) => d.errorCode)?.errorCode ?? err?.status ?? '';
  if (code === 'UNREGISTERED' || status === 404)
    return { kind: 'prune', reason: `fcm ${status} ${code}`.trim() };
  if (code === 'SENDER_ID_MISMATCH')
    return { kind: 'prune', reason: `fcm ${status} SENDER_ID_MISMATCH` };
  if (code === 'INVALID_ARGUMENT' || status === 400) {
    const aboutToken = /registration token|not a valid fcm/i.test(
      err?.message ?? '',
    );
    return aboutToken
      ? { kind: 'prune', reason: `fcm ${status} INVALID_ARGUMENT token` }
      : { kind: 'drop', reason: `fcm ${status} INVALID_ARGUMENT payload` };
  }
  if (
    status === 429 ||
    status >= 500 ||
    code === 'QUOTA_EXCEEDED' ||
    code === 'UNAVAILABLE' ||
    code === 'INTERNAL'
  ) {
    return {
      kind: 'retry',
      reason: `fcm ${status} ${code}`.trim(),
      retryAfterMs: retryAfterMs(retryAfter),
    };
  }
  return { kind: 'failed', reason: `fcm ${status} ${code}`.trim() };
}

export class FcmSender implements PushSender {
  readonly channel = 'fcm' as const;
  private token: { value: string; expiresAt: number } | null = null;
  private pending: Promise<string> | null = null;

  constructor(
    private readonly creds: FcmCredentials | null,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
    private readonly now: () => number = Date.now,
  ) {}

  get enabled(): boolean {
    return !!this.creds;
  }

  /** A cached OAuth2 access token (one refresh in flight at a time). */
  async accessToken(): Promise<string> {
    if (!this.creds) throw new Error('fcm not configured');
    if (this.token && this.token.expiresAt - TOKEN_SLACK_MS > this.now())
      return this.token.value;
    this.pending ??= this.mint().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async mint(): Promise<string> {
    const creds = this.creds;
    const res = await this.fetchImpl(creds.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: googleServiceAccountAssertion(creds, this.now()),
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new FcmAuthError(res.status);
    const json = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) throw new FcmAuthError(res.status);
    this.token = {
      value: json.access_token,
      expiresAt: this.now() + (json.expires_in ?? 3600) * 1000,
    };
    return json.access_token;
  }

  async send(target: PushTarget, content: PushContent): Promise<SendOutcome> {
    if (!this.creds) return { kind: 'failed', reason: 'fcm not configured' };
    if (target.channel !== 'fcm')
      return { kind: 'drop', reason: 'not an fcm target' };
    let access: string;
    try {
      access = await this.accessToken();
    } catch (err) {
      if (err instanceof FcmAuthError) {
        // 400/401 from the token endpoint: the key is wrong or revoked.
        return err.status >= 500 || err.status === 429
          ? { kind: 'retry', reason: `fcm oauth ${err.status}` }
          : { kind: 'failed', reason: `fcm oauth ${err.status}` };
      }
      return { kind: 'retry', reason: 'fcm oauth network' };
    }
    let res: Response;
    try {
      res = await this.fetchImpl(
        `${FCM_ORIGIN}/v1/projects/${encodeURIComponent(this.creds.projectId)}/messages:send`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${access}`,
            'content-type': 'application/json; charset=utf-8',
          },
          body: JSON.stringify(renderFcm(content, target.token)),
          signal: AbortSignal.timeout(10_000),
        },
      );
    } catch {
      return { kind: 'retry', reason: 'fcm network' };
    }
    if (res.status === 401) {
      // Our access token was rejected (revoked or clock skew): mint a new one
      // on the retry.
      this.token = null;
      return { kind: 'retry', reason: 'fcm 401' };
    }
    let body: FcmErrorBody | null = null;
    if (!res.ok) {
      try {
        const parsed: FcmErrorBody = await res.json();
        body = parsed;
      } catch {
        body = null;
      }
    }
    return mapFcmResponse(res.status, body, res.headers.get('retry-after'));
  }
}

export class FcmAuthError extends Error {
  constructor(readonly status: number) {
    super(`FCM OAuth token request failed (${status})`);
    this.name = 'FcmAuthError';
  }
}

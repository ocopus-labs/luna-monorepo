import { connect, constants, type ClientHttp2Session } from 'node:http2';
import { sign } from 'node:crypto';
import type { ApnsCredentials } from '../config/push.config';
import type { PushContent } from '../push-payload';
import { renderApns } from '../push-render';
import {
  retryAfterMs,
  type PushSender,
  type PushTarget,
  type SendOutcome,
} from './push-sender';

/**
 * APNs direct with token-based auth (native-apps-brief §6.1, D-N17): an
 * ES256 JWT from the team's `.p8` key, over one long-lived HTTP/2
 * connection (`node:http2`). No Apple key exists yet, so this is exercised
 * against a local HTTP/2 mock (`apns.sender.spec.ts`); see
 * `docs/native/NAT-02-push.md` for the first real send.
 */

export const APNS_ORIGINS = {
  production: 'https://api.push.apple.com',
  development: 'https://api.sandbox.push.apple.com',
} as const;

/** Apple accepts a provider token for up to 60 min and refuses one refreshed more than every 20. */
const JWT_LIFETIME_MS = 50 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** The provider token: `{alg: ES256, kid}` + `{iss: teamId, iat}`, signed P-1363 (raw r||s). */
export function apnsProviderToken(
  creds: Pick<ApnsCredentials, 'key' | 'keyId' | 'teamId'>,
  nowMs: number,
): string {
  const header = b64url(JSON.stringify({ alg: 'ES256', kid: creds.keyId }));
  const claims = b64url(
    JSON.stringify({ iss: creds.teamId, iat: Math.floor(nowMs / 1000) }),
  );
  const signature = sign('sha256', Buffer.from(`${header}.${claims}`), {
    key: creds.key,
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${claims}.${b64url(signature)}`;
}

/**
 * APNs answer → outcome (native-apps-brief §6.2 PUSH-04).
 * - 410 `Unregistered`, 400 `BadDeviceToken` / `DeviceTokenNotForTopic` → prune.
 * - 403 `ExpiredProviderToken` → retry with a fresh JWT; other 403s
 *   (`InvalidProviderToken`, `MissingProviderToken`) are our key → count it.
 * - 413 and other 400s are our payload → drop.
 * - 429 `TooManyRequests`, 500, 503 → retry.
 */
export function mapApnsResponse(
  status: number,
  reason: string | undefined,
  retryAfter?: string | string[],
): SendOutcome {
  if (status === 200) return { kind: 'sent' };
  const r = reason ?? '';
  if (status === 410 || r === 'Unregistered')
    return { kind: 'prune', reason: `apns ${status} ${r}`.trim() };
  if (r === 'BadDeviceToken' || r === 'DeviceTokenNotForTopic')
    return { kind: 'prune', reason: `apns ${status} ${r}` };
  if (status === 403) {
    return r === 'ExpiredProviderToken'
      ? { kind: 'retry', reason: 'apns 403 ExpiredProviderToken' }
      : { kind: 'failed', reason: `apns 403 ${r}`.trim() };
  }
  if (status === 429 || status >= 500) {
    return {
      kind: 'retry',
      reason: `apns ${status} ${r}`.trim(),
      retryAfterMs: retryAfterMs(retryAfter),
    };
  }
  return { kind: 'drop', reason: `apns ${status} ${r}`.trim() };
}

export interface ApnsSenderOptions {
  /** Test seam: a local HTTP/2 mock (`http://127.0.0.1:<port>`). */
  origin?: string;
  now?: () => number;
}

export class ApnsSender implements PushSender {
  readonly channel = 'apns' as const;
  private session: ClientHttp2Session | null = null;
  private jwt: { value: string; issuedAt: number } | null = null;
  private readonly origin: string;
  private readonly now: () => number;

  constructor(
    private readonly creds: ApnsCredentials | null,
    options: ApnsSenderOptions = {},
  ) {
    this.origin =
      options.origin ?? APNS_ORIGINS[creds?.environment ?? 'production'];
    this.now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return !!this.creds;
  }

  private providerToken(): string {
    const now = this.now();
    if (!this.jwt || now - this.jwt.issuedAt > JWT_LIFETIME_MS) {
      this.jwt = {
        value: apnsProviderToken(this.creds, now),
        issuedAt: now,
      };
    }
    return this.jwt.value;
  }

  private connection(): ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed)
      return this.session;
    const session = connect(this.origin);
    session.on('error', () => this.drop(session));
    session.on('goaway', () => this.drop(session));
    session.on('close', () => this.drop(session));
    // Don't hold the process open for an idle connection.
    session.unref();
    this.session = session;
    return session;
  }

  private drop(session: ClientHttp2Session): void {
    if (this.session === session) this.session = null;
    if (!session.destroyed) session.destroy();
  }

  /** Closes the connection (module shutdown, tests). */
  close(): void {
    if (this.session) this.drop(this.session);
  }

  async send(target: PushTarget, content: PushContent): Promise<SendOutcome> {
    if (!this.creds) return { kind: 'failed', reason: 'apns not configured' };
    if (target.channel !== 'apns')
      return { kind: 'drop', reason: 'not an apns target' };
    if (!/^[0-9a-fA-F]{64,200}$/.test(target.token)) {
      return { kind: 'prune', reason: 'apns malformed device token' };
    }
    const rendered = renderApns(content, this.creds.bundleId);
    let outcome: SendOutcome;
    try {
      outcome = await this.request(
        target.token,
        rendered.headers,
        rendered.body,
      );
    } catch {
      return { kind: 'retry', reason: 'apns network' };
    }
    if (
      outcome.kind === 'retry' &&
      outcome.reason.includes('ExpiredProviderToken')
    )
      this.jwt = null;
    if (outcome.kind === 'failed') this.jwt = null;
    return outcome;
  }

  private request(
    token: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<SendOutcome> {
    return new Promise((resolve, reject) => {
      let session: ClientHttp2Session;
      try {
        session = this.connection();
      } catch (err) {
        reject(err instanceof Error ? err : new Error('apns: connect failed'));
        return;
      }
      session.ref();
      const req = session.request({
        [constants.HTTP2_HEADER_METHOD]: 'POST',
        [constants.HTTP2_HEADER_PATH]: `/3/device/${token}`,
        authorization: `bearer ${this.providerToken()}`,
        'content-type': 'application/json',
        ...headers,
      });
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        session.unref();
        fn();
      };
      req.setTimeout(REQUEST_TIMEOUT_MS, () =>
        req.close(constants.NGHTTP2_CANCEL),
      );
      let status = 0;
      let retryAfter: string | string[] | undefined;
      const chunks: Buffer[] = [];
      req.on('response', (h) => {
        status = Number(h[constants.HTTP2_HEADER_STATUS]);
        retryAfter = h['retry-after'];
      });
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () =>
        finish(() => {
          if (!status) {
            reject(new Error('apns: no response'));
            return;
          }
          let reason: string | undefined;
          if (chunks.length) {
            try {
              reason = (
                JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                  reason?: string;
                }
              ).reason;
            } catch {
              reason = undefined;
            }
          }
          resolve(mapApnsResponse(status, reason, retryAfter));
        }),
      );
      req.on('error', (err: Error) =>
        finish(() => reject(new Error(`apns: ${err.message}`))),
      );
      // A timeout or a reset closes the stream without 'end'.
      req.on('close', () =>
        finish(() => reject(new Error('apns: stream closed'))),
      );
      req.end(body);
    });
  }
}

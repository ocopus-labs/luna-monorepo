/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-base-to-string -- hand-built async mocks are untyped */
import {
  createServer,
  constants,
  type Http2Server,
  type ServerHttp2Stream,
  type IncomingHttpHeaders,
} from 'node:http2';
import {
  createVerify,
  generateKeyPairSync,
  verify as cryptoVerify,
} from 'node:crypto';
import type { AddressInfo } from 'node:net';
import * as webpush from 'web-push';
import { buildPushContent, type PushContent } from '../push-payload';
import { ApnsSender, apnsProviderToken, mapApnsResponse } from './apns.sender';
import {
  FcmSender,
  googleServiceAccountAssertion,
  mapFcmResponse,
  type FetchLike,
} from './fcm.sender';
import { WebPushSender, mapWebPushStatus } from './web-push.sender';

const CONTENT: PushContent = buildPushContent(
  {
    event: 'qr_waiting',
    business: {
      id: 'biz-1',
      name: 'Spice Route',
      type: 'restaurant',
      slug: 'spice-route',
    },
    orderId: 'ord-1',
    orderLabel: '41',
    tableLabel: 'Table 4',
    itemCount: 3,
    waitingCount: 1,
  },
  'https://app.example.in',
  new Date('2026-10-13T08:00:00Z'),
);

function decodeJwt(jwt: string) {
  const [h, c, s] = jwt.split('.');
  return {
    header: JSON.parse(Buffer.from(h, 'base64url').toString()),
    claims: JSON.parse(Buffer.from(c, 'base64url').toString()),
    signingInput: `${h}.${c}`,
    signature: Buffer.from(s, 'base64url'),
  };
}

// ── Web Push ───────────────────────────────────────────────────────────────

describe('WebPushSender', () => {
  const vapid = {
    publicKey: 'BPub_key',
    privateKey: 'priv_key',
    subject: 'mailto:support@example.in',
  };
  const target = {
    channel: 'webpush' as const,
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    p256dh: 'p'.repeat(87),
    auth: 'a'.repeat(22),
  };

  it('maps statuses per pwa-brief §6.1', () => {
    expect(mapWebPushStatus(201).kind).toBe('sent');
    expect(mapWebPushStatus(404).kind).toBe('prune');
    expect(mapWebPushStatus(410).kind).toBe('prune');
    expect(mapWebPushStatus(413).kind).toBe('drop');
    expect(mapWebPushStatus(429, '30')).toEqual({
      kind: 'retry',
      reason: 'webpush 429',
      retryAfterMs: 30_000,
    });
    expect(mapWebPushStatus(503).kind).toBe('retry');
    expect(mapWebPushStatus(401).kind).toBe('failed');
    expect(mapWebPushStatus(403).kind).toBe('failed');
    expect(mapWebPushStatus(400).kind).toBe('failed');
  });

  it('sends the rendered payload with TTL, urgency, topic and VAPID details', async () => {
    const send = jest
      .fn()
      .mockResolvedValue({ statusCode: 201, body: '', headers: {} });
    const sender = new WebPushSender(vapid, send);
    await expect(sender.send(target, CONTENT)).resolves.toEqual({
      kind: 'sent',
    });
    const [sub, payload, opts] = send.mock.calls[0];
    expect(sub).toEqual({
      endpoint: target.endpoint,
      keys: { p256dh: target.p256dh, auth: target.auth },
    });
    expect(JSON.parse(payload).notification.title).toBe(CONTENT.title);
    expect(opts).toMatchObject({
      TTL: 600,
      urgency: 'high',
      topic: CONTENT.topic,
      vapidDetails: vapid,
    });
  });

  it('turns a 410 WebPushError into a prune and a socket error into a retry', async () => {
    const gone = new webpush.WebPushError('gone', 410, {}, '', target.endpoint);
    const sender = new WebPushSender(
      vapid,
      jest.fn().mockRejectedValue(gone) as never,
    );
    await expect(sender.send(target, CONTENT)).resolves.toMatchObject({
      kind: 'prune',
    });
    const reset = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
    });
    const flaky = new WebPushSender(
      vapid,
      jest.fn().mockRejectedValue(reset) as never,
    );
    const out = await flaky.send(target, CONTENT);
    expect(out).toEqual({
      kind: 'retry',
      reason: 'webpush network ECONNRESET',
    });
    expect(JSON.stringify(out)).not.toContain(target.endpoint);
  });

  it('is off without VAPID keys', async () => {
    const sender = new WebPushSender(null);
    expect(sender.enabled).toBe(false);
    await expect(sender.send(target, CONTENT)).resolves.toMatchObject({
      kind: 'failed',
    });
  });
});

// ── FCM HTTP v1 ──────────────────────────────────────────────────────────────

describe('FcmSender', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const creds = {
    projectId: 'hyper-test',
    clientEmail: 'luna-push-sender@hyper-test.iam.gserviceaccount.com',
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    tokenUri: 'https://oauth2.googleapis.com/token',
  };
  const TOKEN = 'fcm-token:APA91b' + 'x'.repeat(140);

  function json(
    status: number,
    body: unknown,
    headers: Record<string, string> = {},
  ): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  }

  function harness(sendResponses: Response[]) {
    const calls: { url: string; init: RequestInit }[] = [];
    let now = Date.parse('2026-10-13T08:00:00Z');
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push({ url, init });
      if (url === creds.tokenUri)
        return json(200, {
          access_token: `ya29.token-${calls.length}`,
          expires_in: 3600,
        });
      const r = sendResponses.shift();
      if (!r) throw new Error('unexpected send');
      return r;
    };
    const sender = new FcmSender(creds, fetchImpl, () => now);
    return { sender, calls, advance: (ms: number) => (now += ms) };
  }

  it('signs an RS256 JWT-bearer assertion for the messaging scope', () => {
    const jwt = decodeJwt(
      googleServiceAccountAssertion(creds, Date.parse('2026-10-13T08:00:00Z')),
    );
    expect(jwt.header).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(jwt.claims).toMatchObject({
      iss: creds.clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: creds.tokenUri,
    });
    expect(jwt.claims.exp - jwt.claims.iat).toBe(3600);
    const v = createVerify('RSA-SHA256');
    v.update(jwt.signingInput);
    expect(v.verify(publicKey, jwt.signature)).toBe(true);
  });

  it('mints a token once, then POSTs messages:send with the notification message', async () => {
    const { sender, calls } = harness([
      json(200, { name: 'projects/hyper-test/messages/1' }),
      json(200, {}),
    ]);
    await expect(
      sender.send({ channel: 'fcm', token: TOKEN }, CONTENT),
    ).resolves.toEqual({ kind: 'sent' });
    await expect(
      sender.send({ channel: 'fcm', token: TOKEN }, CONTENT),
    ).resolves.toEqual({ kind: 'sent' });
    expect(calls.map((c) => c.url)).toEqual([
      creds.tokenUri,
      'https://fcm.googleapis.com/v1/projects/hyper-test/messages:send',
      'https://fcm.googleapis.com/v1/projects/hyper-test/messages:send',
    ]);
    const tokenBody = new URLSearchParams(String(calls[0].init.body));
    expect(tokenBody.get('grant_type')).toBe(
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    );
    const send = calls[1];
    expect((send.init.headers as Record<string, string>).authorization).toBe(
      'Bearer ya29.token-1',
    );
    const body = JSON.parse(String(send.init.body));
    expect(body.message.token).toBe(TOKEN);
    expect(body.message.android.notification.channel_id).toBe('orders');
  });

  it('refreshes the access token 5 minutes before it expires', async () => {
    const { sender, calls, advance } = harness([json(200, {}), json(200, {})]);
    await sender.send({ channel: 'fcm', token: TOKEN }, CONTENT);
    advance(56 * 60_000);
    await sender.send({ channel: 'fcm', token: TOKEN }, CONTENT);
    expect(calls.filter((c) => c.url === creds.tokenUri)).toHaveLength(2);
  });

  it('UNREGISTERED → prune; 401 → retry with a fresh token', async () => {
    const { sender, calls } = harness([
      json(404, {
        error: {
          code: 404,
          status: 'NOT_FOUND',
          details: [{ errorCode: 'UNREGISTERED' }],
        },
      }),
      json(401, { error: { status: 'UNAUTHENTICATED' } }),
      json(200, {}),
    ]);
    await expect(
      sender.send({ channel: 'fcm', token: TOKEN }, CONTENT),
    ).resolves.toMatchObject({ kind: 'prune' });
    await expect(
      sender.send({ channel: 'fcm', token: TOKEN }, CONTENT),
    ).resolves.toMatchObject({ kind: 'retry' });
    await sender.send({ channel: 'fcm', token: TOKEN }, CONTENT);
    expect(calls.filter((c) => c.url === creds.tokenUri)).toHaveLength(2);
  });

  it('maps FCM v1 errors per native-apps-brief §6.2', () => {
    const err = (status: string, errorCode: string, message = '') => ({
      error: {
        status,
        message,
        details: [
          {
            '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
            errorCode,
          },
        ],
      },
    });
    expect(mapFcmResponse(404, err('NOT_FOUND', 'UNREGISTERED')).kind).toBe(
      'prune',
    );
    expect(
      mapFcmResponse(403, err('PERMISSION_DENIED', 'SENDER_ID_MISMATCH')).kind,
    ).toBe('prune');
    expect(
      mapFcmResponse(
        400,
        err(
          'INVALID_ARGUMENT',
          'INVALID_ARGUMENT',
          'The registration token is not a valid FCM registration token',
        ),
      ).kind,
    ).toBe('prune');
    expect(
      mapFcmResponse(
        400,
        err(
          'INVALID_ARGUMENT',
          'INVALID_ARGUMENT',
          'Invalid value at message.android.ttl',
        ),
      ).kind,
    ).toBe('drop');
    expect(
      mapFcmResponse(429, err('RESOURCE_EXHAUSTED', 'QUOTA_EXCEEDED'), '20'),
    ).toMatchObject({ kind: 'retry', retryAfterMs: 20_000 });
    expect(mapFcmResponse(503, err('UNAVAILABLE', 'UNAVAILABLE')).kind).toBe(
      'retry',
    );
    expect(mapFcmResponse(500, err('INTERNAL', 'INTERNAL')).kind).toBe('retry');
    expect(
      mapFcmResponse(401, err('UNAUTHENTICATED', 'THIRD_PARTY_AUTH_ERROR'))
        .kind,
    ).toBe('failed');
    expect(
      mapFcmResponse(403, err('PERMISSION_DENIED', 'PERMISSION_DENIED')).kind,
    ).toBe('failed');
  });

  it('a rejected service account counts as a failure, not a retry; network → retry', async () => {
    const bad = new FcmSender(creds, async () =>
      json(400, { error: 'invalid_grant' }),
    );
    await expect(
      bad.send({ channel: 'fcm', token: TOKEN }, CONTENT),
    ).resolves.toEqual({
      kind: 'failed',
      reason: 'fcm oauth 400',
    });
    const down = new FcmSender(creds, async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      down.send({ channel: 'fcm', token: TOKEN }, CONTENT),
    ).resolves.toMatchObject({ kind: 'retry' });
  });

  it('never puts the token in an outcome reason', async () => {
    const { sender } = harness([
      json(400, {
        error: { status: 'INVALID_ARGUMENT', message: `bad ${TOKEN}` },
      }),
    ]);
    const out = await sender.send({ channel: 'fcm', token: TOKEN }, CONTENT);
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  it('is off without a service account', () => {
    expect(new FcmSender(null).enabled).toBe(false);
  });
});

// ── APNs over HTTP/2 (local mock: there is no Apple key yet) ─────────────────

describe('ApnsSender (local HTTP/2 mock)', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  const creds = {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    keyId: 'ABC123DEFG',
    teamId: 'TEAM123456',
    bundleId: 'com.ocopuslabs.luna',
    environment: 'development' as const,
  };
  const TOKEN = 'ab'.repeat(32);

  let server: Http2Server;
  let origin: string;
  const seen: { headers: IncomingHttpHeaders; body: string }[] = [];
  let reply: (stream: ServerHttp2Stream) => void = (s) => {
    s.respond({ [constants.HTTP2_HEADER_STATUS]: 200, 'apns-id': 'x' });
    s.end();
  };

  beforeAll(async () => {
    server = createServer();
    server.on('stream', (stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => chunks.push(c));
      stream.on('end', () => {
        seen.push({ headers, body: Buffer.concat(chunks).toString() });
        reply(stream);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    seen.length = 0;
  });

  function respondWith(
    status: number,
    reason?: string,
    extra: Record<string, string> = {},
  ) {
    reply = (s) => {
      s.respond({
        [constants.HTTP2_HEADER_STATUS]: status,
        'content-type': 'application/json',
        ...extra,
      });
      s.end(reason ? JSON.stringify({ reason }) : undefined);
    };
  }

  it('signs an ES256 provider token (kid, iss, iat) that verifies with the team key', () => {
    const jwt = decodeJwt(
      apnsProviderToken(creds, Date.parse('2026-10-13T08:00:00Z')),
    );
    expect(jwt.header).toEqual({ alg: 'ES256', kid: 'ABC123DEFG' });
    expect(jwt.claims).toEqual({
      iss: 'TEAM123456',
      iat: Math.floor(Date.parse('2026-10-13T08:00:00Z') / 1000),
    });
    expect(jwt.signature).toHaveLength(64); // raw r||s, not DER
    expect(
      cryptoVerify(
        'sha256',
        Buffer.from(jwt.signingInput),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        jwt.signature,
      ),
    ).toBe(true);
  });

  it('POSTs /3/device/<token> over HTTP/2 with the APNs headers and body', async () => {
    respondWith(200);
    const sender = new ApnsSender(creds, { origin });
    await expect(
      sender.send({ channel: 'apns', token: TOKEN }, CONTENT),
    ).resolves.toEqual({ kind: 'sent' });
    const req = seen[0];
    expect(req.headers[':method']).toBe('POST');
    expect(req.headers[':path']).toBe(`/3/device/${TOKEN}`);
    expect(req.headers['apns-topic']).toBe('com.ocopuslabs.luna');
    expect(req.headers['apns-push-type']).toBe('alert');
    expect(req.headers['apns-priority']).toBe('10');
    expect(String(req.headers.authorization)).toMatch(
      /^bearer [\w-]+\.[\w-]+\.[\w-]+$/,
    );
    const body = JSON.parse(req.body);
    expect(body.aps.alert.title).toBe(CONTENT.title);
    expect(body.aps['interruption-level']).toBe('time-sensitive');
    sender.close();
  });

  it('reuses one connection and one provider token across sends', async () => {
    respondWith(200);
    const sender = new ApnsSender(creds, { origin });
    await sender.send({ channel: 'apns', token: TOKEN }, CONTENT);
    await sender.send({ channel: 'apns', token: TOKEN }, CONTENT);
    expect(seen[0].headers.authorization).toBe(seen[1].headers.authorization);
    sender.close();
  });

  it.each([
    [410, 'Unregistered', 'prune'],
    [400, 'BadDeviceToken', 'prune'],
    [400, 'DeviceTokenNotForTopic', 'prune'],
    [400, 'PayloadEmpty', 'drop'],
    [413, 'PayloadTooLarge', 'drop'],
    [429, 'TooManyRequests', 'retry'],
    [503, 'ServiceUnavailable', 'retry'],
    [403, 'InvalidProviderToken', 'failed'],
    [403, 'ExpiredProviderToken', 'retry'],
  ])('%i %s → %s', async (status, reason, kind) => {
    respondWith(status, reason);
    const sender = new ApnsSender(creds, { origin });
    await expect(
      sender.send({ channel: 'apns', token: TOKEN }, CONTENT),
    ).resolves.toMatchObject({ kind });
    sender.close();
  });

  it('mints a fresh provider token after ExpiredProviderToken', async () => {
    let t = Date.parse('2026-10-13T08:00:00Z');
    const sender = new ApnsSender(creds, { origin, now: () => t });
    respondWith(403, 'ExpiredProviderToken');
    await sender.send({ channel: 'apns', token: TOKEN }, CONTENT);
    t += 1000;
    respondWith(200);
    await sender.send({ channel: 'apns', token: TOKEN }, CONTENT);
    expect(seen[0].headers.authorization).not.toBe(
      seen[1].headers.authorization,
    );
    sender.close();
  });

  it('a malformed token is pruned without a request; a dead host is a retry', async () => {
    const sender = new ApnsSender(creds, { origin });
    await expect(
      sender.send({ channel: 'apns', token: 'not-hex' }, CONTENT),
    ).resolves.toMatchObject({ kind: 'prune' });
    expect(seen).toHaveLength(0);
    const dead = new ApnsSender(creds, { origin: 'http://127.0.0.1:1' });
    await expect(
      dead.send({ channel: 'apns', token: TOKEN }, CONTENT),
    ).resolves.toMatchObject({ kind: 'retry' });
    dead.close();
    sender.close();
  });

  it('maps Retry-After and is off without a key', () => {
    expect(mapApnsResponse(429, 'TooManyRequests', '5')).toMatchObject({
      retryAfterMs: 5000,
    });
    expect(new ApnsSender(null).enabled).toBe(false);
  });
});

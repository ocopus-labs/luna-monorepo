/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-argument -- jest mock call arguments are untyped */
import { createHmac } from 'crypto';
import {
  DisabledWhatsappProvider,
  FakeWhatsappProvider,
  MetaCloudWhatsappProvider,
  cleanTemplateParam,
  createWhatsappProvider,
  mapMetaError,
  maskWhatsappNumber,
  metaChallengeResponse,
  notificationAddressHash,
  parseMetaWebhook,
  readWhatsappConfig,
  verifyMetaSignature,
} from './index';

/** WA-02 / WA-04: the provider seam, Meta's API, config and webhook parsing. */

describe('readWhatsappConfig (all optional; absent = off)', () => {
  it('is off with nothing set', () => {
    const c = readWhatsappConfig({});
    expect(c.provider).toBe('off');
    expect(createWhatsappProvider(c)).toBeInstanceOf(DisabledWhatsappProvider);
  });

  it('turns Meta on only with the phone number id and the token', () => {
    const half = readWhatsappConfig({
      WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
    });
    expect(half.provider).toBe('off');
    const full = readWhatsappConfig({
      WHATSAPP_PHONE_NUMBER_ID: '123456789012345',
      WHATSAPP_ACCESS_TOKEN: 'EAAG'.padEnd(40, 'x'),
    });
    expect(full.provider).toBe('meta');
    expect(createWhatsappProvider(full)).toBeInstanceOf(
      MetaCloudWhatsappProvider,
    );
    // Without the app secret, webhooks can't be trusted: said at boot.
    expect(full.problems.join(' ')).toContain('WHATSAPP_APP_SECRET');
  });

  it('refuses the fake provider in production', () => {
    expect(
      readWhatsappConfig({ WHATSAPP_PROVIDER: 'fake', NODE_ENV: 'production' })
        .provider,
    ).toBe('off');
    expect(
      readWhatsappConfig({ WHATSAPP_PROVIDER: 'fake', NODE_ENV: 'test' })
        .provider,
    ).toBe('fake');
  });

  it('ignores a malformed value without echoing it', () => {
    const c = readWhatsappConfig({
      WHATSAPP_PHONE_NUMBER_ID: 'not-a-number',
      WHATSAPP_ACCESS_TOKEN: 'EAAG'.padEnd(40, 'x'),
    });
    expect(c.provider).toBe('off');
    expect(c.problems.join(' ')).not.toContain('not-a-number');
  });
});

describe('MetaCloudWhatsappProvider', () => {
  const opts = {
    phoneNumberId: '1098765',
    accessToken: 'tok'.padEnd(30, 'x'),
    graphVersion: 'v23.0',
  };

  it('posts a template with body and button components', async () => {
    const fetch = jest.fn().mockResolvedValue({
      status: 200,
      json: () => Promise.resolve({ messages: [{ id: 'wamid.ABC' }] }),
    });
    const p = new MetaCloudWhatsappProvider(opts, fetch);
    const r = await p.sendTemplate({
      to: '+919876543210',
      template: 'daily_summary_v1',
      language: 'en',
      bodyParams: ['Apla Adda', 'line\nbreak'],
      buttons: [
        { index: 0, subType: 'url', text: 'restaurant/apla/dashboard' },
      ],
    });
    expect(r).toEqual({ ok: true, messageId: 'wamid.ABC' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v23.0/1098765/messages');
    expect(init.headers.Authorization).toBe(`Bearer ${opts.accessToken}`);
    const body = JSON.parse(init.body);
    expect(body.to).toBe('919876543210');
    expect(body.template.components).toEqual([
      {
        type: 'body',
        parameters: [
          { type: 'text', text: 'Apla Adda' },
          { type: 'text', text: 'line break' },
        ],
      },
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: 'restaurant/apla/dashboard' }],
      },
    ]);
  });

  it('maps failures to retry or not', async () => {
    const fetch = jest.fn().mockResolvedValue({
      status: 400,
      json: () =>
        Promise.resolve({
          error: {
            code: 131026,
            type: 'OAuthException',
            message: 'to +919876543210',
          },
        }),
    });
    const r = await new MetaCloudWhatsappProvider(opts, fetch).sendText(
      '+919876543210',
      'hi',
    );
    expect(r).toMatchObject({
      ok: false,
      reason: 'invalid_recipient',
      retryable: false,
      providerCode: 131026,
    });
    // Meta's message can echo the number; it never reaches our result.
    expect(JSON.stringify(r)).not.toContain('9876543210');
  });

  it.each([
    [429, { error: { code: 130429 } }, 'rate_limited', true],
    [400, { error: { code: 131056 } }, 'rate_limited', true],
    [400, { error: { code: 131048 } }, 'limit_reached', false],
    [400, { error: { code: 132001 } }, 'template', false],
    [401, { error: { code: 190 } }, 'auth', false],
    [503, null, 'transient', true],
    [400, { error: { code: 999999 } }, 'template', false],
  ])('HTTP %s %j → %s', (status, body, reason, retryable) => {
    expect(mapMetaError(status, body)).toMatchObject({ reason, retryable });
  });

  it('treats a network error as transient', async () => {
    const fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
    const r = await new MetaCloudWhatsappProvider(opts, fetch).sendText(
      '+919876543210',
      'hi',
    );
    expect(r).toMatchObject({
      ok: false,
      reason: 'transient',
      retryable: true,
    });
  });
});

describe('FakeWhatsappProvider', () => {
  it('records sends and fails on the reserved endings', async () => {
    const p = new FakeWhatsappProvider();
    await expect(
      p.sendTemplate({
        to: '+919876543210',
        template: 't',
        language: 'en',
        bodyParams: ['x'],
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(p.sent).toHaveLength(1);
    await expect(p.sendText('+919876500000', 'x')).resolves.toMatchObject({
      reason: 'invalid_recipient',
    });
    await expect(p.sendText('+919876500429', 'x')).resolves.toMatchObject({
      reason: 'rate_limited',
    });
  });
});

describe('Meta webhook', () => {
  const secret = 'app-secret-0123456789abcdef';
  const sign = (body: string) =>
    `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

  it('verifies X-Hub-Signature-256 over the raw body, fail closed', () => {
    const body = '{"object":"whatsapp_business_account"}';
    expect(verifyMetaSignature(body, sign(body), secret)).toBe(true);
    expect(verifyMetaSignature(`${body} `, sign(body), secret)).toBe(false);
    expect(verifyMetaSignature(body, sign(body), null)).toBe(false);
    expect(verifyMetaSignature(undefined, sign(body), secret)).toBe(false);
    expect(verifyMetaSignature(body, 'sha256=zz', secret)).toBe(false);
  });

  it('answers the subscribe challenge only with the right token', () => {
    const q = {
      'hub.mode': 'subscribe',
      'hub.verify_token': 'verify-me-123',
      'hub.challenge': '1158201444',
    };
    expect(metaChallengeResponse(q, 'verify-me-123')).toBe('1158201444');
    expect(metaChallengeResponse(q, 'other-token-99')).toBeNull();
    expect(
      metaChallengeResponse(
        { ...q, 'hub.mode': 'unsubscribe' },
        'verify-me-123',
      ),
    ).toBeNull();
    expect(metaChallengeResponse(q, null)).toBeNull();
  });

  it('parses statuses, inbound text and template updates', () => {
    const events = parseMetaWebhook({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                statuses: [
                  { id: 'wamid.1', status: 'delivered' },
                  {
                    id: 'wamid.2',
                    status: 'failed',
                    errors: [{ code: 131026 }],
                  },
                  { id: 'wamid.3', status: 'weird' },
                ],
                messages: [
                  {
                    id: 'wamid.in',
                    from: '919876543210',
                    type: 'text',
                    text: { body: 'STOP' },
                  },
                ],
              },
            },
            {
              field: 'template_category_update',
              value: {
                message_template_name: 'daily_summary_v1',
                new_category: 'MARKETING',
              },
            },
          ],
        },
      ],
    });
    expect(events).toEqual([
      { kind: 'status', messageId: 'wamid.1', status: 'delivered' },
      {
        kind: 'status',
        messageId: 'wamid.2',
        status: 'failed',
        errorCode: 131026,
      },
      {
        kind: 'inbound',
        messageId: 'wamid.in',
        from: '+919876543210',
        text: 'STOP',
      },
      {
        kind: 'template',
        field: 'template_category_update',
        event: 'MARKETING',
        template: 'daily_summary_v1',
      },
    ]);
    expect(parseMetaWebhook({ object: 'page', entry: [] })).toEqual([]);
  });
});

describe('recipient addresses', () => {
  it('masks a number as +91 98•••• 3210', () => {
    expect(maskWhatsappNumber('+919876543210')).toBe('+91 98•••• 3210');
  });

  it('hashes with a key, per channel, deterministically', () => {
    const before = process.env.BLIND_INDEX_KEY;
    process.env.BLIND_INDEX_KEY = 'k'.repeat(40);
    const a = notificationAddressHash('whatsapp', '+919876543210');
    expect(a).toBe(notificationAddressHash('whatsapp', '+919876543210'));
    expect(a).not.toBe(notificationAddressHash('email', '+919876543210'));
    process.env.BLIND_INDEX_KEY = 'j'.repeat(40);
    expect(notificationAddressHash('whatsapp', '+919876543210')).not.toBe(a);
    process.env.BLIND_INDEX_KEY = before;
  });

  it('cleans template variables Meta would reject', () => {
    expect(cleanTemplateParam('a\n\tb     c')).toBe('a b   c');
    expect(cleanTemplateParam('   ')).toBe('—');
  });
});

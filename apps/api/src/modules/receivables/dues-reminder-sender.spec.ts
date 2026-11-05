/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
import { randomBytes } from 'crypto';

process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');

jest.mock('src/modules/prisma', () => ({ PrismaService: class {} }));
jest.mock('src/modules/mail', () => ({ MailService: class {} }));
jest.mock('src/modules/notification', () => ({
  NotificationService: class {},
  SmsComposerRegistry: class {},
}));
jest.mock('src/modules/guest-notify', () => ({
  GuestChannelsService: class {},
}));

import { Prisma } from '@prisma/client';
import {
  encryptField,
  isCiphertextEnvelope,
  openText,
  sealText,
} from 'src/lib/crypto';
import { hashStatementToken, newStatementToken } from 'src/lib/receivables';
import { DuesReminderSender, type DuesRecipient } from './dues-reminder-sender';

/**
 * RX-69 dues reminder sender. Contracts:
 * - with no env flags only email is available; SMS needs `DUES_SMS_ENABLE`
 *   + the DLT id (a Hindi text only on its own `_HI` id, else English on
 *   the base id); WhatsApp needs `WHATSAPP_GUEST_ENABLE` + the template;
 * - a channel the customer unsubscribed from is never used;
 * - preview hints are masked (`•••• 1234`, `p•••@example.test`);
 * - a queued SMS carries `refs.reminderId` + the sealed token only (no
 *   number in refs, no URL in the log body), and isn't queued without a
 *   field key; at send time `composeSms` refuses a rotated, expired or
 *   switched-off link;
 * - email goes through `sendGuestNotice` with an idempotency key per
 *   reminder and the statement URL as its action.
 */

const B = 'biz-A';
const C = 'cust-1';
const PHONE = '+919876543210';
const EMAIL = 'priya@example.test';
const SMS_ON = {
  DUES_SMS_ENABLE: 'on',
  SMS_DLT_TEMPLATE_DUES_REMINDER: '1107000000000000069',
};
const WA_ON = {
  WHATSAPP_GUEST_ENABLE: 'on',
  WHATSAPP_TEMPLATE_GUEST_DUES_REMINDER: 'luna_dues_reminder',
};
const OFFERS_HI = {
  storefront: { languages: { offered: ['en', 'hi'], default: 'hi' } },
};

function target(o: Partial<DuesRecipient> = {}): DuesRecipient {
  return {
    businessName: 'Kapda House',
    timeZone: 'Asia/Kolkata',
    locale: 'en',
    phone: PHONE,
    phoneLast4: '3210',
    email: EMAIL,
    optedOut: new Set(),
    ...o,
  };
}

const message = (token = newStatementToken()) => ({
  reminderId: 'rem-1',
  token,
  balance: '1250.50',
  overdue: '800.00',
  currency: 'INR',
  expiresAt: new Date('2026-11-19T10:00:00.000Z'),
});

interface Opts {
  env?: Record<string, string>;
  customer?: Record<string, unknown> | null;
  business?: Record<string, unknown> | null;
  unsubscribed?: string[];
  reminder?: Record<string, unknown> | null;
  link?: Record<string, unknown> | null;
  suppressed?: boolean;
  mailFails?: boolean;
  whatsapp?: string;
  noNotifications?: boolean;
}

/** The business row the copy names (null = gone). */
function businessTable(o: Opts) {
  return {
    business: {
      findUnique: jest.fn(async (..._a: any[]) =>
        o.business === null
          ? null
          : {
              name: 'Kapda House',
              settings: {},
              status: 'active',
              timezone: 'Asia/Kolkata',
              ...o.business,
            },
      ),
    },
  };
}

/** The customer's encrypted contact and their unsubscribes. */
function customerTables(o: Opts) {
  return {
    customer: {
      findFirst: jest.fn(async (..._a: any[]) =>
        o.customer === null
          ? null
          : {
              phone: encryptField(PHONE),
              email: encryptField(EMAIL),
              phoneLast4: '3210',
              status: 'active',
              erasedAt: null,
              ...o.customer,
            },
      ),
    },
    customerConsent: {
      findMany: jest.fn(async ({ where }: any) =>
        where.state === 'unsubscribed'
          ? (o.unsubscribed ?? []).map((channel) => ({ channel }))
          : [],
      ),
    },
  };
}

/** The reminder row and its statement link. */
function reminderTables(o: Opts) {
  return {
    receivableReminder: {
      findFirst: jest.fn(async (..._a: any[]) =>
        o.reminder === null
          ? null
          : {
              customerId: C,
              linkId: 'link-1',
              balance: new Prisma.Decimal('1250.5'),
              overdue: new Prisma.Decimal('800'),
              currency: 'INR',
              ...o.reminder,
            },
      ),
    },
    customerStatementLink: {
      findFirst: jest.fn(async (..._a: any[]) =>
        o.link === null ? null : { ...o.link },
      ),
    },
  };
}

/** Mail, SMS and WhatsApp, each answering per the options. */
function outlets(o: Opts) {
  const mail = {
    sendGuestNotice: jest.fn(async (..._a: any[]) => ({
      success: !o.mailFails,
      suppressed: o.suppressed ?? false,
    })),
  };
  const notifications = {
    queueSms: jest.fn(async (..._a: any[]) => undefined),
  };
  const channels = {
    sendWhatsapp: jest.fn(async (..._a: any[]) => o.whatsapp ?? 'sent'),
  };
  return { mail, notifications, channels };
}

function setup(o: Opts = {}) {
  const prisma = {
    ...businessTable(o),
    ...customerTables(o),
    ...reminderTables(o),
  };
  const { mail, notifications, channels } = outlets(o);
  const registry = { register: jest.fn() };
  const sender = new DuesReminderSender(
    prisma as any,
    mail as any,
    o.noNotifications ? undefined : (notifications as any),
    channels as any,
    registry as any,
  );
  sender.env = o.env ?? {};
  return { sender, prisma, mail, notifications, channels, registry };
}

describe('DuesReminderSender.channelAvailable', () => {
  it('with no env flags only email is available', () => {
    const { sender, registry } = setup();
    expect(sender.channelAvailable('email')).toBe(true);
    expect(sender.channelAvailable('sms')).toBe(false);
    expect(sender.channelAvailable('whatsapp')).toBe(false);
    // The composer is registered for the send-time rebuild.
    expect(registry.register).toHaveBeenCalledWith(
      ['dues_reminder'],
      expect.any(Function),
    );
  });

  it('SMS needs both the flag and the DLT id', () => {
    expect(
      setup({ env: { DUES_SMS_ENABLE: 'on' } }).sender.channelAvailable('sms'),
    ).toBe(false);
    expect(
      setup({
        env: { SMS_DLT_TEMPLATE_DUES_REMINDER: '1107' },
      }).sender.channelAvailable('sms'),
    ).toBe(false);
    expect(setup({ env: SMS_ON }).sender.channelAvailable('sms')).toBe(true);
    // Hindi falls back to English on the base id, so SMS is still available.
    expect(setup({ env: SMS_ON }).sender.channelAvailable('sms', 'hi')).toBe(
      true,
    );
    // No SMS service wired → not available even with the flags.
    expect(
      setup({ env: SMS_ON, noNotifications: true }).sender.channelAvailable(
        'sms',
      ),
    ).toBe(false);
  });

  it('WhatsApp needs both the flag and the approved template', () => {
    expect(
      setup({ env: { WHATSAPP_GUEST_ENABLE: 'on' } }).sender.channelAvailable(
        'whatsapp',
      ),
    ).toBe(false);
    expect(
      setup({
        env: { WHATSAPP_TEMPLATE_GUEST_DUES_REMINDER: 'x' },
      }).sender.channelAvailable('whatsapp'),
    ).toBe(false);
    expect(setup({ env: WA_ON }).sender.channelAvailable('whatsapp')).toBe(
      true,
    );
  });
});

describe('DuesReminderSender.recipient', () => {
  it('opens the sealed contact, scoped by business, and reads only unsubscribed consents', async () => {
    const { sender, prisma } = setup({ unsubscribed: ['sms'] });
    const r = await sender.recipient(B, C);
    expect(r).not.toBeNull();
    expect(r.phone).toBe(PHONE);
    expect(r.email).toBe(EMAIL);
    expect([...r.optedOut]).toEqual(['sms']);
    expect(prisma.customer.findFirst.mock.calls[0][0].where).toEqual({
      id: C,
      businessId: B,
    });
    expect(prisma.customerConsent.findMany.mock.calls[0][0].where).toEqual({
      businessId: B,
      customerId: C,
      state: 'unsubscribed',
    });
  });

  it.each<[string, Opts]>([
    ['deleted business', { business: { status: 'deleted' } }],
    ['suspended business', { business: { status: 'suspended' } }],
    ['missing customer', { customer: null }],
    ['erased customer', { customer: { erasedAt: new Date() } }],
    ['merged customer', { customer: { status: 'merged' } }],
  ])('%s → null (nothing may go)', async (_n, opts) => {
    expect(await setup(opts).sender.recipient(B, C)).toBeNull();
  });

  it("takes the business's default guest language", async () => {
    const r = await setup({
      business: { settings: OFFERS_HI },
    }).sender.recipient(B, C);
    expect(r.locale).toBe('hi');
  });
});

describe('DuesReminderSender.routes (preview hints)', () => {
  it('masks the phone and email, never the full value', () => {
    const { sender } = setup({ env: { ...SMS_ON } });
    const routes = sender.routes(target({ phoneLast4: '1234' }), [
      'email',
      'sms',
    ]);
    expect(routes).toEqual([
      { channel: 'sms', to: '•••• 1234' },
      { channel: 'email', to: 'p•••@example.test' },
    ]);
    expect(JSON.stringify(routes)).not.toContain('9876543210');
    expect(JSON.stringify(routes)).not.toContain('priya');
  });

  it('one phone message: WhatsApp first, else SMS', () => {
    const { sender } = setup({ env: { ...SMS_ON, ...WA_ON } });
    expect(
      sender.routes(target(), ['sms', 'whatsapp']).map((r) => r.channel),
    ).toEqual(['whatsapp']);
  });

  it('never routes a channel the customer unsubscribed from', () => {
    const { sender } = setup({ env: { ...SMS_ON, ...WA_ON } });
    const t = target({ optedOut: new Set(['whatsapp', 'email']) });
    expect(
      sender.routes(t, ['email', 'sms', 'whatsapp']).map((r) => r.channel),
    ).toEqual(['sms']);
    const all = target({ optedOut: new Set(['whatsapp', 'email', 'sms']) });
    expect(sender.routes(all, ['email', 'sms', 'whatsapp'])).toEqual([]);
  });

  it('a chosen channel that is switched off here, or a missing contact, gives no route', () => {
    const { sender } = setup();
    expect(sender.routes(target(), ['sms', 'whatsapp'])).toEqual([]);
    expect(sender.routes(target({ email: null }), ['email'])).toEqual([]);
    expect(
      setup({ env: SMS_ON }).sender.routes(target({ phone: null }), ['sms']),
    ).toEqual([]);
  });
});

describe('DuesReminderSender.send', () => {
  it('email: sendGuestNotice with the per-reminder idempotency key and the statement URL', async () => {
    const { sender, mail } = setup();
    const m = message();
    const out = await sender.send(B, target(), ['email'], m);
    expect(out).toEqual({ channels: ['email'], suppressed: false, failed: [] });
    expect(mail.sendGuestNotice).toHaveBeenCalledTimes(1);
    const [to, copy, lang, opts] = mail.sendGuestNotice.mock.calls[0];
    expect(to).toBe(EMAIL);
    expect(lang).toBe('en');
    expect(opts.idempotencyKey).toBe('dues-reminder-rem-1');
    expect(opts.fromName).toBe('Kapda House');
    expect(copy.actions[0].url).toContain(m.token);
    expect(copy.subject).toContain('₹1,250.50');
  });

  it('a suppressed email (MAIL_DELIVERY off) is reported as suppressed', async () => {
    const out = await setup({ suppressed: true }).sender.send(
      B,
      target(),
      ['email'],
      message(),
    );
    expect(out).toEqual({ channels: ['email'], suppressed: true, failed: [] });
  });

  it('a failing email is recorded as failed, not thrown', async () => {
    const out = await setup({ mailFails: true }).sender.send(
      B,
      target(),
      ['email'],
      message(),
    );
    expect(out).toEqual({ channels: [], suppressed: false, failed: ['email'] });
  });

  it('never emails an unsubscribed customer', async () => {
    const { sender, mail } = setup();
    const out = await sender.send(
      B,
      target({ optedOut: new Set(['email']) }),
      ['email'],
      message(),
    );
    expect(out.channels).toEqual([]);
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
  });

  it('queues the SMS with ids and the sealed token only', async () => {
    const { sender, notifications } = setup({ env: SMS_ON });
    const m = message();
    const out = await sender.send(B, target(), ['sms'], m);
    expect(out.channels).toEqual(['sms']);
    expect(notifications.queueSms).toHaveBeenCalledTimes(1);
    const [biz, job] = notifications.queueSms.mock.calls[0];
    expect(biz).toBe(B);
    expect(job.template).toBe('dues_reminder');
    expect(job.refs).toEqual({ reminderId: 'rem-1' });
    expect(JSON.stringify(job.refs)).not.toContain('9876543210');
    expect(job.dltTemplateId).toBe('1107000000000000069');
    expect(isCiphertextEnvelope(job.sealedSecret)).toBe(true);
    expect(job.sealedSecret).not.toContain(m.token);
    expect(openText(job.sealedSecret)).toBe(m.token);
    expect(job.logBody).toContain('[statement link]');
    expect(job.logBody).not.toContain(m.token);
    expect(job.logBody).not.toMatch(/https?:\/\//);
  });

  it('a Hindi customer gets the Hindi text on the _HI id, else English on the base id', async () => {
    const hi = setup({
      env: {
        ...SMS_ON,
        SMS_DLT_TEMPLATE_DUES_REMINDER_HI: '1107000000000000070',
      },
    });
    await hi.sender.send(B, target({ locale: 'hi' }), ['sms'], message());
    const hiJob = hi.notifications.queueSms.mock.calls[0][1];
    expect(hiJob.dltTemplateId).toBe('1107000000000000070');
    expect(hiJob.logBody).toContain('बकाया');

    const fallback = setup({ env: SMS_ON });
    await fallback.sender.send(B, target({ locale: 'hi' }), ['sms'], message());
    const enJob = fallback.notifications.queueSms.mock.calls[0][1];
    expect(enJob.dltTemplateId).toBe('1107000000000000069');
    expect(enJob.logBody).toContain('is due on your account');
    expect(enJob.logBody).not.toContain('बकाया');
  });

  it('without a field encryption key the SMS is not queued at all', async () => {
    const saved = process.env.FIELD_ENCRYPTION_KEY;
    delete process.env.FIELD_ENCRYPTION_KEY;
    try {
      const { sender, notifications } = setup({ env: SMS_ON });
      const out = await sender.send(B, target(), ['sms'], message());
      expect(notifications.queueSms).not.toHaveBeenCalled();
      expect(out.channels).toEqual([]);
    } finally {
      process.env.FIELD_ENCRYPTION_KEY = saved;
    }
  });

  it('WhatsApp sends the template params with the statement URL; no SMS on top', async () => {
    const { sender, channels, notifications } = setup({
      env: { ...SMS_ON, ...WA_ON },
    });
    const m = message();
    const out = await sender.send(B, target(), ['sms', 'whatsapp'], m);
    expect(out.channels).toEqual(['whatsapp']);
    expect(notifications.queueSms).not.toHaveBeenCalled();
    const [key, args] = channels.sendWhatsapp.mock.calls[0];
    expect(key).toBe('dues_reminder');
    expect(args.phone).toBe(PHONE);
    expect(args.params.amount).toBe('₹1,250.50');
    expect(args.params.statementUrl).toContain(m.token);
  });

  it('WhatsApp not taken (skipped or failed): the SMS goes instead when chosen and registered', async () => {
    for (const whatsapp of ['prefs', 'failed']) {
      const { sender, notifications } = setup({
        env: { ...SMS_ON, ...WA_ON },
        whatsapp,
      });
      const out = await sender.send(
        B,
        target(),
        ['sms', 'whatsapp'],
        message(),
      );
      expect(notifications.queueSms).toHaveBeenCalledTimes(1);
      expect(out.channels).toEqual(['sms']);
    }
  });

  it('WhatsApp not taken and SMS not chosen: nothing else goes', async () => {
    const { sender, notifications } = setup({
      env: { ...SMS_ON, ...WA_ON },
      whatsapp: 'prefs',
    });
    const out = await sender.send(B, target(), ['whatsapp'], message());
    expect(notifications.queueSms).not.toHaveBeenCalled();
    expect(out.channels).toEqual([]);
  });

  it('quotes past due no higher than the balance (an advance lowers the balance)', () => {
    const { sender } = setup();
    const p = sender.params(
      target(),
      {
        balance: '400.00',
        overdue: '1000.00',
        currency: 'INR',
        expiresAt: new Date(),
      },
      'u',
    );
    expect(p.amount).toBe('₹400.00');
    expect(p.overdue).toBe('₹400.00');
  });

  it('one channel failing does not stop the next', async () => {
    const { sender, mail } = setup({ env: WA_ON, whatsapp: 'failed' });
    const out = await sender.send(
      B,
      target(),
      ['whatsapp', 'email'],
      message(),
    );
    expect(out).toEqual({
      channels: ['email'],
      suppressed: false,
      failed: ['whatsapp'],
    });
    expect(mail.sendGuestNotice).toHaveBeenCalledTimes(1);
  });
});

describe('DuesReminderSender.composeSms (send time)', () => {
  const liveLink = (token: string, extra: Record<string, unknown> = {}) => ({
    tokenHash: hashStatementToken(token),
    revokedAt: null,
    expiresAt: new Date(Date.now() + 86_400_000),
    ...extra,
  });
  const job = (token: string) =>
    ({
      businessId: B,
      notificationLogId: 'log-1',
      template: 'dues_reminder',
      refs: { reminderId: 'rem-1' },
      sealedSecret: sealText(token, { untrusted: true }),
    }) as any;

  it('builds the text with the real link to the re-read number', async () => {
    const t = newStatementToken();
    const { sender, prisma } = setup({ env: SMS_ON, link: liveLink(t) });
    const r = (await sender.composeSms(job(t))) as { to: string; body: string };
    expect(r.to).toBe(PHONE);
    expect(r.body).toContain(t);
    expect(r.body).toContain('₹1,250.50');
    expect(prisma.receivableReminder.findFirst.mock.calls[0][0].where).toEqual({
      id: 'rem-1',
      businessId: B,
    });
    expect(
      prisma.customerStatementLink.findFirst.mock.calls[0][0].where,
    ).toEqual({
      id: 'link-1',
      businessId: B,
    });
  });

  it('skips `rotated` when the sealed token is not the link’s (a newer reminder replaced it)', async () => {
    const t = newStatementToken();
    const { sender } = setup({
      env: SMS_ON,
      link: liveLink(newStatementToken()),
    });
    expect(await sender.composeSms(job(t))).toEqual({ skip: 'rotated' });
  });

  it('skips `expired` when the link is revoked or past its expiry', async () => {
    const t = newStatementToken();
    const revoked = setup({
      env: SMS_ON,
      link: liveLink(t, { revokedAt: new Date() }),
    });
    expect(await revoked.sender.composeSms(job(t))).toEqual({
      skip: 'expired',
    });
    const expired = setup({
      env: SMS_ON,
      link: liveLink(t, { expiresAt: new Date(Date.now() - 1) }),
    });
    expect(await expired.sender.composeSms(job(t))).toEqual({
      skip: 'expired',
    });
  });

  it('skips `off` when the flag was switched off after queueing', async () => {
    const t = newStatementToken();
    const { sender } = setup({ env: {}, link: liveLink(t) });
    expect(await sender.composeSms(job(t))).toEqual({ skip: 'off' });
  });

  it('skips `prefs` when the customer unsubscribed from SMS since', async () => {
    const t = newStatementToken();
    const { sender } = setup({
      env: SMS_ON,
      link: liveLink(t),
      unsubscribed: ['sms'],
    });
    expect(await sender.composeSms(job(t))).toEqual({ skip: 'prefs' });
  });
});

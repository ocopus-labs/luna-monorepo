/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/mail', () => ({ MailService: class MailService {} }));
jest.mock('src/modules/notification', () => ({
  NotificationService: class NotificationService {},
  SmsComposerRegistry: class SmsComposerRegistry {},
}));
jest.mock('src/modules/guest-notify', () => ({
  GuestChannelsService: class GuestChannelsService {},
}));

import { randomBytes } from 'node:crypto';
import { encryptField } from 'src/lib/crypto';
import { ALTERATION_NOTICE_COPY } from './alteration-copy';
import { AlterationNotifierService } from './alteration-notifier.service';

/**
 * RX-49 "your alteration is ready" notice. Contracts:
 * - consent: only when the customer agreed (`notifyCustomer`), never to an
 *   erased/merged record, never on a channel they unsubscribed from;
 * - SMS only with the flag on AND the DLT template id set, queued with ids
 *   only (the number is re-read at send time by `composeSms`);
 * - WhatsApp first; when it goes, no SMS on top;
 * - email in the ticket's language when the business offers it;
 * - the result lands on the ticket (scoped by business); nothing throws.
 * The customer's phone and email are stored encrypted, as on `Customer`.
 */

const BIZ = 'biz-A';
const PHONE = '+919876543210';
const EMAIL = 'priya@example.com';
const SMS_ON = {
  ALTERATION_SMS_ENABLE: 'on',
  SMS_DLT_TEMPLATE_ALTERATION_READY: '1107000000000000001',
};
const OFFERS_HI = {
  storefront: { languages: { offered: ['en', 'hi'], default: 'en' } },
};

const savedKey = process.env.FIELD_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
});
afterAll(() => {
  if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
  else process.env.FIELD_ENCRYPTION_KEY = savedKey;
});

interface MockOpts {
  ticket?: Record<string, unknown> | null;
  customer?: Record<string, unknown> | null;
  settings?: unknown;
  unsubscribed?: string[];
  env?: Record<string, string>;
  whatsapp?: string | (() => Promise<string>);
  channels?: boolean;
  mailThrows?: boolean;
  suppressed?: boolean;
}

function ticketRow(o: MockOpts) {
  if (o.ticket === null) return null;
  return {
    ticketNumber: 42,
    status: 'ready',
    customerId: 'c-1',
    notifyCustomer: true,
    locale: null,
    ...o.ticket,
  };
}

function customerRow(o: MockOpts) {
  if (o.customer === null) return null;
  return {
    phone: encryptField(PHONE),
    email: encryptField(EMAIL),
    status: 'active',
    erasedAt: null,
    ...o.customer,
  };
}

function consentRows(o: MockOpts) {
  return [
    ...(o.unsubscribed ?? []).map((channel) => ({
      channel,
      state: 'unsubscribed',
    })),
    // A withdrawn marketing consent on another state must not stop a service notice.
    { channel: 'sms', state: 'withdrawn' },
  ];
}

function prismaMock(o: MockOpts) {
  const ticket = ticketRow(o);
  const customer = customerRow(o);
  const consents = consentRows(o);
  return {
    alterationTicket: {
      findFirst: jest.fn(async (..._a: any[]) => ticket),
      updateMany: jest.fn(async (..._a: any[]) => ({ count: 1 })),
    },
    business: {
      findUnique: jest.fn(async (..._a: any[]) => ({
        name: 'Fit Tailors',
        settings: o.settings ?? {},
        status: 'active',
      })),
    },
    customer: { findFirst: jest.fn(async (..._a: any[]) => customer) },
    customerConsent: {
      findMany: jest.fn(async ({ where }: any) =>
        consents
          .filter((c) => c.state === where.state)
          .map((c) => ({ channel: c.channel })),
      ),
    },
  };
}

function mailMock(o: MockOpts) {
  return {
    sendGuestNotice: jest.fn(async (..._a: any[]) => {
      if (o.mailThrows) throw new Error('smtp down');
      return { suppressed: o.suppressed ?? false };
    }),
  };
}

function channelsMock(o: MockOpts) {
  return {
    sendWhatsapp: jest.fn(async (..._a: any[]) =>
      typeof o.whatsapp === 'function' ? o.whatsapp() : (o.whatsapp ?? 'off'),
    ),
  };
}

function makeMocks(o: MockOpts = {}) {
  const prisma = prismaMock(o);
  const notifications = { queueSms: jest.fn(async (..._a: any[]) => ({})) };
  const mail = mailMock(o);
  const channels = channelsMock(o);
  const registry = { register: jest.fn() };
  const service = new AlterationNotifierService(
    prisma as any,
    notifications as any,
    mail as any,
    o.channels === false ? undefined : (channels as any),
    registry as any,
  );
  service.env = o.env ?? {};
  return { service, prisma, notifications, mail, channels, registry };
}

const savedResult = (m: ReturnType<typeof makeMocks>) =>
  m.prisma.alterationTicket.updateMany.mock.calls[0]?.[0];

describe('notifyReady: consent and who', () => {
  it('declined when the customer didn’t ask to be told', async () => {
    const m = makeMocks({ ticket: { notifyCustomer: false }, env: SMS_ON });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('declined');
    expect(m.notifications.queueSms).not.toHaveBeenCalled();
    expect(m.mail.sendGuestNotice).not.toHaveBeenCalled();
  });

  it.each([
    ['erased', { erasedAt: new Date(), status: 'erased' }],
    ['merged', { status: 'merged' }],
  ])('no-customer for an %s customer', async (_l, c) => {
    const m = makeMocks({ customer: c, env: SMS_ON });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('no-customer');
    expect(m.notifications.queueSms).not.toHaveBeenCalled();
    expect(m.mail.sendGuestNotice).not.toHaveBeenCalled();
    expect(m.channels.sendWhatsapp).not.toHaveBeenCalled();
  });

  it('no-customer when the ticket has none', async () => {
    const m = makeMocks({ ticket: { customerId: null }, env: SMS_ON });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('no-customer');
  });

  it('reads ticket, customer and consents scoped by businessId', async () => {
    const m = makeMocks({ env: SMS_ON });
    await m.service.notifyReady(BIZ, 't-1');
    expect(m.prisma.alterationTicket.findFirst.mock.calls[0][0].where).toEqual({
      id: 't-1',
      businessId: BIZ,
    });
    expect(m.prisma.customer.findFirst.mock.calls[0][0].where).toEqual({
      id: 'c-1',
      businessId: BIZ,
    });
    expect(
      m.prisma.customerConsent.findMany.mock.calls[0][0].where,
    ).toMatchObject({
      businessId: BIZ,
      customerId: 'c-1',
      state: 'unsubscribed',
    });
  });

  it('an sms unsubscribe stops the SMS (email still goes)', async () => {
    const m = makeMocks({ unsubscribed: ['sms'], env: SMS_ON });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('email');
    expect(m.notifications.queueSms).not.toHaveBeenCalled();
  });

  it('opted-out when every channel the customer has is unsubscribed', async () => {
    const m = makeMocks({
      unsubscribed: ['sms', 'whatsapp', 'email'],
      env: SMS_ON,
    });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('opted-out');
    expect(m.mail.sendGuestNotice).not.toHaveBeenCalled();
    expect(m.notifications.queueSms).not.toHaveBeenCalled();
  });

  it('a withdrawn (not unsubscribed) consent does not stop the service notice', async () => {
    const m = makeMocks({ customer: { email: null }, env: SMS_ON });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('sms');
  });
});

describe('notifyReady: SMS', () => {
  it.each([
    ['flag off', { SMS_DLT_TEMPLATE_ALTERATION_READY: '1107' }],
    ['no template id', { ALTERATION_SMS_ENABLE: 'on' }],
    ['nothing set', {}],
  ])('no SMS with %s', async (_l, env) => {
    const m = makeMocks({ env, customer: { email: null } });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('off');
    expect(m.notifications.queueSms).not.toHaveBeenCalled();
  });

  it('queues the alteration_ready template with ids only in refs', async () => {
    const m = makeMocks({ env: SMS_ON, customer: { email: null } });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('sms');
    expect(m.notifications.queueSms).toHaveBeenCalledTimes(1);
    const [biz, p] = m.notifications.queueSms.mock.calls[0];
    expect(biz).toBe(BIZ);
    expect(p.template).toBe('alteration_ready');
    expect(p.refs).toEqual({ ticketId: 't-1' });
    expect(JSON.stringify(p.refs)).not.toContain('9876543210');
    expect(p.dltTemplateId).toBe('1107000000000000001');
    // The decrypted number goes to NotificationService (which masks it in the log).
    expect(p.recipient).toBe(PHONE);
    expect(p.logBody).toBe(
      ALTERATION_NOTICE_COPY.en.sms('Fit Tailors', 'ALT-0042'),
    );
  });
});

describe('notifyReady: WhatsApp', () => {
  it('goes first; when sent, no SMS on top', async () => {
    const m = makeMocks({
      env: SMS_ON,
      whatsapp: 'sent',
      customer: { email: null },
    });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('whatsapp');
    expect(m.channels.sendWhatsapp).toHaveBeenCalledWith('alteration_ready', {
      phone: PHONE,
      locale: 'en',
      params: { business: 'Fit Tailors', ticketNumber: 'ALT-0042' },
      prefs: null,
    });
    expect(m.notifications.queueSms).not.toHaveBeenCalled();
  });

  it('falls back to SMS when WhatsApp is off', async () => {
    const m = makeMocks({
      env: SMS_ON,
      whatsapp: 'off',
      customer: { email: null },
    });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('sms');
  });

  it('a whatsapp unsubscribe skips WhatsApp', async () => {
    const m = makeMocks({
      env: SMS_ON,
      whatsapp: 'sent',
      unsubscribed: ['whatsapp'],
      customer: { email: null },
    });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('sms');
    expect(m.channels.sendWhatsapp).not.toHaveBeenCalled();
  });
});

describe('notifyReady: email and language', () => {
  it('sends in the ticket’s locale when the business offers it (Hindi)', async () => {
    const m = makeMocks({ ticket: { locale: 'hi' }, settings: OFFERS_HI });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('email');
    const [to, copy, lang, opts] = m.mail.sendGuestNotice.mock.calls[0];
    expect(to).toBe(EMAIL);
    expect(lang).toBe('hi');
    expect(copy.subject).toBe(
      ALTERATION_NOTICE_COPY.hi.email('Fit Tailors', 'ALT-0042').subject,
    );
    expect(copy.subject).toContain('तैयार');
    expect(opts).toMatchObject({
      fromName: 'Fit Tailors',
      footerNote: ALTERATION_NOTICE_COPY.hi.because('Fit Tailors'),
      idempotencyKey: 'alteration-ready-t-1',
    });
  });

  it('falls back to the business default guest language with no ticket locale', async () => {
    const m = makeMocks({
      settings: {
        storefront: { languages: { offered: ['en', 'mr'], default: 'mr' } },
      },
    });
    await m.service.notifyReady(BIZ, 't-1');
    expect(m.mail.sendGuestNotice.mock.calls[0][2]).toBe('mr');
  });

  it('a locale the business does not offer falls back to English', async () => {
    const m = makeMocks({ ticket: { locale: 'hi' }, settings: {} });
    await m.service.notifyReady(BIZ, 't-1');
    expect(m.mail.sendGuestNotice.mock.calls[0][2]).toBe('en');
    expect(m.mail.sendGuestNotice.mock.calls[0][1].subject).toBe(
      'Your alteration ALT-0042 is ready',
    );
  });

  it('records a suppressed email as such', async () => {
    const m = makeMocks({ suppressed: true });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('email-suppressed');
  });

  it('joins channels with + and stores the result scoped by business', async () => {
    const m = makeMocks({ env: SMS_ON });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('sms+email');
    const call = savedResult(m);
    expect(call.where).toEqual({ id: 't-1', businessId: BIZ });
    expect(call.data.notifyResult).toBe('sms+email');
    expect(call.data.notifiedAt).toBeInstanceOf(Date);
    // The stored result never holds a number or an address.
    expect(JSON.stringify(call.data)).not.toMatch(/9876543210|@/);
  });

  it('no-contact when the customer has neither phone nor email', async () => {
    const m = makeMocks({
      env: SMS_ON,
      customer: { phone: null, email: null },
    });
    expect(await m.service.notifyReady(BIZ, 't-1')).toBe('no-contact');
  });
});

describe('notifyReady: never throws', () => {
  it('a throwing channel gives failed, still stored', async () => {
    const m = makeMocks({ mailThrows: true });
    await expect(m.service.notifyReady(BIZ, 't-1')).resolves.toBe('failed');
    expect(savedResult(m).data.notifyResult).toBe('failed');
  });

  it('a throwing WhatsApp send falls through to SMS and email', async () => {
    const m = makeMocks({
      env: SMS_ON,
      whatsapp: async () => {
        throw new Error('meta down');
      },
    });
    await expect(m.service.notifyReady(BIZ, 't-1')).resolves.toBe('sms+email');
  });

  it('an SMS queued and then a failing email still records the SMS', async () => {
    const m = makeMocks({ env: SMS_ON, mailThrows: true });
    await expect(m.service.notifyReady(BIZ, 't-1')).resolves.toBe('sms');
  });

  it('a failed result write is swallowed', async () => {
    const m = makeMocks({ env: SMS_ON });
    m.prisma.alterationTicket.updateMany.mockRejectedValueOnce(new Error('db'));
    await expect(m.service.notifyReady(BIZ, 't-1')).resolves.toBe('sms+email');
  });
});

describe('composeSms (send time)', () => {
  const job = (refs: Record<string, string> = { ticketId: 't-1' }) =>
    ({
      businessId: BIZ,
      notificationLogId: 'n-1',
      template: 'alteration_ready',
      refs,
    }) as any;

  it('is registered for alteration_ready', () => {
    const m = makeMocks();
    expect(m.registry.register).toHaveBeenCalledWith(
      ['alteration_ready'],
      expect.any(Function),
    );
  });

  it('rebuilds the number and body from the database', async () => {
    const m = makeMocks({
      env: SMS_ON,
      ticket: { locale: 'hi' },
      settings: OFFERS_HI,
    });
    expect(await m.service.composeSms(job())).toEqual({
      to: PHONE,
      body: ALTERATION_NOTICE_COPY.hi.sms('Fit Tailors', 'ALT-0042'),
    });
  });

  it('skips when the flag was switched off', async () => {
    const m = makeMocks({ env: {} });
    expect(await m.service.composeSms(job())).toEqual({ skip: 'off' });
    expect(m.prisma.alterationTicket.findFirst).not.toHaveBeenCalled();
  });

  it('skips when the ticket is no longer ready', async () => {
    const m = makeMocks({ env: SMS_ON, ticket: { status: 'in_progress' } });
    expect(await m.service.composeSms(job())).toEqual({ skip: 'not-ready' });
  });

  it('skips when the customer opted out of SMS meanwhile', async () => {
    const m = makeMocks({ env: SMS_ON, unsubscribed: ['sms'] });
    expect(await m.service.composeSms(job())).toEqual({ skip: 'prefs' });
  });

  it('skips a job without a ticket id or a customer without a phone', async () => {
    const m = makeMocks({ env: SMS_ON, customer: { phone: null } });
    expect(await m.service.composeSms(job({}))).toEqual({ skip: 'bad-job' });
    expect(await m.service.composeSms(job())).toEqual({ skip: 'no-phone' });
  });
});

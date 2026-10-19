/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- jest mocks and fake-db rows are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/mail/mail.service', () => ({
  MailService: class MailService {},
}));
jest.mock('src/modules/payment/payment.service', () => ({
  PaymentService: class PaymentService {},
}));
const membership = jest.fn();
jest.mock('src/lib/common/utils/business-membership.util', () => ({
  resolveBusinessMembership: (...a: unknown[]) => membership(...a),
}));

import {
  DailySummarySenderService,
  RetryableSendError,
  type DailySummaryJobData,
} from './daily-summary-sender.service';
import {
  buildDailySummary,
  type DailySummaryFigures,
} from './daily-summary.builder';
import type { SummaryBusiness } from './daily-summary-data.service';

/**
 * WA-06: the send. The hard rule first: money figures go to MANAGER+ and
 * ACCOUNTANT only, re-checked at send time; a demoted or removed member is
 * skipped and nothing is sent.
 */

const figures: DailySummaryFigures = {
  businessName: 'Apla Adda',
  day: '2026-10-11',
  currency: 'INR',
  sections: ['sales', 'orders', 'top_items', 'payments', 'cash', 'low_stock'],
  closedDay: false,
  inventoryAvailable: false,
  sales: {
    netSales: 48250,
    bills: 132,
    refunds: 0,
    averageBill: 365.53,
    otherCurrencyRows: 0,
  },
  lastWeek: null,
  orders: { placed: 132, cancelled: 3 },
  apps: { netSales: 0, bills: 0 },
  topItems: [],
  payments: [{ method: 'upi', net: 48250 }],
  cash: null,
  lowStock: { names: [], total: 0 },
};
const message = buildDailySummary(figures, 'restaurant/apla-adda/dashboard');

const business: SummaryBusiness = {
  id: 'biz-1',
  name: 'Apla Adda',
  slug: 'apla-adda',
  type: 'restaurant',
  timeZone: 'Asia/Kolkata',
  currency: 'INR',
  settings: {
    notifications: { dailySummary: { enabled: true, sendAt: '09:00' } },
  },
  enabledFeatures: [],
  tier: 'STARTER',
};

function setup(
  opts: {
    recipient?: Record<string, unknown>;
    delivery?: Record<string, unknown>;
    send?: Record<string, unknown>;
    whatsappEnabled?: boolean;
    languages?: Record<string, string>;
    businessSettings?: Record<string, unknown>;
  } = {},
) {
  const recipient = {
    id: 'rec-1',
    restaurantId: 'biz-1',
    userId: 'user-1',
    channel: 'whatsapp',
    addressEnc: '+919876543210',
    status: 'active',
    ...opts.recipient,
  };
  const delivery = {
    id: 'del-1',
    restaurantId: 'biz-1',
    status: 'queued',
    channel: recipient.channel,
    recipient,
    ...opts.delivery,
  };
  const prisma = {
    dailySummaryDelivery: {
      findFirst: jest.fn().mockResolvedValue(delivery),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      createMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue({}),
    },
    notificationRecipient: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ email: 'ravi@example.com' }),
      // i18n PR 5: each recipient's language (`opts.languages`: userId → tag).
      findMany: jest.fn(({ where }: any) =>
        Promise.resolve(
          (where.id.in as string[]).map((id) => ({
            id,
            preferences: opts.languages?.[id]
              ? { language: opts.languages[id] }
              : {},
          })),
        ),
      ),
    },
    restaurant: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ settings: opts.businessSettings ?? {} }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    pushSubscriptionBusiness: { count: jest.fn().mockResolvedValue(0) },
    notificationLog: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const whatsapp = {
    name: 'fake',
    enabled: opts.whatsappEnabled ?? true,
    sendTemplate: jest
      .fn()
      .mockResolvedValue(opts.send ?? { ok: true, messageId: 'wamid.1' }),
    sendText: jest.fn(),
  };
  const mail = {
    sendDailySummary: jest.fn().mockResolvedValue({ success: true }),
  };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const events = { emit: jest.fn() };
  const data = {
    figures: jest.fn().mockResolvedValue(figures),
    isDayRolledUp: jest.fn().mockResolvedValue(true),
  };
  const service = new DailySummarySenderService(
    prisma as never,
    data as never,
    whatsapp as never,
    mail as never,
    queue as never,
    events as never,
  );
  return { service, prisma, whatsapp, mail, queue, data, events };
}

const job: DailySummaryJobData = {
  deliveryId: 'del-1',
  restaurantId: 'biz-1',
  businessName: 'Apla Adda',
  whatsappAllowed: true,
  message,
};

beforeEach(() => membership.mockReset());

describe('DailySummarySenderService.deliver (role re-check at send)', () => {
  it('sends on WhatsApp to a manager and records the message id', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, whatsapp, prisma, mail } = setup();
    await expect(service.deliver(job)).resolves.toEqual({
      status: 'sent',
      channel: 'whatsapp',
      fallback: null,
    });
    expect(whatsapp.sendTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '+919876543210',
        template: 'daily_summary_v1',
        bodyParams: message.params,
        buttons: [
          { index: 0, subType: 'url', text: 'restaurant/apla-adda/dashboard' },
        ],
      }),
    );
    expect(prisma.dailySummaryDelivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'del-1', restaurantId: 'biz-1', status: 'queued' },
        data: expect.objectContaining({
          status: 'sent',
          providerMessageId: 'wamid.1',
        }),
      }),
    );
    expect(mail.sendDailySummary).not.toHaveBeenCalled();
  });

  it('skips a manager demoted to STAFF since it was queued: nothing is sent', async () => {
    membership.mockResolvedValue({ role: 'staff' });
    const { service, whatsapp, mail, prisma } = setup();
    await expect(service.deliver(job)).resolves.toEqual({
      status: 'skipped',
      reason: 'role',
    });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    expect(mail.sendDailySummary).not.toHaveBeenCalled();
    expect(prisma.dailySummaryDelivery.updateMany).toHaveBeenCalledWith({
      where: { id: 'del-1', restaurantId: 'biz-1', status: 'queued' },
      data: { status: 'skipped', error: 'role' },
    });
    // Demoted, not gone: the entry stays, so a promotion picks it up again.
    expect(prisma.notificationRecipient.updateMany).not.toHaveBeenCalled();
  });

  it('stops the entry of a member who left (or was banned): nothing is sent', async () => {
    membership.mockResolvedValue(null);
    const { service, whatsapp, mail, prisma } = setup();
    await expect(service.deliver(job)).resolves.toEqual({
      status: 'skipped',
      reason: 'role',
    });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    expect(mail.sendDailySummary).not.toHaveBeenCalled();
    expect(prisma.notificationRecipient.updateMany).toHaveBeenCalledWith({
      where: { id: 'rec-1', restaurantId: 'biz-1', status: 'active' },
      data: expect.objectContaining({ status: 'stopped', stoppedVia: 'left' }),
    });
  });

  it('sends to the accountant (D-WA-3)', async () => {
    membership.mockResolvedValue({ role: 'accountant' });
    const { service } = setup();
    await expect(service.deliver(job)).resolves.toMatchObject({
      status: 'sent',
    });
  });

  it('skips a recipient who sent STOP after it was queued', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, whatsapp } = setup({ recipient: { status: 'stopped' } });
    await expect(service.deliver(job)).resolves.toEqual({
      status: 'skipped',
      reason: 'stopped',
    });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
  });

  it('never sends a row twice', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, whatsapp } = setup({ delivery: { status: 'sent' } });
    await service.deliver(job);
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
  });

  it('retries a transient failure while tries are left', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, mail } = setup({
      send: { ok: false, reason: 'transient', retryable: true, detail: 'x' },
    });
    await expect(
      service.deliver(job, { made: 0, max: 3 }),
    ).rejects.toBeInstanceOf(RetryableSendError);
    expect(mail.sendDailySummary).not.toHaveBeenCalled();
  });

  it('falls back to email on the last try (R8)', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, mail, prisma } = setup({
      send: { ok: false, reason: 'transient', retryable: true, detail: 'x' },
    });
    await expect(service.deliver(job, { made: 2, max: 3 })).resolves.toEqual({
      status: 'sent',
      channel: 'email',
      fallback: 'transient',
    });
    expect(mail.sendDailySummary).toHaveBeenCalledWith(
      'ravi@example.com',
      expect.objectContaining({
        businessName: 'Apla Adda',
        fallbackNote: expect.stringContaining("couldn't reach you on WhatsApp"),
      }),
      'del-1',
    );
    expect(prisma.dailySummaryDelivery.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'del-1', restaurantId: 'biz-1', status: 'queued' },
      data: expect.objectContaining({
        status: 'sent',
        channel: 'email',
        error: 'whatsapp:transient',
      }),
    });
  });

  it('falls back to email at once for the messaging limit (R1)', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service } = setup({
      send: {
        ok: false,
        reason: 'limit_reached',
        retryable: false,
        detail: 'x',
      },
    });
    await expect(
      service.deliver(job, { made: 0, max: 3 }),
    ).resolves.toMatchObject({
      channel: 'email',
      fallback: 'limit',
    });
  });

  it('sends by email when the plan no longer includes WhatsApp', async () => {
    membership.mockResolvedValue({ role: 'restaurant_owner' });
    const { service, whatsapp, mail } = setup();
    await expect(
      service.deliver({ ...job, whatsappAllowed: false }),
    ).resolves.toMatchObject({
      channel: 'email',
      fallback: 'plan',
    });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    expect(mail.sendDailySummary).toHaveBeenCalled();
  });

  it('email recipients get email', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, whatsapp, mail } = setup({
      recipient: { channel: 'email', addressEnc: 'r@x.in' },
    });
    await expect(service.deliver(job)).resolves.toMatchObject({
      channel: 'email',
      fallback: null,
    });
    expect(whatsapp.sendTemplate).not.toHaveBeenCalled();
    expect(mail.sendDailySummary).toHaveBeenCalled();
  });
});

describe('DailySummarySenderService.enqueueBusiness', () => {
  const now = new Date('2026-10-12T04:00:00Z'); // 09:30 in Kolkata

  it('writes one keyed row per recipient and skips a STAFF member at enqueue', async () => {
    membership.mockImplementation((_p: unknown, userId: string) =>
      Promise.resolve({ role: userId === 'user-staff' ? 'staff' : 'manager' }),
    );
    const { service, prisma, queue } = setup();
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
      { id: 'rec-2', userId: 'user-staff', channel: 'whatsapp' },
    ]);
    prisma.dailySummaryDelivery.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.id.in.map((id: string, i: number) => ({
          id,
          recipientId: i === 0 ? 'rec-1' : 'rec-2',
          status: i === 0 ? 'queued' : 'skipped',
        })),
      ),
    );
    const r = await service.enqueueBusiness(business, '2026-10-11', now);
    expect(r).toEqual({ queued: 1, skipped: 1, deferred: false });
    const rows = prisma.dailySummaryDelivery.createMany.mock.calls[0][0];
    expect(rows.skipDuplicates).toBe(true);
    expect(rows.data.map((d: any) => [d.dedupeKey, d.status, d.error])).toEqual(
      [
        ['ds:rec-1:2026-10-11', 'queued', null],
        ['ds:rec-2:2026-10-11', 'skipped', 'role'],
      ],
    );
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'daily-summary',
      expect.objectContaining({ whatsappAllowed: true }),
      { jobId: 'ds:rec-1:2026-10-11' },
    );
  });

  it('waits for a late rollup until sendAt + 30 min', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma, data } = setup();
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
    ]);
    data.isDayRolledUp.mockResolvedValue(false);
    const early = new Date('2026-10-12T03:45:00Z'); // 09:15 in Kolkata
    await expect(
      service.enqueueBusiness(business, '2026-10-11', early),
    ).resolves.toEqual({
      queued: 0,
      skipped: 0,
      deferred: true,
    });
    expect(prisma.dailySummaryDelivery.createMany).not.toHaveBeenCalled();
  });

  it('reads live after the grace and sends', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma, data } = setup();
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
    ]);
    prisma.dailySummaryDelivery.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.id.in.map((id: string) => ({
          id,
          recipientId: 'rec-1',
          status: 'queued',
        })),
      ),
    );
    data.isDayRolledUp.mockResolvedValue(false);
    const late = new Date('2026-10-12T04:05:00Z'); // 09:35, past 09:00 + 30 min
    await expect(
      service.enqueueBusiness(business, '2026-10-11', late),
    ).resolves.toMatchObject({
      queued: 1,
    });
  });

  it('skips every recipient on a closed weekday', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma, data, queue } = setup();
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
    ]);
    prisma.dailySummaryDelivery.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.id.in.map((id: string) => ({
          id,
          recipientId: 'rec-1',
          status: 'skipped',
        })),
      ),
    );
    data.figures.mockResolvedValue({
      ...figures,
      closedDay: true,
      sales: {
        netSales: 0,
        bills: 0,
        refunds: 0,
        averageBill: null,
        otherCurrencyRows: 0,
      },
      orders: { placed: 0, cancelled: 0 },
    });
    await service.enqueueBusiness(business, '2026-10-11', now);
    expect(
      prisma.dailySummaryDelivery.createMany.mock.calls[0][0].data[0],
    ).toMatchObject({
      status: 'skipped',
      error: 'closed_day',
    });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('does nothing while the summary is off', async () => {
    const { service, prisma } = setup();
    const off = {
      ...business,
      settings: { notifications: { dailySummary: { enabled: false } } },
    };
    await service.enqueueBusiness(off, '2026-10-11', now);
    expect(prisma.notificationRecipient.findMany).not.toHaveBeenCalled();
  });

  it('on Free, a WhatsApp recipient who also has the email copy is skipped (no double email)', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma } = setup();
    prisma.notificationRecipient.findMany.mockResolvedValueOnce([
      { id: 'rec-w', userId: 'user-1', channel: 'whatsapp' },
      { id: 'rec-e', userId: 'user-1', channel: 'email' },
    ]);
    prisma.dailySummaryDelivery.findMany.mockResolvedValue([]);
    await service.enqueueBusiness(
      { ...business, tier: 'FREE' },
      '2026-10-11',
      now,
    );
    const data = prisma.dailySummaryDelivery.createMany.mock.calls[0][0].data;
    expect(data.map((d: any) => [d.recipientId, d.status, d.error])).toEqual([
      ['rec-w', 'skipped', 'plan'],
      ['rec-e', 'queued', null],
    ]);
  });
});

describe('DailySummarySenderService: the E7 push event (NAT-02 review L3)', () => {
  const now = new Date('2026-10-12T04:00:00Z'); // 09:30 in Kolkata
  const e7 = (events: { emit: jest.Mock }) =>
    events.emit.mock.calls.filter((c) => c[0] === 'daily_summary.ready');
  const queued = (prisma: any) =>
    prisma.dailySummaryDelivery.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.id.in.map((id: string) => ({
          id,
          recipientId: 'rec-1',
          status: 'queued',
        })),
      ),
    );

  it('emits once, after the delivery rows are written', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma, events } = setup();
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
    ]);
    queued(prisma);
    await service.enqueueBusiness(business, '2026-10-11', now);
    expect(e7(events)).toEqual([
      [
        'daily_summary.ready',
        { businessId: 'biz-1', businessDay: '2026-10-11' },
      ],
    ]);
    const emitted = events.emit.mock.invocationCallOrder[0];
    expect(
      prisma.dailySummaryDelivery.createMany.mock.invocationCallOrder[0],
    ).toBeLessThan(emitted);
  });

  it('not while deferred for a late rollup', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma, data, events } = setup();
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
    ]);
    data.isDayRolledUp.mockResolvedValue(false);
    await service.enqueueBusiness(
      business,
      '2026-10-11',
      new Date('2026-10-12T03:45:00Z'),
    );
    expect(e7(events)).toHaveLength(0);
  });

  it('not on a closed day, and not while the summary is off', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const closed = setup();
    closed.prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
    ]);
    queued(closed.prisma);
    closed.data.figures.mockResolvedValue({
      ...figures,
      closedDay: true,
      sales: {
        netSales: 0,
        bills: 0,
        refunds: 0,
        averageBill: null,
        otherCurrencyRows: 0,
      },
      orders: { placed: 0, cancelled: 0 },
    });
    await closed.service.enqueueBusiness(business, '2026-10-11', now);
    expect(e7(closed.events)).toHaveLength(0);
    const off = setup();
    await off.service.enqueueBusiness(
      {
        ...business,
        settings: { notifications: { dailySummary: { enabled: false } } },
      },
      '2026-10-11',
      now,
    );
    expect(e7(off.events)).toHaveLength(0);
  });

  it('without summary recipients: emits when a device has push on, not when nothing would receive it', async () => {
    const none = setup();
    await none.service.enqueueBusiness(business, '2026-10-11', now);
    expect(e7(none.events)).toHaveLength(0);
    expect(none.data.figures).not.toHaveBeenCalled();

    const push = setup();
    push.prisma.pushSubscriptionBusiness.count.mockResolvedValue(2);
    await push.service.enqueueBusiness(business, '2026-10-11', now);
    expect(e7(push.events)).toHaveLength(1);
    expect(push.prisma.pushSubscriptionBusiness.count).toHaveBeenCalledWith({
      where: { restaurantId: 'biz-1', enabled: true },
    });
  });

  it('without summary recipients: not again once the day’s push went (no re-render either)', async () => {
    const { service, prisma, data, events } = setup();
    prisma.pushSubscriptionBusiness.count.mockResolvedValue(2);
    prisma.notificationLog.findFirst.mockResolvedValue({ id: 'log-1' });
    await service.enqueueBusiness(business, '2026-10-11', now);
    expect(e7(events)).toHaveLength(0);
    expect(data.figures).not.toHaveBeenCalled();
    expect(
      prisma.notificationLog.findFirst.mock.calls[0][0].where,
    ).toMatchObject({
      restaurantId: 'biz-1',
      type: 'push',
      metadata: { path: ['dedupe'], equals: 'e7:biz-1:2026-10-11' },
    });
  });
});

describe('DailySummarySenderService in the recipient language (i18n PR 5)', () => {
  const now = new Date('2026-10-12T04:00:00Z');
  const queuedRows = (prisma: any, ids: string[]) =>
    prisma.dailySummaryDelivery.findMany.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.id.in.map((id: string, i: number) => ({
          id,
          recipientId: ids[i],
          status: 'queued',
        })),
      ),
    );
  afterEach(() => {
    delete process.env.WHATSAPP_TEMPLATE_LANGUAGES;
  });

  it('queues each recipient’s own language: choice, else the business default', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma, queue } = setup({
      languages: { 'user-hi': 'hi-IN' },
      businessSettings: { language: 'mr' },
    });
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-hi', userId: 'user-hi', channel: 'email' },
      { id: 'rec-mr', userId: 'user-none', channel: 'email' },
    ]);
    queuedRows(prisma, ['rec-hi', 'rec-mr']);
    await service.enqueueBusiness(business, '2026-10-11', now);
    const [hi, mr] = queue.add.mock.calls.map((c: any) => c[1]);
    expect(hi.message.locale).toBe('hi');
    expect(hi.message.lines[0]).toMatchObject({
      label: 'नेट बिक्री',
      value: '₹48,250',
    });
    expect(mr.message.locale).toBe('mr');
    expect(mr.message.subject).toBe(
      'Apla Adda · रवि 11 ऑक्टो: नेट विक्री ₹48,250',
    );
    // The figures were read once for both languages.
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { settings: true },
    });
  });

  it('WhatsApp falls back to the English template until Meta approves the language', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const { service, prisma, queue } = setup({ languages: { 'user-1': 'mr' } });
    prisma.notificationRecipient.findMany.mockResolvedValue([
      { id: 'rec-1', userId: 'user-1', channel: 'whatsapp' },
    ]);
    queuedRows(prisma, ['rec-1']);
    await service.enqueueBusiness(business, '2026-10-11', now);
    const data = queue.add.mock.calls[0][1];
    expect(data.message.locale).toBe('mr');
    expect(data.whatsappMessage.locale).toBe('en');
  });

  it('sends the approved Marathi template with Marathi values', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    process.env.WHATSAPP_TEMPLATE_LANGUAGES = 'en,mr';
    const mrMessage = buildDailySummary(
      figures,
      'restaurant/apla-adda/dashboard',
      'mr',
    );
    const { service, whatsapp } = setup();
    await service.deliver({ ...job, message: mrMessage });
    const call = whatsapp.sendTemplate.mock.calls[0][0];
    expect(call.template).toBe('daily_summary_v1');
    expect(call.language).toBe('mr');
    expect(call.bodyParams[2]).toBe('₹48,250');
    expect(call.bodyParams[5]).toBe('UPI ₹48,250');
  });

  it('the English template when the job carries an English WhatsApp copy', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const hiMessage = buildDailySummary(
      figures,
      'restaurant/apla-adda/dashboard',
      'hi',
    );
    const { service, whatsapp } = setup();
    await service.deliver({
      ...job,
      message: hiMessage,
      whatsappMessage: message,
    });
    const call = whatsapp.sendTemplate.mock.calls[0][0];
    expect(call.language).toBe('en');
    expect(call.bodyParams).toEqual(message.params);
  });

  it('the email fallback note is in the recipient’s language', async () => {
    membership.mockResolvedValue({ role: 'manager' });
    const hiMessage = buildDailySummary(
      figures,
      'restaurant/apla-adda/dashboard',
      'hi',
    );
    const { service, mail } = setup({ whatsappEnabled: false });
    await service.deliver({ ...job, message: hiMessage });
    const data = mail.sendDailySummary.mock.calls[0][1];
    expect(data.lang).toBe('hi');
    expect(data.fallbackNote).toBe(
      'आज हम आप तक WhatsApp पर नहीं पहुँच सके, इसलिए यह ईमेल से आया।',
    );
  });
});

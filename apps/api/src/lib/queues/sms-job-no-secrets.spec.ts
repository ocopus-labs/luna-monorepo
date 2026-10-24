/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async Prisma/queue fakes are untyped */
import { Logger } from '@nestjs/common';
import { NotificationService } from 'src/modules/notification/notification.service';
import { OrderNotificationListener } from 'src/modules/notification/order-notification.listener';
import { SmsComposerRegistry } from 'src/modules/notification/sms-job';
import { GuestChannelsService } from 'src/modules/guest-notify/guest-channels.service';
import { hashRiderToken } from 'src/modules/delivery/delivery-tracking-rules';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { sealContact } from 'src/lib/crypto';
import { SmsProcessor } from './sms.processor';

/**
 * CX follow-up: the SMS queue's job data is ids and a template key. The
 * tracker / booking / rider link (a bearer credential), the guest's number
 * and the words never reach Redis; the worker rebuilds them at send time.
 * Each case runs the real producer → the job as BullMQ would store it → the
 * real worker with the real composers, and checks the stored job and the
 * text actually handed to the provider.
 */

const ENC_KEY = '0123456789abcdef'.repeat(4);
const PHONE = '+919876543210';
const ORDER_TOKEN = 'order-track-token-0001';
const BOOKING_TOKEN = 'booking-track-token-0002';
const RIDER_TOKEN = 'rider-bearer-token-0003';

const saved = { ...process.env };
beforeEach(() => {
  process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
  process.env.GUEST_ORIGIN = 'https://guest.example.in';
  jest.spyOn(Logger.prototype, 'log').mockImplementation();
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env = { ...saved };
});

/** Everything that must never be in a stored job. */
function expectNoSecrets(job: unknown) {
  const raw = JSON.stringify(job);
  for (const bad of [
    ORDER_TOKEN,
    BOOKING_TOKEN,
    RIDER_TOKEN,
    'https://',
    '/track/',
    '/b/',
    '/r/',
    '9876543210',
  ]) {
    expect(raw).not.toContain(bad);
  }
  expect(Object.keys(job as object).sort()).toEqual(
    expect.arrayContaining([
      'notificationLogId',
      'businessId',
      'refs',
      'restaurantId',
      'template',
    ]),
  );
  expect(job).not.toHaveProperty('to');
  expect(job).not.toHaveProperty('body');
}

function harness(prismaExtra: Record<string, unknown>) {
  const added: { name: string; data: any }[] = [];
  const smsQueue = {
    add: jest.fn(async (name: string, data: unknown) => {
      // What Redis keeps: the JSON of the job data.
      added.push({ name, data: JSON.parse(JSON.stringify(data)) });
    }),
  };
  const prisma: any = {
    notificationLog: {
      create: jest.fn(async ({ data }: any) => ({ id: 'log-1', ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    business: {
      findUnique: jest.fn(async () => ({
        name: 'Apla Adda',
        settings: {},
        status: 'active',
        timezone: 'Asia/Kolkata',
      })),
    },
    ...prismaExtra,
  };
  const registry = new SmsComposerRegistry();
  const notifications = new NotificationService(
    prisma,
    smsQueue as never,
    {} as never,
    {} as never,
  );
  const listener = new OrderNotificationListener(
    notifications,
    prisma,
    registry,
  );
  const channels = new GuestChannelsService(prisma, notifications, registry);
  channels.env = {
    RIDER_SMS_ENABLE: 'on',
    SMS_DLT_TEMPLATE_RIDER_LINK: '1107000000000000001',
    BOOKING_SMS_ENABLE: 'on',
    SMS_DLT_TEMPLATE_BOOKING_CONFIRMED: '1107000000000000002',
  };
  const send = jest.fn(async (_m: { to: string; body: string }) => ({
    success: true,
    providerMessageId: 'SM1',
  }));
  const worker = new SmsProcessor({ send } as never, prisma, registry);
  const run = (i = 0) =>
    worker.process({ id: `job-${i}`, data: added[i].data } as never);
  return { added, prisma, listener, channels, send, run };
}

describe('SMS job data carries no link, number or words', () => {
  it('order status: ids + status only; the worker rebuilds the tracker link', async () => {
    const order = {
      orderNumber: 'A123',
      orderChannel: 'online',
      orderType: 'delivery',
      customerInfo: sealContact({
        name: 'Asha',
        phone: PHONE,
        trackingToken: ORDER_TOKEN,
      }),
    };
    const h = harness({
      order: { findFirst: jest.fn(async () => order) },
      endCustomer: { findUnique: jest.fn(async () => null) },
    });
    await h.listener.handleStatusChanged(
      new OrderStatusChangedEvent('biz-1', 'ord-1', 'ready', 'serving', order),
    );
    expect(h.added).toHaveLength(1);
    expectNoSecrets(h.added[0].data);
    expect(h.added[0].data).toEqual({
      // FND-2: both tenant keys for one release
      businessId: 'biz-1',
      restaurantId: 'biz-1',
      notificationLogId: 'log-1',
      template: 'order_status',
      refs: { orderId: 'ord-1', status: 'serving' },
    });
    // The history row: masked number, no link.
    const log = h.prisma.notificationLog.create.mock.calls[0][0].data;
    expect(log.recipient).not.toContain('98765');
    expect(log.body).not.toContain(ORDER_TOKEN);

    await h.run();
    expect(h.send).toHaveBeenCalledWith({
      to: PHONE,
      body: expect.stringContaining(
        `https://guest.example.in/track/${ORDER_TOKEN}`,
      ),
    });
  });

  it('booking (BOOKING_SMS_ENABLE): booking id only; the worker rebuilds the booking link', async () => {
    const h = harness({
      reservation: {
        findFirst: jest.fn(async () => ({
          trackingToken: BOOKING_TOKEN,
          endCustomerId: 'ec-1',
          locale: 'en',
          startsAt: new Date('2026-10-24T14:30:00Z'),
          cancelledBy: null,
          spamAt: null,
        })),
      },
      endCustomer: {
        findUnique: jest.fn(async () => ({
          phoneNumber: PHONE,
          phoneNumberVerified: true,
          deletionRequestedAt: null,
          notifyPrefs: {},
        })),
      },
    });
    await expect(
      h.channels.sendBookingSms('booking_confirmed', {
        businessId: 'biz-1',
        reservationId: 'res-1',
        businessName: 'Apla Adda',
        phone: PHONE,
        when: 'Fri 24 Oct, 8:00 pm',
        url: `https://guest.example.in/b/${BOOKING_TOKEN}`,
        locale: 'en',
        prefs: null,
      }),
    ).resolves.toBe('sent');
    expectNoSecrets(h.added[0].data);
    expect(h.added[0].data).toEqual({
      // FND-2: both tenant keys for one release
      businessId: 'biz-1',
      restaurantId: 'biz-1',
      notificationLogId: 'log-1',
      template: 'booking_confirmed',
      refs: { reservationId: 'res-1' },
      dltTemplateId: '1107000000000000002',
    });

    await h.run();
    expect(h.prisma.reservation.findFirst.mock.calls[0][0].where).toEqual({
      id: 'res-1',
      businessId: 'biz-1',
      source: 'online',
    });
    expect(h.send).toHaveBeenCalledWith({
      to: PHONE,
      body: expect.stringContaining(
        `https://guest.example.in/b/${BOOKING_TOKEN}`,
      ),
    });
  });

  it('rider link (RIDER_SMS_ENABLE): delivery id + the token sealed; the worker rebuilds the link', async () => {
    const delivery: any = {
      riderToken: hashRiderToken(RIDER_TOKEN),
      riderTokenExpiresAt: new Date(Date.now() + 3_600_000),
      driver: { phone: PHONE },
      business: {
        name: 'Apla Adda',
        status: 'active',
        settings: {
          ordering: { onlineOrdering: { delivery: { riderSms: true } } },
        },
      },
    };
    const h = harness({
      delivery: { findFirst: jest.fn(async () => delivery) },
    });
    await expect(
      h.channels.sendRiderLink('biz-1', 'd-1', RIDER_TOKEN),
    ).resolves.toBe('sent');
    expectNoSecrets(h.added[0].data);
    expect(h.added[0].data).toMatchObject({
      template: 'rider_link',
      refs: { deliveryId: 'd-1' },
      sealedSecret: expect.stringMatching(/^v1:/),
    });

    await h.run();
    expect(h.send).toHaveBeenCalledWith({
      to: PHONE,
      body: expect.stringContaining(
        `https://guest.example.in/r/${RIDER_TOKEN}`,
      ),
    });
  });

  it('a rider link rotated after queueing is not sent (the row is marked skipped)', async () => {
    const delivery: any = {
      riderToken: hashRiderToken(RIDER_TOKEN),
      riderTokenExpiresAt: new Date(Date.now() + 3_600_000),
      driver: { phone: PHONE },
      business: {
        name: 'Apla Adda',
        status: 'active',
        settings: {
          ordering: { onlineOrdering: { delivery: { riderSms: true } } },
        },
      },
    };
    const h = harness({
      delivery: { findFirst: jest.fn(async () => delivery) },
    });
    await h.channels.sendRiderLink('biz-1', 'd-1', RIDER_TOKEN);
    delivery.riderToken = hashRiderToken('a-newer-token');
    await h.run();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.prisma.notificationLog.updateMany).toHaveBeenCalledWith({
      where: { id: 'log-1', businessId: 'biz-1' },
      data: { status: 'skipped', error: 'rotated' },
    });
  });

  it('without a field key the rider token is never queued readable', async () => {
    delete process.env.FIELD_ENCRYPTION_KEY;
    const h = harness({
      delivery: {
        findFirst: jest.fn(async () => ({
          riderToken: hashRiderToken(RIDER_TOKEN),
          riderTokenExpiresAt: new Date(Date.now() + 3_600_000),
          driver: { phone: PHONE },
          business: {
            name: 'Apla Adda',
            status: 'active',
            settings: {
              ordering: { onlineOrdering: { delivery: { riderSms: true } } },
            },
          },
        })),
      },
    });
    await expect(
      h.channels.sendRiderLink('biz-1', 'd-1', RIDER_TOKEN),
    ).resolves.toBe('failed');
    expect(h.added).toHaveLength(0);
  });

  it('a job queued before this change (to + body) still sends', async () => {
    const h = harness({});
    h.added.push({
      name: 'send-sms',
      // wire names: a stored job keeps its old payload keys
      data: {
        restaurantId: 'biz-1',
        to: PHONE,
        body: 'legacy text',
        notificationLogId: 'log-0',
      },
    });
    await h.run();
    expect(h.send).toHaveBeenCalledWith({ to: PHONE, body: 'legacy text' });
  });

  it('FND-2: a template job queued before the deploy (restaurantId only) still sends', async () => {
    const order = {
      orderNumber: 'A123',
      orderChannel: 'online',
      orderType: 'delivery',
      customerInfo: sealContact({
        name: 'Asha',
        phone: PHONE,
        trackingToken: ORDER_TOKEN,
      }),
    };
    const h = harness({
      order: { findFirst: jest.fn(async () => order) },
      endCustomer: { findUnique: jest.fn(async () => null) },
    });
    h.added.push({
      name: 'send-sms',
      data: {
        restaurantId: 'biz-1',
        notificationLogId: 'log-0',
        template: 'order_status',
        refs: { orderId: 'ord-1', status: 'serving' },
      },
    });
    await h.run();
    expect(h.prisma.order.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ businessId: 'biz-1' }),
      }),
    );
    expect(h.prisma.notificationLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'log-0', businessId: 'biz-1' },
      }),
    );
  });

  it('a job with neither tenant key is dropped', async () => {
    const h = harness({});
    h.added.push({
      name: 'send-sms',
      data: { notificationLogId: 'log-0', to: PHONE, body: 'x' },
    });
    await h.run();
    expect(h.send).not.toHaveBeenCalled();
    expect(h.prisma.notificationLog.updateMany).not.toHaveBeenCalled();
  });

  it('a template with no composer throws so BullMQ retries it', async () => {
    const registry = new SmsComposerRegistry();
    await expect(
      registry.compose({
        businessId: 'b',
        notificationLogId: 'l',
        template: 'order_status',
        refs: {},
      }),
    ).rejects.toThrow(/No SMS composer/);
  });
});

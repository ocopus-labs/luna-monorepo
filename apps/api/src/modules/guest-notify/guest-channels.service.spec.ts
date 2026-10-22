/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/notification', () => ({
  NotificationService: class NotificationService {},
}));
const sendTemplate = jest.fn(async (..._a: any[]) => ({ ok: true }));
const createWhatsappProvider = jest.fn((..._a: any[]) => ({
  enabled: true,
  sendTemplate,
}));
jest.mock('src/lib/whatsapp', () => ({
  ...jest.requireActual('src/lib/whatsapp'),
  createWhatsappProvider: () => createWhatsappProvider(),
}));

import { GuestChannelsService } from './guest-channels.service';

/**
 * CX10: the guest channels that wait on DLT / Meta approval stay off unless
 * the env flag is on AND the template id is set; off means no SMS/WhatsApp
 * call at all. The rider's history row never keeps the rider URL.
 */

const BIZ = 'biz-A';
const RIDER_URL = 'https://luna.example/rider/secret-rider-token-123';
const PHONE = '+919876543210';

function makeMocks(
  o: {
    riderSms?: boolean;
    status?: string;
    driverPhone?: string | null;
    delivery?: any;
  } = {},
) {
  const delivery =
    o.delivery !== undefined
      ? o.delivery
      : {
          driver: {
            phone: o.driverPhone === undefined ? PHONE : o.driverPhone,
          },
          restaurant: {
            name: 'Apla Adda',
            status: o.status ?? 'active',
            settings: {
              ordering: {
                onlineOrdering: { delivery: { riderSms: o.riderSms ?? true } },
              },
            },
          },
        };
  const prisma = {
    delivery: { findFirst: jest.fn(async (..._a: any[]) => delivery) },
  };
  const notifications = { sendSms: jest.fn(async (..._a: any[]) => ({})) };
  const service = new GuestChannelsService(prisma as any, notifications as any);
  return { service, prisma, notifications };
}

beforeEach(() => {
  sendTemplate.mockClear();
  createWhatsappProvider.mockClear();
});

describe('sendRiderLink (RIDER_SMS_ENABLE)', () => {
  it('flag unset → off; no read, no SMS', async () => {
    const { service, notifications, prisma } = makeMocks();
    service.env = { SMS_DLT_TEMPLATE_RIDER_LINK: '1107000000000000001' };
    await expect(service.sendRiderLink(BIZ, 'd-1', RIDER_URL)).resolves.toBe(
      'off',
    );
    expect(notifications.sendSms).not.toHaveBeenCalled();
    expect(prisma.delivery.findFirst).not.toHaveBeenCalled();
  });

  it('flag on but no template id → off', async () => {
    const { service, notifications } = makeMocks();
    service.env = { RIDER_SMS_ENABLE: 'on' };
    await expect(service.sendRiderLink(BIZ, 'd-1', RIDER_URL)).resolves.toBe(
      'off',
    );
    expect(notifications.sendSms).not.toHaveBeenCalled();
  });

  it('flag + template + setting → sent, with the DLT id and a log body without the URL', async () => {
    const { service, notifications, prisma } = makeMocks();
    service.env = {
      RIDER_SMS_ENABLE: 'on',
      SMS_DLT_TEMPLATE_RIDER_LINK: '1107000000000000001',
    };
    await expect(service.sendRiderLink(BIZ, 'd-1', RIDER_URL)).resolves.toBe(
      'sent',
    );
    expect(prisma.delivery.findFirst.mock.calls[0][0].where).toEqual({
      id: 'd-1',
      restaurantId: BIZ,
    });
    expect(notifications.sendSms).toHaveBeenCalledTimes(1);
    const [biz, phone, body, , opts] = notifications.sendSms.mock.calls[0];
    expect(biz).toBe(BIZ);
    expect(phone).toBe(PHONE);
    expect(body).toContain(RIDER_URL); // the rider gets the link
    expect(opts.dltTemplateId).toBe('1107000000000000001');
    expect(opts.logBody).not.toContain(RIDER_URL);
    expect(opts.logBody).not.toContain('secret-rider-token');
    expect(opts.logBody).toContain('[rider link]');
  });

  it("business setting delivery.riderSms false → 'setting-off'", async () => {
    const { service, notifications } = makeMocks({ riderSms: false });
    service.env = {
      RIDER_SMS_ENABLE: 'on',
      SMS_DLT_TEMPLATE_RIDER_LINK: '1107',
    };
    await expect(service.sendRiderLink(BIZ, 'd-1', RIDER_URL)).resolves.toBe(
      'setting-off',
    );
    expect(notifications.sendSms).not.toHaveBeenCalled();
  });

  it('no driver phone → no-phone; suspended business / other tenant → not-found', async () => {
    const env = { RIDER_SMS_ENABLE: 'on', SMS_DLT_TEMPLATE_RIDER_LINK: '1107' };
    const a = makeMocks({ driverPhone: null });
    a.service.env = env;
    await expect(a.service.sendRiderLink(BIZ, 'd-1', RIDER_URL)).resolves.toBe(
      'no-phone',
    );
    const b = makeMocks({ status: 'suspended' });
    b.service.env = env;
    await expect(b.service.sendRiderLink(BIZ, 'd-1', RIDER_URL)).resolves.toBe(
      'not-found',
    );
    const c = makeMocks({ delivery: null });
    c.service.env = env;
    await expect(c.service.sendRiderLink(BIZ, 'd-1', RIDER_URL)).resolves.toBe(
      'not-found',
    );
    for (const m of [a, b, c])
      expect(m.notifications.sendSms).not.toHaveBeenCalled();
  });
});

describe('sendBookingSms (BOOKING_SMS_ENABLE)', () => {
  const BOOKING_URL = 'https://luna.example/b/booking-secret-9';
  const p = (over: any = {}) => ({
    businessId: BIZ,
    businessName: 'Apla Adda',
    phone: PHONE,
    when: 'Fri 24 Oct, 8:00 pm',
    url: BOOKING_URL,
    locale: 'en' as const,
    prefs: null,
    ...over,
  });

  it('flag unset → off', async () => {
    const { service, notifications } = makeMocks();
    service.env = { SMS_DLT_TEMPLATE_BOOKING_CONFIRMED: '1107' };
    await expect(
      service.sendBookingSms('booking_confirmed', p()),
    ).resolves.toBe('off');
    expect(notifications.sendSms).not.toHaveBeenCalled();
  });

  it('flag on, no template id → off', async () => {
    const { service, notifications } = makeMocks();
    service.env = {
      BOOKING_SMS_ENABLE: 'on',
      SMS_DLT_TEMPLATE_BOOKING_REQUESTED: '1107',
    };
    await expect(
      service.sendBookingSms('booking_confirmed', p()),
    ).resolves.toBe('off');
    expect(notifications.sendSms).not.toHaveBeenCalled();
  });

  it('flag + template → sent with the DLT id; log body without the booking URL', async () => {
    const { service, notifications } = makeMocks();
    service.env = {
      BOOKING_SMS_ENABLE: 'true',
      SMS_DLT_TEMPLATE_BOOKING_CONFIRMED: '1107000000000000002',
    };
    await expect(
      service.sendBookingSms('booking_confirmed', p()),
    ).resolves.toBe('sent');
    const [, phone, body, , opts] = notifications.sendSms.mock.calls[0];
    expect(phone).toBe(PHONE);
    expect(body).toContain(BOOKING_URL);
    expect(opts.dltTemplateId).toBe('1107000000000000002');
    expect(opts.logBody).not.toContain(BOOKING_URL);
  });

  it("prefs bookings.sms false → 'prefs'", async () => {
    const { service, notifications } = makeMocks();
    service.env = {
      BOOKING_SMS_ENABLE: 'on',
      SMS_DLT_TEMPLATE_BOOKING_CONFIRMED: '1107',
    };
    const prefs: any = {
      orders: {},
      bookings: { sms: false },
      reviewReplies: {},
    };
    await expect(
      service.sendBookingSms('booking_confirmed', p({ prefs })),
    ).resolves.toBe('prefs');
    expect(notifications.sendSms).not.toHaveBeenCalled();
  });

  it('a flag value other than on/1/true is off', async () => {
    const { service, notifications } = makeMocks();
    service.env = {
      BOOKING_SMS_ENABLE: 'yes',
      SMS_DLT_TEMPLATE_BOOKING_CONFIRMED: '1107',
    };
    await expect(
      service.sendBookingSms('booking_confirmed', p()),
    ).resolves.toBe('off');
    expect(notifications.sendSms).not.toHaveBeenCalled();
  });
});

describe('sendWhatsapp (WHATSAPP_GUEST_ENABLE)', () => {
  const p = (over: any = {}) => ({
    phone: PHONE,
    locale: 'hi' as const,
    params: {
      business: 'Apla Adda',
      orderNumber: '42',
      trackUrl: 'https://luna.example/track/t',
    },
    prefs: null,
    ...over,
  });

  it('flag unset → off; the provider is never built or called', async () => {
    const { service } = makeMocks();
    service.env = { WHATSAPP_TEMPLATE_GUEST_ORDER_PLACED: 'order_placed_v1' };
    await expect(service.sendWhatsapp('order_placed', p())).resolves.toBe(
      'off',
    );
    expect(createWhatsappProvider).not.toHaveBeenCalled();
    expect(sendTemplate).not.toHaveBeenCalled();
  });

  it('flag on, no template name → off', async () => {
    const { service } = makeMocks();
    service.env = { WHATSAPP_GUEST_ENABLE: 'on' };
    await expect(service.sendWhatsapp('order_placed', p())).resolves.toBe(
      'off',
    );
    expect(sendTemplate).not.toHaveBeenCalled();
  });

  it('flag + template → sent with the params in template order', async () => {
    const { service } = makeMocks();
    service.env = {
      WHATSAPP_GUEST_ENABLE: 'on',
      WHATSAPP_TEMPLATE_GUEST_ORDER_PLACED: 'order_placed_v1',
    };
    await expect(service.sendWhatsapp('order_placed', p())).resolves.toBe(
      'sent',
    );
    expect(sendTemplate).toHaveBeenCalledWith({
      to: PHONE,
      template: 'order_placed_v1',
      language: 'hi',
      bodyParams: ['Apla Adda', '42', 'https://luna.example/track/t'],
    });
  });

  it("the guest's orders.sms switch off → 'prefs' (booking keys follow bookings.sms)", async () => {
    const { service } = makeMocks();
    service.env = {
      WHATSAPP_GUEST_ENABLE: 'on',
      WHATSAPP_TEMPLATE_GUEST_ORDER_PLACED: 'op',
      WHATSAPP_TEMPLATE_GUEST_BOOKING_CONFIRMED: 'bc',
    };
    const prefs: any = {
      orders: { sms: false },
      bookings: {},
      reviewReplies: {},
    };
    await expect(
      service.sendWhatsapp('order_placed', p({ prefs })),
    ).resolves.toBe('prefs');
    expect(sendTemplate).not.toHaveBeenCalled();
    await expect(
      service.sendWhatsapp(
        'booking_confirmed',
        p({
          prefs,
          params: { business: 'A', when: 'w', partySize: '2', bookingUrl: 'u' },
        }),
      ),
    ).resolves.toBe('sent');
  });

  it('a disabled provider → off; a provider failure → failed', async () => {
    const env = {
      WHATSAPP_GUEST_ENABLE: 'on',
      WHATSAPP_TEMPLATE_GUEST_ORDER_PLACED: 'op',
    };
    createWhatsappProvider.mockReturnValueOnce({
      enabled: false,
      sendTemplate,
    });
    const a = makeMocks();
    a.service.env = env;
    await expect(a.service.sendWhatsapp('order_placed', p())).resolves.toBe(
      'off',
    );
    expect(sendTemplate).not.toHaveBeenCalled();

    sendTemplate.mockResolvedValueOnce({ ok: false, reason: 'rate' } as any);
    const b = makeMocks();
    b.service.env = env;
    await expect(b.service.sendWhatsapp('order_placed', p())).resolves.toBe(
      'failed',
    );
  });
});

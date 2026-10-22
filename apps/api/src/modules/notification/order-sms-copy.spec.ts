/* eslint-disable @typescript-eslint/no-unsafe-member-access -- jest mock call tuples are untyped */
import {
  buildMessage,
  OrderNotificationListener,
} from './order-notification.listener';
import { OTP_SMS_COPY, smsLength } from 'src/lib/i18n/sms';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import type { NotificationService } from './notification.service';

/**
 * Guest SMS in the language the guest ordered in (i18n PR 5): golden texts
 * per language and the segment counts (Devanagari is UCS-2: 70 characters
 * in one SMS, 67 per part).
 */
const LOCALES = ['en', 'hi', 'mr'] as const;
const STATUSES = [
  'active',
  'ready',
  'serving',
  'completed',
  'cancelled',
] as const;
// A realistic order number and guest-origin tracking link.
const ORDER = 'ORD-20261019-0042';
const TRACK = 'https://g.example.in/track/Xk3f9QpL2mVb7RtA';

function render(
  locale: (typeof LOCALES)[number],
  status: string,
  type = 'delivery',
) {
  return buildMessage(
    status,
    { orderNumber: ORDER, orderType: type, trackUrl: TRACK },
    locale,
  );
}

describe('order SMS in en, hi and mr', () => {
  it('golden texts', () => {
    const golden = Object.fromEntries(
      LOCALES.map((l) => [
        l,
        {
          ...Object.fromEntries(STATUSES.map((s) => [s, render(l, s)])),
          ready_pickup: render(l, 'ready', 'takeaway'),
          cancelled_reason: buildMessage(
            'cancelled',
            {
              orderNumber: ORDER,
              reason: 'Kitchen closed early',
              trackUrl: TRACK,
            },
            l,
          ),
          otp: OTP_SMS_COPY[l]('482913'),
        },
      ]),
    );
    expect(golden).toMatchSnapshot();
  });

  it.each(LOCALES)(
    '%s: every message fits in 2 SMS with the tracking link, the OTP in 1',
    (l) => {
      for (const s of STATUSES) {
        for (const type of ['delivery', 'takeaway']) {
          const text = render(l, s, type);
          if (text) expect(smsLength(text).segments).toBeLessThanOrEqual(2);
        }
      }
      expect(smsLength(OTP_SMS_COPY[l]('482913')).segments).toBe(1);
    },
  );

  it('Hindi and Marathi are UCS-2; the English OTP stays GSM-7', () => {
    expect(smsLength(render('hi', 'ready')).encoding).toBe('ucs2');
    expect(smsLength(render('mr', 'ready')).encoding).toBe('ucs2');
    expect(smsLength(OTP_SMS_COPY.en('482913'))).toEqual({
      encoding: 'gsm7',
      units: 32,
      segments: 1,
    });
  });

  it('the same statuses send (or skip) in every language', () => {
    for (const l of LOCALES) {
      expect(render(l, 'serving', 'takeaway')).toBeNull();
      expect(render(l, 'preparing')).toBeNull();
      expect(render(l, 'ready')).toContain(`#${ORDER}`);
      expect(render(l, 'ready')).toContain(TRACK);
    }
  });

  it('smsLength counts GSM-7 extension characters twice and splits at 153 / 67', () => {
    expect(smsLength('a'.repeat(160)).segments).toBe(1);
    expect(smsLength('a'.repeat(161)).segments).toBe(2);
    expect(smsLength('€'.repeat(80)).units).toBe(160);
    expect(smsLength('क'.repeat(70)).segments).toBe(1);
    expect(smsLength('क'.repeat(71)).segments).toBe(2);
    expect(smsLength('क'.repeat(134)).segments).toBe(2);
  });
});

describe('OrderNotificationListener picks the guest language', () => {
  function listenerWith(settings: unknown) {
    const sendSms = jest.fn().mockResolvedValue({ id: 'log-1' });
    const prisma = {
      restaurant: { findUnique: jest.fn().mockResolvedValue({ settings }) },
    };
    const listener = new OrderNotificationListener(
      { queueSms: sendSms } as unknown as NotificationService,
      prisma as never,
    );
    return { listener, sendSms, prisma };
  }
  const offered = {
    storefront: { languages: { offered: ['en', 'hi', 'mr'], default: 'hi' } },
  };
  const event = (customerInfo: Record<string, unknown>) =>
    new OrderStatusChangedEvent('biz-1', 'ord-1', 'preparing', 'ready', {
      orderNumber: 'A123',
      orderChannel: 'online',
      orderType: 'takeaway',
      customerInfo: {
        phone: '+91 98765 43210',
        trackingToken: 'tok-1',
        ...customerInfo,
      },
    });

  it('the checkout language when the business offers it', async () => {
    const { listener, sendSms, prisma } = listenerWith(offered);
    await listener.handleStatusChanged(event({ locale: 'mr' }));
    expect(sendSms.mock.calls[0][1].logBody).toContain('पिकअपसाठी तयार');
    // Tenant-scoped read of the business only.
    expect(prisma.restaurant.findUnique).toHaveBeenCalledWith({
      where: { id: 'biz-1' },
      select: { settings: true },
    });
  });

  it('the business guest default when the order has no language', async () => {
    const { listener, sendSms } = listenerWith(offered);
    await listener.handleStatusChanged(event({}));
    expect(sendSms.mock.calls[0][1].logBody).toContain('पिकअप के लिए तैयार');
  });

  it('English when the business no longer offers that language', async () => {
    const { listener, sendSms } = listenerWith({
      storefront: { languages: { offered: ['en'], default: 'en' } },
    });
    await listener.handleStatusChanged(event({ locale: 'mr' }));
    expect(sendSms.mock.calls[0][1].logBody).toMatch(/ready for pickup/);
  });
});

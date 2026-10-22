/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/mail/mail.service', () => ({
  MailService: class MailService {},
}));

import { encryptField } from 'src/lib/crypto';
import { guestBookingUrl } from 'src/lib/common/utils/frontend-url.util';
import { GuestNotifyService } from './guest-notify.service';
import { GuestNotifyListener } from './guest-notify.listener';
import {
  bookingJobFromOutbox,
  guestNotifyJobId,
  type GuestNotifyEventJob,
} from './guest-notify-queue';
import { bookingWhen } from './guest-copy';
import {
  GuestBookingEvent,
  bookingOutboxRow,
} from 'src/lib/events/guest.events';

/**
 * CX11 booking moments through the CX10 pipeline: the outbox row and the
 * listener build the same job; the email goes to the verified account
 * address only, in the language the guest booked in, with the slot in the
 * outlet's zone; push fans out to the account's browsers without storing
 * the tracker link; the flagged SMS is only attempted through the channels
 * service (off by default); a guest's own cancel and a spam reject send
 * nothing.
 */

const ENC_KEY = '0123456789abcdef'.repeat(4);
let savedKey: string | undefined;
beforeAll(() => {
  savedKey = process.env.FIELD_ENCRYPTION_KEY;
  process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
});
afterAll(() => {
  if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
  else process.env.FIELD_ENCRYPTION_KEY = savedKey;
});

const BIZ = 'biz-A';
const RES = 'res-1';
const EC = 'ec-1';
const TOKEN = 'b'.repeat(32);
const STARTS = new Date('2026-10-24T14:30:00Z'); // 20:00 IST

function world(
  over: { booking?: any; endCustomer?: any; business?: any } = {},
) {
  const booking =
    over.booking === undefined
      ? {
          id: RES,
          trackingToken: TOKEN,
          endCustomerId: EC,
          locale: 'hi',
          partySize: 4,
          startsAt: STARTS,
          customerPhone: encryptField('+919800000001'),
          cancellationReason: null,
          cancelledBy: null,
          spamAt: null,
        }
      : over.booking;
  const prisma = {
    reservation: { findFirst: jest.fn(async () => booking) },
    restaurant: {
      findUnique: jest.fn(async () =>
        over.business === undefined
          ? {
              name: 'Apla Adda',
              settings: {
                storefront: {
                  languages: { offered: ['en', 'hi'], default: 'en' },
                },
              },
              status: 'active',
              timezone: 'Asia/Kolkata',
            }
          : over.business,
      ),
    },
    endCustomer: {
      findUnique: jest.fn(async () =>
        over.endCustomer === undefined
          ? {
              notifyPrefs: null,
              email: 'asha@example.com',
              phoneNumber: '+919800000001',
              phoneNumberVerified: true,
              emailVerified: true,
              deletionRequestedAt: null,
            }
          : over.endCustomer,
      ),
    },
    guestPushSubscription: {
      findMany: jest.fn(async () => [{ id: 'sub-1', addressHash: 'h1' }]),
    },
  };
  const mail = {
    sendGuestNotice: jest.fn(async () => ({ suppressed: false })),
  };
  const push = { isChannelOn: jest.fn(() => true), sender: jest.fn() };
  const queue = { addBulk: jest.fn(async () => []) };
  const channels = { sendBookingSms: jest.fn(async () => 'off') };
  const service = new GuestNotifyService(
    prisma as any,
    mail as any,
    push as any,
    queue as any,
    channels as any,
  );
  return { service, prisma, mail, queue, channels };
}

const job = (event: any): GuestNotifyEventJob => ({
  kind: 'booking',
  event,
  businessId: BIZ,
  reservationId: RES,
});

describe('booking moments (CX11)', () => {
  it('the outbox row and the listener make the same job id', async () => {
    const row = bookingOutboxRow(BIZ, RES, 'confirmed');
    expect(row).toEqual({
      type: 'booking.confirmed',
      payload: { businessId: BIZ, reservationId: RES },
    });
    const fromOutbox = bookingJobFromOutbox(row.type, row.payload);
    expect(fromOutbox).toEqual({
      data: {
        kind: 'booking',
        event: 'booking_confirmed',
        businessId: BIZ,
        reservationId: RES,
      },
      jobId: guestNotifyJobId('booking_confirmed', RES),
    });
    const queue = { add: jest.fn(async () => ({})) };
    const listener = new GuestNotifyListener({} as any, queue as any);
    await listener.onBooking(new GuestBookingEvent(BIZ, RES, 'confirmed'));
    expect(queue.add).toHaveBeenCalledWith('event', fromOutbox!.data, {
      jobId: fromOutbox!.jobId,
    });
    expect(bookingJobFromOutbox('booking.nope', row.payload)).toBeNull();
    expect(
      bookingJobFromOutbox('booking.requested', { businessId: BIZ }),
    ).toBeNull();
  });

  it('emails the verified address in the booked language with the slot in the outlet zone', async () => {
    const { service, mail, prisma } = world();
    const r = await service.handle(
      job('booking_confirmed'),
      'gn-booking_confirmed-res-1',
    );
    expect(r.email).toBe('sent');
    const [to, copy, lang, opts] = mail.sendGuestNotice.mock.calls[0] as any[];
    expect(to).toBe('asha@example.com');
    expect(lang).toBe('hi');
    const when = bookingWhen(STARTS, 'Asia/Kolkata', 'hi');
    expect(when).toMatch(/8:00/);
    expect(JSON.stringify(copy)).toContain(when);
    expect(copy.actions[0].url).toBe(guestBookingUrl(TOKEN));
    expect(opts).toMatchObject({
      fromName: 'Apla Adda',
      idempotencyKey: 'gn-booking_confirmed-res-1',
    });
    // Tenant scope on the booking read.
    expect(
      (prisma.reservation.findFirst.mock.calls as any[])[0][0].where,
    ).toEqual({
      id: RES,
      restaurantId: BIZ,
      source: 'online',
    });
  });

  it('pushes to the account browsers without the tracker link in the job', async () => {
    const { service, queue } = world();
    const r = await service.handle(
      job('booking_requested'),
      'gn-booking_requested-res-1',
    );
    expect(r.push).toBe(1);
    const jobs = (queue.addBulk.mock.calls as any[])[0][0] as any[];
    expect(jobs[0].data).toMatchObject({
      reservationId: RES,
      businessId: BIZ,
      event: 'booking_requested',
    });
    expect(JSON.stringify(jobs[0].data)).not.toContain(TOKEN);
    expect(jobs[0].data.content.body).not.toMatch(/9800000001|Asha/);
  });

  it('tries the flagged SMS through the channels service with the opened phone', async () => {
    const { service, channels } = world();
    const r = await service.handle(job('booking_confirmed'), 'j');
    expect(channels.sendBookingSms).toHaveBeenCalledWith(
      'booking_confirmed',
      expect.objectContaining({
        businessId: BIZ,
        phone: '+919800000001',
        locale: 'hi',
        url: guestBookingUrl(TOKEN),
      }),
    );
    expect(r.sms).toBe('off');
  });

  it('a staff cancel is sent with the reason; the guest’s own cancel and a spam reject are not', async () => {
    const staff = world({
      booking: {
        id: RES,
        trackingToken: TOKEN,
        endCustomerId: EC,
        locale: 'en',
        partySize: 2,
        startsAt: STARTS,
        customerPhone: null,
        cancellationReason: 'Kitchen closed for a private event',
        cancelledBy: 'staff',
        spamAt: null,
      },
    });
    await staff.service.handle(job('booking_cancelled'), 'j');
    expect(JSON.stringify(staff.mail.sendGuestNotice.mock.calls[0])).toContain(
      'Kitchen closed for a private event',
    );

    for (const extra of [
      { cancelledBy: 'guest' },
      { cancelledBy: 'staff', spamAt: new Date() },
    ]) {
      const w = world({
        booking: {
          id: RES,
          trackingToken: TOKEN,
          endCustomerId: EC,
          locale: 'en',
          partySize: 2,
          startsAt: STARTS,
          customerPhone: null,
          cancellationReason: null,
          spamAt: null,
          ...extra,
        },
      });
      const r = await w.service.handle(job('booking_cancelled'), 'j');
      expect(r.email).toBe('skipped');
      expect(w.mail.sendGuestNotice).not.toHaveBeenCalled();
      expect(w.queue.addBulk).not.toHaveBeenCalled();
      expect(w.channels.sendBookingSms).not.toHaveBeenCalled();
    }
  });

  it('respects the switches: no verified email, bookings email off, suspended business', async () => {
    const unverified = world({
      endCustomer: {
        notifyPrefs: null,
        email: 'a@x.com',
        emailVerified: false,
        deletionRequestedAt: null,
      },
    });
    expect(
      (await unverified.service.handle(job('booking_requested'), 'j'))
        .emailReason,
    ).toBe('no-verified-email');

    const off = world({
      endCustomer: {
        notifyPrefs: { bookings: { email: false, push: false } },
        email: 'a@x.com',
        emailVerified: true,
        deletionRequestedAt: null,
      },
    });
    const r = await off.service.handle(job('booking_requested'), 'j');
    expect(r).toMatchObject({ emailReason: 'prefs', pushReason: 'prefs' });
    expect(off.mail.sendGuestNotice).not.toHaveBeenCalled();

    const suspended = world({
      business: {
        name: 'x',
        settings: {},
        status: 'suspended',
        timezone: 'Asia/Kolkata',
      },
    });
    expect(
      (await suspended.service.handle(job('booking_requested'), 'j'))
        .emailReason,
    ).toBe('business');
  });

  it('a booking whose tracker was cleared sends nothing', async () => {
    const w = world({ booking: null });
    const r = await w.service.handle(job('booking_requested'), 'j');
    expect(r.emailReason).toBe('no-booking');
  });

  it('deliver rebuilds the booking link at send time, scoped to the business', async () => {
    const send = jest.fn(async () => ({ kind: 'sent' }));
    const prisma: any = {
      guestPushSubscription: {
        findUnique: jest.fn(async () => ({
          id: 'sub-1',
          endpoint: encryptField('https://push.example/abc'),
          p256dh: encryptField('k'),
          auth: encryptField('a'),
          failureCount: 0,
          restaurantId: null,
          orderId: null,
        })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      reservation: {
        findFirst: jest.fn(async () => ({ trackingToken: TOKEN })),
      },
    };
    const push = {
      isChannelOn: () => true,
      sender: () => ({ enabled: true, send }),
    };
    const service = new GuestNotifyService(
      prisma,
      {} as any,
      push as any,
      undefined,
      undefined,
    );
    const out = await service.deliver(
      {
        subscriptionId: 'sub-1',
        businessId: BIZ,
        event: 'booking_confirmed',
        reservationId: RES,
        content: { url: '', path: '' } as any,
      },
      { made: 0, max: 3 },
    );
    expect(out).toBe('sent');
    expect(
      (prisma.reservation.findFirst.mock.calls as any[])[0][0].where,
    ).toEqual({
      id: RES,
      restaurantId: BIZ,
    });
    expect((send.mock.calls[0] as any[])[1].url).toBe(guestBookingUrl(TOKEN));
  });
});

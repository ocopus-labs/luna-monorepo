/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/mail/mail.service', () => ({
  MailService: class MailService {},
}));

import { Logger } from '@nestjs/common';
import { encryptField } from 'src/lib/crypto';
import { guestReceiptUrl } from 'src/lib/common/utils/frontend-url.util';
import { verifyGuestUnsubscribeToken } from 'src/lib/notify/guest-unsubscribe-token';
import { GUEST_EMAIL_COPY } from './guest-copy';
import {
  GuestNotifyService,
  RetryableGuestPushError,
} from './guest-notify.service';
import {
  guestNotifyJobId,
  type GuestNotifyEventJob,
  type GuestPushSendJob,
} from './guest-notify-queue';

/**
 * CX10 guest notifications: every switch (the guest's prefs, a verified
 * account email, the online channel, a usable business, the push channel)
 * yields no message when off; the copy is in the order's language; the
 * email idempotency key is the job id; push fans out once per browser; and
 * a push to a lock screen carries no amount or name. deliver() keeps the
 * subscription table honest (prune, failure count, tenant re-check) and
 * never logs the decrypted endpoint.
 */

const ENC_KEY = '0123456789abcdef'.repeat(4);
const ENV_KEYS = [
  'FIELD_ENCRYPTION_KEY',
  'FIELD_ENCRYPTION_KEYS',
  'UNSUBSCRIBE_TOKEN_KEY',
  'BLIND_INDEX_KEY',
] as const;
const saved: Record<string, string | undefined> = {};
beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
  delete process.env.FIELD_ENCRYPTION_KEYS;
  process.env.UNSUBSCRIBE_TOKEN_KEY = 'unsubscribe-test-key-0123456789';
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const BIZ = 'biz-A';
const ORDER = 'order-1';
const EC = 'ec-1';
const TOKEN = 'trk-abc';
const CUSTOMER_NAME = 'Asha Kulkarni';
const BIZ_NAME = 'Apla Adda';
const JOB_ID = 'gn-order_placed-order-1';
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/very-secret-endpoint-xyz';
const SETTINGS = {
  storefront: { languages: { offered: ['en', 'hi', 'mr'], default: 'en' } },
};

interface World {
  order?: any;
  business?: any;
  endCustomer?: any;
  refund?: any;
  review?: any;
  subs?: { id: string; addressHash: string }[];
  sub?: any;
  channelOn?: boolean;
  sendOutcome?: any;
}

function makeMocks(w: World = {}) {
  const order =
    w.order === undefined
      ? {
          id: ORDER,
          restaurantId: BIZ,
          orderNumber: 'ORD-20261022-0042',
          dailyNumber: 42,
          orderType: 'takeaway',
          orderChannel: 'online',
          trackingToken: TOKEN,
          timestamps: {},
          customerInfo: {
            name: CUSTOMER_NAME,
            locale: 'hi',
            endCustomerId: EC,
          },
        }
      : w.order;
  const business =
    w.business === undefined
      ? {
          name: BIZ_NAME,
          settings: SETTINGS,
          status: 'active',
          currency: 'INR',
        }
      : w.business;
  const endCustomer =
    w.endCustomer === undefined
      ? {
          notifyPrefs: null,
          email: 'asha@example.com',
          emailVerified: true,
          deletionRequestedAt: null,
        }
      : w.endCustomer;
  const send = jest.fn(
    async (..._a: any[]) => w.sendOutcome ?? { kind: 'sent' },
  );
  const prisma = {
    order: { findFirst: jest.fn(async (..._a: any[]) => order) },
    restaurant: { findUnique: jest.fn(async (..._a: any[]) => business) },
    endCustomer: { findUnique: jest.fn(async (..._a: any[]) => endCustomer) },
    refund: { findFirst: jest.fn(async (..._a: any[]) => w.refund ?? null) },
    businessReview: {
      findFirst: jest.fn(async (..._a: any[]) => w.review ?? null),
    },
    guestPushSubscription: {
      findMany: jest.fn(async (..._a: any[]) => w.subs ?? []),
      findUnique: jest.fn(async (..._a: any[]) => w.sub ?? null),
      updateMany: jest.fn(async (..._a: any[]) => ({ count: 1 })),
      deleteMany: jest.fn(async (..._a: any[]) => ({ count: 1 })),
    },
  };
  const mail = {
    sendGuestNotice: jest.fn(async (..._a: any[]) => ({ suppressed: false })),
  };
  const push = {
    isChannelOn: jest.fn((..._a: any[]) => w.channelOn ?? true),
    sender: jest.fn((..._a: any[]) => ({
      channel: 'webpush',
      enabled: true,
      send,
    })),
  };
  const queue = { addBulk: jest.fn(async (..._a: any[]) => []) };
  const service = new GuestNotifyService(
    prisma as any,
    mail as any,
    push as any,
    queue as any,
  );
  return { service, prisma, mail, push, queue, send };
}

const orderJob = (event: any, extra: any = {}): GuestNotifyEventJob => ({
  kind: 'order',
  event,
  businessId: BIZ,
  orderId: ORDER,
  ...extra,
});

describe('order_placed email', () => {
  it('sends once to the verified address, in the order language, keyed by the job id', async () => {
    const { service, mail, prisma } = makeMocks();
    const res = await service.handle(orderJob('order_placed'), JOB_ID);
    expect(res.email).toBe('sent');
    expect(mail.sendGuestNotice).toHaveBeenCalledTimes(1);
    const [to, copy, lang, opts] = mail.sendGuestNotice.mock.calls[0];
    expect(to).toBe('asha@example.com');
    expect(lang).toBe('hi');
    expect(copy.subject).toBe(`ऑर्डर #42 ${BIZ_NAME} को भेजा गया`);
    expect(opts.footerNote).toBe(GUEST_EMAIL_COPY.hi.because(BIZ_NAME));
    expect(copy.heading).toBe('आपका ऑर्डर मिल गया');
    expect(opts).toMatchObject({ fromName: BIZ_NAME, idempotencyKey: JOB_ID });
    expect(copy.actions.map((a: any) => a.url)).toContain(
      guestReceiptUrl(TOKEN),
    );
    expect(copy.subject).toContain('#42');
    // tenant scope on the order read
    expect(prisma.order.findFirst.mock.calls[0][0].where).toEqual({
      id: ORDER,
      restaurantId: BIZ,
      deletedAt: null,
    });
  });

  it('language per order: mr and en orders of the same business get mr and en copy', async () => {
    const langs: string[] = [];
    const headings: string[] = [];
    for (const locale of ['mr', 'en']) {
      const { service, mail } = makeMocks({
        order: {
          id: ORDER,
          restaurantId: BIZ,
          orderNumber: 'ORD-1',
          dailyNumber: 7,
          orderType: 'takeaway',
          orderChannel: 'online',
          trackingToken: TOKEN,
          timestamps: {},
          customerInfo: { locale, endCustomerId: EC },
        },
      });
      await service.handle(orderJob('order_placed'), JOB_ID);
      const [, copy, lang] = mail.sendGuestNotice.mock.calls[0];
      langs.push(lang);
      headings.push(copy.heading);
    }
    expect(langs).toEqual(['mr', 'en']);
    expect(headings).toEqual(['तुमची ऑर्डर मिळाली', 'Your order is in']);
  });

  it('QA-6: a Google sign-in order (account on the column) emails the verified account address', async () => {
    const { service, mail } = makeMocks({
      order: {
        id: ORDER,
        restaurantId: BIZ,
        orderNumber: 'ORD-1',
        dailyNumber: 7,
        orderType: 'takeaway',
        orderChannel: 'online',
        trackingToken: TOKEN,
        timestamps: {},
        endCustomerId: EC,
        customerInfo: { locale: 'en', email: 'typed@checkout.in' },
      },
    });
    const res = await service.handle(orderJob('order_placed'), JOB_ID);
    expect(res.email).not.toBe('skipped');
    expect(mail.sendGuestNotice).toHaveBeenCalledTimes(1);
    // The account's verified email, never the one typed at checkout.
    expect(mail.sendGuestNotice.mock.calls[0][0]).not.toBe('typed@checkout.in');
  });

  it('a language the business no longer offers falls back to its default', async () => {
    const { service, mail } = makeMocks({
      business: {
        name: BIZ_NAME,
        settings: {
          storefront: { languages: { offered: ['en'], default: 'en' } },
        },
        status: 'active',
        currency: 'INR',
      },
    });
    await service.handle(orderJob('order_placed'), JOB_ID);
    expect(mail.sendGuestNotice.mock.calls[0][2]).toBe('en');
  });

  const skips: [string, World, string][] = [
    [
      'prefs orders.email = false',
      {
        endCustomer: {
          notifyPrefs: { orders: { email: false } },
          email: 'a@x.in',
          emailVerified: true,
          deletionRequestedAt: null,
        },
      },
      'prefs',
    ],
    [
      'account email not verified',
      {
        endCustomer: {
          notifyPrefs: null,
          email: 'a@x.in',
          emailVerified: false,
          deletionRequestedAt: null,
        },
      },
      'no-verified-email',
    ],
    [
      'account asked for deletion',
      {
        endCustomer: {
          notifyPrefs: null,
          email: 'a@x.in',
          emailVerified: true,
          deletionRequestedAt: new Date(),
        },
      },
      'no-verified-email',
    ],
    [
      'no endCustomerId on the order',
      {
        order: {
          id: ORDER,
          restaurantId: BIZ,
          orderNumber: 'O-1',
          dailyNumber: 1,
          orderType: 'takeaway',
          orderChannel: 'online',
          trackingToken: TOKEN,
          timestamps: {},
          customerInfo: { locale: 'en', email: 'typed@checkout.in' },
        },
      },
      'no-verified-email',
    ],
    [
      'orderChannel is not online',
      {
        order: {
          id: ORDER,
          restaurantId: BIZ,
          orderNumber: 'O-1',
          dailyNumber: 1,
          orderType: 'dine_in',
          orderChannel: 'qr',
          trackingToken: TOKEN,
          timestamps: {},
          customerInfo: { endCustomerId: EC },
        },
      },
      'not-online',
    ],
    [
      'business suspended',
      {
        business: {
          name: BIZ_NAME,
          settings: SETTINGS,
          status: 'suspended',
          currency: 'INR',
        },
      },
      'business',
    ],
    [
      'business deleted',
      {
        business: {
          name: BIZ_NAME,
          settings: SETTINGS,
          status: 'deleted',
          currency: 'INR',
        },
      },
      'business',
    ],
    ['order not found (other tenant)', { order: null }, 'no-order'],
  ];
  it.each(skips)('no email when %s', async (_label, world, reason) => {
    const { service, mail } = makeMocks(world);
    const res = await service.handle(orderJob('order_placed'), JOB_ID);
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
    expect(res.email).toBe('skipped');
    expect(res.emailReason).toBe(reason);
  });

  it('a suppressed address is reported as suppressed', async () => {
    const { service, mail } = makeMocks();
    mail.sendGuestNotice.mockResolvedValueOnce({ suppressed: true });
    await expect(
      service.handle(orderJob('order_placed'), JOB_ID),
    ).resolves.toMatchObject({ email: 'suppressed' });
  });

  it('order_placed sends no push (email-only moment)', async () => {
    const { service, queue } = makeMocks({
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    const res = await service.handle(orderJob('order_placed'), JOB_ID);
    expect(res.push).toBe(0);
    expect(queue.addBulk).not.toHaveBeenCalled();
  });
});

describe('push fan-out', () => {
  const jobId = 'gn-order_accepted-order-1';

  it('one push job per subscription, de-duplicated by addressHash, scoped by order+business or account', async () => {
    const { service, queue, prisma, mail } = makeMocks({
      subs: [
        { id: 's1', addressHash: 'h1' },
        { id: 's2', addressHash: 'h2' },
        { id: 's3', addressHash: 'h1' }, // same browser on the account and the order
      ],
    });
    const res = await service.handle(orderJob('order_accepted'), jobId);
    expect(res.push).toBe(2);
    expect(queue.addBulk).toHaveBeenCalledTimes(1);
    const jobs = queue.addBulk.mock.calls[0][0];
    expect(jobs.map((j: any) => j.data.subscriptionId)).toEqual(['s1', 's2']);
    // one id per (event job, browser): a retried event job never pushes twice
    expect(jobs.map((j: any) => j.opts.jobId)).toEqual([
      `${jobId}-s1`,
      `${jobId}-s2`,
    ]);
    expect(jobs.every((j: any) => !j.opts.jobId.includes(':'))).toBe(true);
    expect(
      jobs.every((j: any) => j.name === 'push' && j.data.businessId === BIZ),
    ).toBe(true);
    expect(
      prisma.guestPushSubscription.findMany.mock.calls[0][0].where,
    ).toEqual({
      OR: [{ orderId: ORDER, restaurantId: BIZ }, { endCustomerId: EC }],
    });
    expect(jobs[0].data.content.lang).toBe('hi');
    expect(jobs[0].data.content.body).toContain('#42');
    // order_accepted is push-only
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
  });

  it('the job never stores the tracking link (a credential): only the order id', async () => {
    const { service, queue } = makeMocks({
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    await service.handle(orderJob('order_accepted'), jobId);
    const data = queue.addBulk.mock.calls[0][0][0].data;
    expect(data.orderId).toBe(ORDER);
    expect(data.content.url).toBe('');
    expect(JSON.stringify(data)).not.toContain(TOKEN);
  });

  it('an account that asked to be deleted gets no push; the order link still does', async () => {
    const { service, prisma } = makeMocks({
      subs: [{ id: 's1', addressHash: 'h1' }],
      endCustomer: {
        notifyPrefs: null,
        email: 'a@x.in',
        emailVerified: true,
        deletionRequestedAt: new Date(),
      },
    });
    await service.handle(orderJob('order_accepted'), jobId);
    expect(
      prisma.guestPushSubscription.findMany.mock.calls[0][0].where,
    ).toEqual({
      OR: [{ orderId: ORDER, restaurantId: BIZ }],
    });
  });

  it('prefs orders.push = false → no push', async () => {
    const { service, queue } = makeMocks({
      endCustomer: {
        notifyPrefs: { orders: { push: false } },
        email: 'a@x.in',
        emailVerified: true,
        deletionRequestedAt: null,
      },
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    const res = await service.handle(orderJob('order_accepted'), jobId);
    expect(res).toMatchObject({ push: 0, pushReason: 'prefs' });
    expect(queue.addBulk).not.toHaveBeenCalled();
  });

  it("push channel off → zero, and the table isn't read", async () => {
    const { service, queue, prisma } = makeMocks({
      channelOn: false,
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    const res = await service.handle(orderJob('order_accepted'), jobId);
    expect(res.push).toBe(0);
    expect(queue.addBulk).not.toHaveBeenCalled();
    expect(prisma.guestPushSubscription.findMany).not.toHaveBeenCalled();
  });

  it('push content has no amount and no customer name (refund_started)', async () => {
    const { service, queue } = makeMocks({
      subs: [{ id: 's1', addressHash: 'h1' }],
      refund: { amount: '1234.50' },
    });
    await service.handle(
      orderJob('refund_started', { refundId: 'rf-1' }),
      'gn-refund_started-order-1-rf-1',
    );
    const jobs = queue.addBulk.mock.calls[0][0];
    const text = JSON.stringify(jobs.map((j: any) => j.data.content));
    expect(text).not.toContain('1234');
    expect(text).not.toContain('1,234');
    expect(text).not.toContain('₹');
    expect(text).not.toContain(CUSTOMER_NAME);
    expect(text).not.toContain('Asha');
    expect(text).not.toContain('asha@example.com');
  });
});

describe('order_cancelled / refund_started', () => {
  it('cancelled by the guest themselves → nothing sent at all', async () => {
    const { service, mail, queue } = makeMocks({
      order: {
        id: ORDER,
        restaurantId: BIZ,
        orderNumber: 'O-1',
        dailyNumber: 1,
        orderType: 'takeaway',
        orderChannel: 'online',
        trackingToken: TOKEN,
        timestamps: { cancelledBy: 'customer' },
        customerInfo: { endCustomerId: EC },
      },
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    const res = await service.handle(
      orderJob('order_cancelled'),
      'gn-order_cancelled-order-1',
    );
    expect(res).toMatchObject({
      email: 'skipped',
      push: 0,
      emailReason: 'by-guest',
    });
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
    expect(queue.addBulk).not.toHaveBeenCalled();
  });

  it('cancelled by staff → email and push', async () => {
    const { service, mail, queue } = makeMocks({
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    const res = await service.handle(
      orderJob('order_cancelled'),
      'gn-order_cancelled-order-1',
    );
    expect(res).toMatchObject({ email: 'sent', push: 1 });
    expect(mail.sendGuestNotice).toHaveBeenCalledTimes(1);
    expect(queue.addBulk).toHaveBeenCalledTimes(1);
  });

  it('refund_started email includes the formatted amount; the refund read is tenant-scoped', async () => {
    const { service, mail, prisma } = makeMocks({ refund: { amount: '250' } });
    const res = await service.handle(
      orderJob('refund_started', { refundId: 'rf-1' }),
      'gn-refund_started-order-1-rf-1',
    );
    expect(res.email).toBe('sent');
    const [, copy] = mail.sendGuestNotice.mock.calls[0];
    expect(copy.subject).toContain('₹250.00');
    expect(copy.paragraphs.join(' ')).toContain('₹250.00');
    expect(prisma.refund.findFirst.mock.calls[0][0].where).toEqual({
      restaurantId: BIZ,
      status: { in: ['pending', 'completed'] },
      id: 'rf-1',
      payment: { orderId: ORDER, restaurantId: BIZ, deletedAt: null },
    });
  });

  it('no refund row → no email', async () => {
    const { service, mail } = makeMocks({ refund: null });
    const res = await service.handle(
      orderJob('refund_started', { refundId: 'rf-x' }),
      'gn-refund_started-order-1-rf-x',
    );
    expect(res.emailReason).toBe('no-refund');
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
  });

  it('a zero refund → no email', async () => {
    const { service, mail } = makeMocks({ refund: { amount: '0' } });
    await service.handle(
      orderJob('refund_started'),
      'gn-refund_started-order-1',
    );
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
  });
});

describe('review reply', () => {
  const review = (over: any = {}) => ({
    id: 'rev-1',
    reply: 'Thanks for coming!',
    endCustomerId: EC,
    order: { customerInfo: { locale: 'en' }, restaurantId: BIZ },
    restaurant: { name: BIZ_NAME, settings: SETTINGS, status: 'active' },
    ...over,
  });
  const job: GuestNotifyEventJob = {
    kind: 'review_reply',
    businessId: BIZ,
    reviewId: 'rev-1',
  };

  it('emails the author with List-Unsubscribe headers whose token verifies to {endCustomerId, reviewReplies}', async () => {
    const { service, mail, prisma } = makeMocks({ review: review() });
    const res = await service.handle(job, 'gn-review_reply-rev-1');
    expect(res.email).toBe('sent');
    expect(
      prisma.businessReview.findFirst.mock.calls[0][0].where,
    ).toMatchObject({ id: 'rev-1', restaurantId: BIZ });
    const opts = mail.sendGuestNotice.mock.calls[0][3];
    expect(opts.idempotencyKey).toBe('gn-review_reply-rev-1');
    expect(opts.headers['List-Unsubscribe-Post']).toBe(
      'List-Unsubscribe=One-Click',
    );
    const m =
      /^<(.+)\/api\/v1\/public\/notifications\/unsubscribe\/([^>]+)>$/.exec(
        opts.headers['List-Unsubscribe'],
      );
    expect(m).not.toBeNull();
    expect(verifyGuestUnsubscribeToken(m?.[2])).toEqual({
      endCustomerId: EC,
      type: 'reviewReplies',
    });
  });

  it('only when the review has an account', async () => {
    const { service, mail, queue } = makeMocks({
      review: review({ endCustomerId: null }),
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    const res = await service.handle(job, 'gn-review_reply-rev-1');
    expect(res).toMatchObject({
      email: 'skipped',
      push: 0,
      emailReason: 'no-account',
    });
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
    expect(queue.addBulk).not.toHaveBeenCalled();
  });

  it('prefs reviewReplies.email = false → no email (push still allowed)', async () => {
    const { service, mail, queue } = makeMocks({
      review: review(),
      endCustomer: {
        notifyPrefs: { reviewReplies: { email: false } },
        email: 'a@x.in',
        emailVerified: true,
        deletionRequestedAt: null,
      },
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    const res = await service.handle(job, 'gn-review_reply-rev-1');
    expect(res.emailReason).toBe('prefs');
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
    expect(res.push).toBe(1);
    expect(queue.addBulk).toHaveBeenCalledTimes(1);
  });

  it('a review reply push is account-scoped only', async () => {
    const { service, prisma } = makeMocks({
      review: review(),
      subs: [{ id: 's1', addressHash: 'h1' }],
    });
    await service.handle(job, 'gn-review_reply-rev-1');
    expect(
      prisma.guestPushSubscription.findMany.mock.calls[0][0].where,
    ).toEqual({ OR: [{ endCustomerId: EC }] });
  });

  it('unverified account email → no email', async () => {
    const { service, mail } = makeMocks({
      review: review(),
      endCustomer: {
        notifyPrefs: null,
        email: 'a@x.in',
        emailVerified: false,
        deletionRequestedAt: null,
      },
    });
    await service.handle(job, 'gn-review_reply-rev-1');
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
  });

  it('suspended business → nothing', async () => {
    const { service, mail } = makeMocks({
      review: review({
        restaurant: { name: BIZ_NAME, settings: SETTINGS, status: 'suspended' },
      }),
    });
    const res = await service.handle(job, 'gn-review_reply-rev-1');
    expect(res.emailReason).toBe('business');
    expect(mail.sendGuestNotice).not.toHaveBeenCalled();
  });
});

describe('deliver()', () => {
  const content: any = {
    kind: 'guest:order_ready',
    title: BIZ_NAME,
    body: 'Order #42 is ready to collect.',
  };
  const job = (over: Partial<GuestPushSendJob> = {}): GuestPushSendJob => ({
    subscriptionId: 'sub-1',
    businessId: BIZ,
    event: 'order_ready',
    content,
    ...over,
  });
  const row = (over: any = {}) => ({
    id: 'sub-1',
    endpoint: encryptField(ENDPOINT),
    p256dh: encryptField('p256-key'),
    auth: encryptField('auth-key'),
    failureCount: 0,
    restaurantId: BIZ,
    orderId: ORDER,
    ...over,
  });

  let logSpies: jest.SpyInstance[] = [];
  beforeEach(() => {
    logSpies = (['log', 'warn', 'error', 'debug', 'verbose'] as const).map(
      (m) =>
        jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined),
    );
  });
  afterEach(() => {
    const text = JSON.stringify(logSpies.flatMap((s) => s.mock.calls));
    logSpies.forEach((s) => s.mockRestore());
    // the decrypted endpoint is never logged, in any outcome
    expect(text).not.toContain(ENDPOINT);
    expect(text).not.toContain('very-secret-endpoint');
  });

  it("'sent' sends the decrypted target and updates lastUsedAt + failureCount 0", async () => {
    const { service, prisma, send } = makeMocks({
      sub: row({ failureCount: 3 }),
    });
    await expect(service.deliver(job(), { made: 0, max: 3 })).resolves.toBe(
      'sent',
    );
    expect(send).toHaveBeenCalledWith(
      {
        channel: 'webpush',
        endpoint: ENDPOINT,
        p256dh: 'p256-key',
        auth: 'auth-key',
      },
      content,
    );
    const call = prisma.guestPushSubscription.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: 'sub-1' });
    expect(call.data.failureCount).toBe(0);
    expect(call.data.lastUsedAt).toBeInstanceOf(Date);
  });

  it('rebuilds the tracker link from the order id at send time (tenant-scoped)', async () => {
    const { service, prisma, send } = makeMocks({ sub: row() });
    await expect(
      service.deliver(
        job({ orderId: ORDER, content: { ...content, url: '', path: '' } }),
        { made: 0, max: 3 },
      ),
    ).resolves.toBe('sent');
    expect(prisma.order.findFirst.mock.calls[0][0].where).toEqual({
      id: ORDER,
      restaurantId: BIZ,
      deletedAt: null,
    });
    const sent = send.mock.calls[0][1] as { url: string; path: string };
    expect(sent.url).toContain(`/${TOKEN}`);
    expect(sent.path).toContain(TOKEN);
  });

  it('an order gone since the fan-out → skipped', async () => {
    const { service, send } = makeMocks({ sub: row(), order: null });
    await expect(
      service.deliver(job({ orderId: ORDER }), { made: 0, max: 3 }),
    ).resolves.toBe('skipped');
    expect(send).not.toHaveBeenCalled();
  });

  it("'prune' deletes the row", async () => {
    const { service, prisma } = makeMocks({
      sub: row(),
      sendOutcome: { kind: 'prune', reason: '410 gone' },
    });
    await expect(service.deliver(job(), { made: 0, max: 3 })).resolves.toBe(
      'prune',
    );
    expect(prisma.guestPushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
    });
  });

  it("'retry' throws RetryableGuestPushError while attempts remain", async () => {
    const { service, prisma } = makeMocks({
      sub: row(),
      sendOutcome: { kind: 'retry', reason: '503' },
    });
    await expect(
      service.deliver(job(), { made: 0, max: 3 }),
    ).rejects.toBeInstanceOf(RetryableGuestPushError);
    expect(prisma.guestPushSubscription.updateMany).not.toHaveBeenCalled();
  });

  it("'retry' on the last attempt counts a failure instead of throwing", async () => {
    const { service, prisma } = makeMocks({
      sub: row({ failureCount: 1 }),
      sendOutcome: { kind: 'retry', reason: '503' },
    });
    await expect(service.deliver(job(), { made: 2, max: 3 })).resolves.toBe(
      'retry',
    );
    expect(prisma.guestPushSubscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { failureCount: 2 },
    });
    expect(prisma.guestPushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('the 5th failure deletes the row', async () => {
    const { service, prisma } = makeMocks({
      sub: row({ failureCount: 4 }),
      sendOutcome: { kind: 'failed', reason: '400' },
    });
    await expect(service.deliver(job(), { made: 0, max: 3 })).resolves.toBe(
      'failed',
    );
    expect(prisma.guestPushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
    });
    expect(prisma.guestPushSubscription.updateMany).not.toHaveBeenCalled();
  });

  it("an order-scoped row of another business → 'skipped', nothing sent", async () => {
    const { service, send, prisma } = makeMocks({
      sub: row({ restaurantId: 'biz-B' }),
    });
    await expect(service.deliver(job(), { made: 0, max: 3 })).resolves.toBe(
      'skipped',
    );
    expect(send).not.toHaveBeenCalled();
    expect(prisma.guestPushSubscription.deleteMany).not.toHaveBeenCalled();
  });

  it('an account row (no orderId) is sent whatever business fanned it out', async () => {
    const { service, send } = makeMocks({
      sub: row({ orderId: null, restaurantId: null }),
    });
    await expect(service.deliver(job(), { made: 0, max: 3 })).resolves.toBe(
      'sent',
    );
    expect(send).toHaveBeenCalled();
  });

  it('a gone row → skipped', async () => {
    const { service, send } = makeMocks({ sub: null });
    await expect(service.deliver(job(), { made: 0, max: 3 })).resolves.toBe(
      'skipped',
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('an undecryptable / non-https row is pruned without sending', async () => {
    const { service, send, prisma } = makeMocks({
      sub: row({ endpoint: encryptField('http://insecure.example/x') }),
    });
    await expect(service.deliver(job(), { made: 0, max: 3 })).resolves.toBe(
      'prune',
    );
    expect(send).not.toHaveBeenCalled();
    expect(prisma.guestPushSubscription.deleteMany).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
    });
  });
});

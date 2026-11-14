/**
 * Compliance PR-2: the writers seal the guest contact copies and the readers
 * open (or mask) them, end to end through the services with hand-built
 * Prisma fakes and the encryption keys on.
 */
jest.mock('better-auth/node', () => ({ fromNodeHeaders: (h: unknown) => h }));
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AuthService: class AuthService {},
}));

import { Logger } from '@nestjs/common';
import { WaitlistService } from 'src/modules/waitlist/waitlist.service';
import { createPendingDelivery } from 'src/modules/delivery/delivery-record';
import {
  NotificationService,
  deviceTokenHash,
} from 'src/modules/notification/notification.service';
import { OrderNotificationListener } from 'src/modules/notification/order-notification.listener';
import { OrderStatusChangedEvent } from 'src/lib/events/order.events';
import { ReservationService } from 'src/modules/reservation/reservation.service';
import { ReceiptDeliveryService } from 'src/modules/receipt/receipt-delivery.service';
import { customerPhoneIndex } from './customer-pii';
import { openText, sealContact, sealText } from './contact-seal';
import { isCiphertextEnvelope } from './field-encryption';

const ENC_KEY = '0123456789abcdef'.repeat(4);
const INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
const PHONE = '+919876543210';

const saved = {
  FIELD_ENCRYPTION_KEY: process.env.FIELD_ENCRYPTION_KEY,
  BLIND_INDEX_KEY: process.env.BLIND_INDEX_KEY,
};
beforeEach(() => {
  process.env.FIELD_ENCRYPTION_KEY = ENC_KEY;
  process.env.BLIND_INDEX_KEY = INDEX_KEY;
  jest.spyOn(Logger.prototype, 'log').mockImplementation();
});
afterEach(() => {
  jest.restoreAllMocks();
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const isEnv = (v: unknown) => typeof v === 'string' && isCiphertextEnvelope(v);
const noCipher = (v: unknown) => {
  const s = JSON.stringify(v);
  expect(s).not.toMatch(/v1:[0-9a-f]{8}:/);
  expect(s).not.toContain('phoneIndex');
};

describe('waitlist', () => {
  function setup() {
    const rows: Record<string, any>[] = [];
    const prisma: any = {
      waitlistEntry: {
        create: jest.fn(async ({ data }: any) => {
          const row = { id: `w-${rows.length + 1}`, ...data };
          rows.push(row);
          return { ...row };
        }),
        findFirst: jest.fn(async () => null),
        findMany: jest.fn(async () => rows.map((r) => ({ ...r }))),
      },
    };
    const gateway = { emitQueueUpdate: jest.fn() };
    const service = new WaitlistService(prisma, gateway as any);
    return { service, prisma, rows, gateway };
  }

  it('stores the phone sealed with its blind index; staff get it opened, never the index', async () => {
    const { service, rows, gateway } = setup();
    const out = await service.addToWaitlist('r-1', {
      customerName: 'Ravi',
      customerPhone: PHONE,
      partySize: 2,
    } as any);

    expect(isEnv(rows[0].customerPhone)).toBe(true);
    expect(rows[0].phoneIndex).toBe(customerPhoneIndex(PHONE));
    expect(out.customerPhone).toBe(PHONE);
    expect(out).not.toHaveProperty('phoneIndex');

    // The staff socket gets the same presentation.
    const queue = gateway.emitQueueUpdate.mock.calls.at(-1)![1];
    expect(queue[0].customerPhone).toBe(PHONE);
    noCipher(queue);
    noCipher(await service.getActiveQueue('r-1'));
  });
});

describe('delivery rows', () => {
  it('createPendingDelivery seals the phone and address', async () => {
    const create = jest.fn(async ({ data }: any) => data);
    await createPendingDelivery(
      { delivery: { create } } as any,
      {
        businessId: 'r-1',
        orderId: 'o-1',
        customerName: 'Asha',
        customerPhone: ` ${PHONE} `,
        customerAddress: '12 MG Road, Pune',
        deliveryFee: 30,
      } as any,
    );
    const data = create.mock.calls[0][0].data;
    expect(isEnv(data.customerPhone)).toBe(true);
    expect(openText(data.customerPhone)).toBe(PHONE);
    expect(openText(data.customerAddress)).toBe('12 MG Road, Pune');
    expect(data.customerName).toBe('Asha');
    expect(data.deliveryFee).toBe(30);
  });
});

describe('legacy device tokens', () => {
  function setup(existing: Record<string, any>[] = []) {
    const rows = existing.map((r) => ({ ...r }));
    const prisma: any = {
      deviceToken: {
        updateMany: jest.fn(async () => ({ count: 0 })),
        upsert: jest.fn(async ({ create }: any) => {
          rows.push({ id: 'dt-1', active: true, ...create });
          return { id: 'dt-1', platform: create.platform, active: true };
        }),
        findMany: jest.fn(async () => rows),
      },
      notificationLog: {
        create: jest.fn(async ({ data }: any) => ({ id: 'log-1', ...data })),
      },
    };
    const pushQueue = { add: jest.fn() };
    const service = new NotificationService(
      prisma,
      {} as any,
      pushQueue as any,
      {} as any,
    );
    return { service, prisma, rows, pushQueue };
  }

  it('registers the token sealed, keyed by its hash, and returns no token', async () => {
    const { service, prisma, rows } = setup();
    const out = await service.registerDevice(
      'u-1',
      'r-1',
      'fcm-abc',
      'android',
    );
    expect(prisma.deviceToken.upsert.mock.calls[0][0].where).toEqual({
      userId_tokenHash: {
        userId: 'u-1',
        tokenHash: deviceTokenHash('fcm-abc'),
      },
    });
    expect(isEnv(rows[0].token)).toBe(true);
    expect(out).not.toHaveProperty('token');
  });

  it('sends with the opened token and logs only a hash prefix', async () => {
    const { service, prisma, pushQueue } = setup([
      {
        id: 'dt-1',
        token: sealText('fcm-abc'),
        tokenHash: deviceTokenHash('fcm-abc'),
        active: true,
      },
    ]);
    await service.sendPush('r-1', 'u-1', 'Hi', 'Body');
    expect(pushQueue.add.mock.calls[0][1].token).toBe('fcm-abc');
    const recipient =
      prisma.notificationLog.create.mock.calls[0][0].data.recipient;
    expect(recipient).toBe(`device:${deviceTokenHash('fcm-abc').slice(0, 12)}`);
  });

  it('deactivates by hash, or a pre-backfill plaintext row', async () => {
    const { service, prisma } = setup();
    await service.removeDevice('u-1', 'fcm-abc');
    expect(prisma.deviceToken.updateMany.mock.calls[0][0].where).toEqual({
      userId: 'u-1',
      OR: [
        { tokenHash: deviceTokenHash('fcm-abc') },
        { token: 'fcm-abc', tokenHash: null },
      ],
    });
  });
});

describe('order status SMS', () => {
  it('opens the sealed phone only to send', async () => {
    const sendSms = jest.fn().mockResolvedValue({ id: 'log-1' });
    const listener = new OrderNotificationListener({
      queueSms: sendSms,
    } as any);
    await listener.handleStatusChanged(
      new OrderStatusChangedEvent('biz-1', 'ord-1', 'preparing', 'ready', {
        orderNumber: 'A1',
        orderChannel: 'online',
        orderType: 'takeaway',
        customerInfo: sealContact({
          name: 'Asha',
          phone: PHONE,
          trackingToken: 't',
        }),
      }),
    );
    // Opened only to mask into the history row; the job carries ids.
    expect(sendSms.mock.calls[0][1].recipient).toBe(PHONE);
    expect(sendSms.mock.calls[0][1].refs).toEqual({
      orderId: 'ord-1',
      status: 'ready',
    });
  });
});

describe('reservations', () => {
  it('stores the phone blind index beside the sealed phone and never returns it', async () => {
    const created: any[] = [];
    const prisma: any = {
      reservation: {
        create: jest.fn(async ({ data }: any) => {
          created.push(data);
          return { id: 'res-1', ...data };
        }),
      },
    };
    const service = new ReservationService(prisma, {
      create: jest.fn(),
    } as any);
    const out = await service.create(
      'r-1',
      {
        customerName: 'Asha',
        customerPhone: PHONE,
        customerEmail: 'a@b.co',
        partySize: 2,
        reservationDate: '2030-01-01',
        reservationTime: '19:00',
      } as any,
      'u-1',
    );
    expect(isEnv(created[0].customerPhone)).toBe(true);
    expect(isEnv(created[0].customerEmail)).toBe(true);
    expect(created[0].phoneIndex).toBe(customerPhoneIndex(PHONE));
    expect(out.customerPhone).toBe(PHONE);
    expect(out.customerEmail).toBe('a@b.co');
    expect(out).not.toHaveProperty('phoneIndex');
  });
});

describe('receipts', () => {
  function setup(customerInfo: Record<string, unknown>) {
    const order = {
      id: 'o-1',
      businessId: 'r-1',
      orderNumber: 'ORD-1',
      invoiceNumber: 'INV2627/000123',
      createdAt: new Date('2026-10-17T10:00:00Z'),
      customerInfo,
      pricing: {
        subtotal: 500,
        taxes: [{ name: 'CGST', amount: 12.5 }],
        total: 525,
      },
      taxRegime: 'regular',
      channel: null,
      orderItems: [
        { name: 'Thali', quantity: 1, unitPrice: 500, totalPrice: 500 },
      ],
      payments: [{ id: 'p-1', method: 'upi', amount: 525 }],
      business: {
        name: 'Cafe',
        address: {},
        contact: {},
        businessInfo: { gstin: '27ABCDE1234F1Z5' },
      },
    };
    const created: any[] = [];
    const prisma: any = {
      order: { findFirst: jest.fn(async () => order) },
      // CQ-26: the points line reads the bill's earn rows (none here).
      loyaltyTransaction: { findMany: jest.fn(async () => []) },
      receiptDelivery: {
        create: jest.fn(async ({ data }: any) => {
          created.push(data);
          return { id: 'rd-1', ...data };
        }),
      },
    };
    const pdf = {
      generateInvoice: jest.fn(async (_data: unknown) => Buffer.from('pdf')),
    };
    const mail = { send: jest.fn(async (_m: { to: string }) => undefined) };
    const service = new ReceiptDeliveryService(prisma, mail as any, pdf as any);
    return { service, pdf, mail, created };
  }

  it('the invoice is identical for a sealed and a plaintext order; the recipient is sealed and shown masked', async () => {
    const plainInfo = { name: 'Asha', phone: PHONE };
    const plain = setup(plainInfo);
    await plain.service.sendReceipt(
      'r-1',
      'o-1',
      'email',
      'asha@example.com',
      'u-1',
    );
    const sealed = setup(sealContact(plainInfo));
    const out = await sealed.service.sendReceipt(
      'r-1',
      'o-1',
      'email',
      'asha@example.com',
      'u-1',
    );

    expect(sealed.pdf.generateInvoice.mock.calls[0][0]).toEqual(
      plain.pdf.generateInvoice.mock.calls[0][0],
    );
    // CQ-16: the invoice carries the last four digits only, never the number.
    expect(sealed.pdf.generateInvoice.mock.calls[0][0]).toMatchObject({
      customerName: 'Asha',
      customerPhone: `******${PHONE.slice(-4)}`,
      invoiceNumber: 'INV2627/000123',
      total: 525,
    });
    expect(sealed.mail.send.mock.calls[0][0].to).toBe('asha@example.com');
    expect(isEnv(sealed.created[0].recipient)).toBe(true);
    expect(out.recipient).not.toContain('asha@example.com');
    noCipher(out);
  });

  it('a provider error quoting the address is stored and logged masked', async () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const { service, mail, created } = setup(sealContact({ name: 'A' }));
    mail.send.mockRejectedValueOnce(
      new Error('550 <asha@example.com> rejected; also cc bob@corp.in'),
    );
    await service.sendReceipt('r-1', 'o-1', 'email', 'asha@example.com', 'u-1');
    expect(created[0].status).toBe('failed');
    expect(created[0].error).not.toContain('asha@example.com');
    expect(created[0].error).not.toContain('bob@corp.in');
    expect(created[0].error).toContain('550');
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
      'asha@example.com',
    );
  });
});

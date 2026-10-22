/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-unused-vars -- hand-built async mocks are untyped */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { NotFoundException } from '@nestjs/common';
import { signGuestUnsubscribeToken } from 'src/lib/notify/guest-unsubscribe-token';
import { GuestNotifyPrefsService } from './guest-notify-prefs.service';

/**
 * CX10 account notification switches: only the off switches are stored, the
 * email is masked and only offered when verified, and the one-click link
 * turns review reply emails off (and nothing else), refusing any token that
 * isn't a valid reviewReplies one with the same 404.
 */

const EC = 'ec-1';
const saved = process.env.UNSUBSCRIBE_TOKEN_KEY;
beforeAll(() => {
  process.env.UNSUBSCRIBE_TOKEN_KEY = 'unsubscribe-test-key-0123456789';
});
afterAll(() => {
  if (saved === undefined) delete process.env.UNSUBSCRIBE_TOKEN_KEY;
  else process.env.UNSUBSCRIBE_TOKEN_KEY = saved;
});

function makeMocks(
  ec: any = {
    email: 'asha.kulkarni@example.com',
    emailVerified: true,
    notifyPrefs: null,
    deletionRequestedAt: null,
  },
) {
  const prisma = {
    endCustomer: {
      findUnique: jest.fn(async (..._a: any[]) => ec),
      update: jest.fn(async (..._a: any[]) => ({ id: EC })),
    },
  };
  const push = {
    config: jest.fn((..._a: any[]) => ({ enabled: true, vapidPublicKey: 'k' })),
    devices: jest.fn(async (..._a: any[]) => []),
  };
  const service = new GuestNotifyPrefsService(prisma as any, push as any);
  return { service, prisma, push };
}

describe('GuestNotifyPrefsService.update', () => {
  it('stores only the off switches (compact), keyed by the account id', async () => {
    const { service, prisma } = makeMocks();
    await service.update(EC, {
      orders: { email: false, push: true, sms: true },
      bookings: { email: true, push: true, sms: false },
      reviewReplies: { email: true, push: true },
    });
    expect(prisma.endCustomer.update).toHaveBeenCalledWith({
      where: { id: EC },
      data: {
        notifyPrefs: { orders: { email: false }, bookings: { sms: false } },
      },
      select: { id: true },
    });
  });

  it('all on stores an empty object; a channel a type cannot use is dropped', async () => {
    const { service, prisma } = makeMocks();
    await service.update(EC, {
      orders: {},
      bookings: {},
      reviewReplies: { sms: false },
    });
    expect(prisma.endCustomer.update.mock.calls[0][0].data.notifyPrefs).toEqual(
      {},
    );
  });
});

describe('GuestNotifyPrefsService.settings', () => {
  it('masks a verified email and spells out every switch', async () => {
    const { service } = makeMocks({
      email: 'asha.kulkarni@example.com',
      emailVerified: true,
      notifyPrefs: { orders: { push: false } },
    });
    const s = await service.settings(EC);
    expect(s.email.available).toBe(true);
    expect(s.email.address).not.toBeNull();
    expect(s.email.address).not.toBe('asha.kulkarni@example.com');
    expect(s.email.address).not.toContain('kulkarni');
    expect(s.prefs).toEqual({
      orders: { email: true, push: false, sms: true },
      bookings: { email: true, push: true, sms: true },
      reviewReplies: { email: true, push: true },
    });
    expect(s.push.available).toBe(true);
  });

  it('an unverified email is not available and not shown', async () => {
    const { service } = makeMocks({
      email: 'asha@example.com',
      emailVerified: false,
      notifyPrefs: null,
    });
    const s = await service.settings(EC);
    expect(s.email).toEqual({ available: false, address: null });
  });

  it('no email at all → not available', async () => {
    const { service } = makeMocks({
      email: null,
      emailVerified: true,
      notifyPrefs: null,
    });
    expect((await service.settings(EC)).email).toEqual({
      available: false,
      address: null,
    });
  });

  it('unknown account → 404', async () => {
    const { service } = makeMocks(null);
    await expect(service.settings(EC)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('GuestNotifyPrefsService.unsubscribe', () => {
  it('flips reviewReplies.email off and keeps the other off switches', async () => {
    const { service, prisma } = makeMocks({
      notifyPrefs: { orders: { sms: false } },
      deletionRequestedAt: null,
    });
    const token = signGuestUnsubscribeToken({
      endCustomerId: EC,
      type: 'reviewReplies',
    });
    await expect(service.unsubscribe(token)).resolves.toEqual({
      type: 'reviewReplies',
    });
    expect(prisma.endCustomer.findUnique.mock.calls[0][0]).toMatchObject({
      where: { id: EC },
    });
    expect(prisma.endCustomer.update).toHaveBeenCalledWith({
      where: { id: EC },
      data: {
        notifyPrefs: {
          orders: { sms: false },
          reviewReplies: { email: false },
        },
      },
      select: { id: true },
    });
  });

  it('a tampered token → 404, nothing written', async () => {
    const { service, prisma } = makeMocks();
    const token = signGuestUnsubscribeToken({
      endCustomerId: EC,
      type: 'reviewReplies',
    });
    const tampered = token.slice(0, -2) + (token.endsWith('AA') ? 'BB' : 'AA');
    await expect(service.unsubscribe(tampered)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.endCustomer.update).not.toHaveBeenCalled();
  });

  it('another version → 404', async () => {
    const { service, prisma } = makeMocks();
    const token = signGuestUnsubscribeToken({
      endCustomerId: EC,
      type: 'reviewReplies',
    }).replace(/^g1\./, 'u1.');
    await expect(service.unsubscribe(token)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.endCustomer.findUnique).not.toHaveBeenCalled();
  });

  it('a valid token of the wrong type (orders) → 404', async () => {
    const { service, prisma } = makeMocks();
    const token = signGuestUnsubscribeToken({
      endCustomerId: EC,
      type: 'orders',
    });
    await expect(service.unsubscribe(token)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.endCustomer.update).not.toHaveBeenCalled();
  });

  it('an erased / unknown account → the same 404', async () => {
    const { service, prisma } = makeMocks(null);
    const token = signGuestUnsubscribeToken({
      endCustomerId: EC,
      type: 'reviewReplies',
    });
    await expect(service.unsubscribe(token)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.endCustomer.update).not.toHaveBeenCalled();
  });
});

/* eslint-disable @typescript-eslint/no-unsafe-member-access -- hand-built prisma mock */
import 'reflect-metadata';
import { Prisma } from '@prisma/client';
import { LoyaltyService, guestLedgerKind } from './loyalty.service';
import { UpdateLoyaltySettingsDto } from './dto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

/**
 * The guest's own view of a programme (CX13, consumer-pages-plan v2 §9).
 *
 * What this proves:
 *  - every read is scoped by the business AND the guest's own customer row;
 *  - the value, tier progress and "can use now" come from the server's
 *    settings and the same rounding as the till (`redemptionValue`);
 *  - staff text (descriptions, who adjusted) never reaches the guest, and
 *    erasure rows are skipped;
 *  - feature off or no account: null (the account page drops the business);
 *  - the "show points on guest pages" switch defaults on and is display only.
 */

const BIZ = 'r-1';
const TIERS = [
  {
    id: 't-s',
    name: 'Silver',
    minPoints: 0,
    multiplier: new Prisma.Decimal(1),
  },
  {
    id: 't-g',
    name: 'Gold',
    minPoints: 2000,
    multiplier: new Prisma.Decimal('1.5'),
  },
];

const makePrisma = (
  opts: {
    loyalty?: Record<string, unknown>;
    features?: string[];
    account?: Record<string, unknown> | null;
    ledger?: Array<Record<string, unknown>>;
  } = {},
) => {
  const account =
    opts.account === null
      ? null
      : {
          id: 'la-1',
          restaurantId: BIZ,
          customerId: 'c-1',
          points: 1234,
          lifetimePoints: 1500,
          tierId: null,
          lastRedeemedOn: null,
          ...opts.account,
        };
  return {
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        settings: {
          loyalty: {
            enabled: true,
            pointsPerUnit: 1,
            redemptionRate: 0.1,
            minimumRedemption: 100,
            ...opts.loyalty,
          },
        },
        timezone: 'Asia/Kolkata',
        enabledFeatures: opts.features ?? ['loyalty'],
      }),
    },
    customer: { findFirst: jest.fn().mockResolvedValue({ id: 'c-1' }) },
    loyaltyAccount: { findFirst: jest.fn().mockResolvedValue(account) },
    loyaltyTier: { findMany: jest.fn().mockResolvedValue(TIERS) },
    loyaltyTransaction: {
      findMany: jest.fn((args: { take?: number; where?: unknown }) =>
        // The guest ledger read takes ten; the FIFO scans read more or all.
        Promise.resolve(args.take === 10 ? (opts.ledger ?? []) : []),
      ),
    },
    order: {
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'o-1', orderNumber: 'ON-0042' }]),
    },
  };
};

describe('LoyaltyService.getGuestView (CX13)', () => {
  it('scopes every read by the business and the guest row', async () => {
    const prisma = makePrisma({
      ledger: [
        {
          id: 'lt-1',
          type: 'earn',
          sourceType: 'order',
          points: 250,
          orderId: 'o-1',
          createdAt: new Date('2026-10-20T10:00:00Z'),
        },
      ],
    });
    const service = new LoyaltyService(prisma as any);
    await service.getGuestView(BIZ, 'c-1');

    expect(prisma.customer.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'c-1', restaurantId: BIZ } }),
    );
    for (const call of prisma.loyaltyAccount.findFirst.mock.calls) {
      expect(call[0].where).toEqual({ restaurantId: BIZ, customerId: 'c-1' });
    }
    expect(prisma.loyaltyTier.findMany.mock.calls[0][0].where).toEqual({
      restaurantId: BIZ,
    });
    const ledgerCall = prisma.loyaltyTransaction.findMany.mock.calls.find(
      (c: any[]) => c[0].take === 10,
    );
    expect((ledgerCall as any[])[0].where).toMatchObject({
      loyaltyAccountId: 'la-1',
      restaurantId: BIZ,
      type: { not: 'erase' },
    });
    expect(ledgerCall[0].take).toBe(10);
    expect(prisma.order.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ['o-1'] },
      restaurantId: BIZ,
    });
  });

  it('values, tier progress and redeem rules come from the server', async () => {
    const service = new LoyaltyService(makePrisma() as any);
    const v = await service.getGuestView(BIZ, 'c-1');
    expect(v).toMatchObject({
      active: true,
      showOnGuestPages: true,
      points: 1234,
      pointsValue: 123.4,
      lifetimePoints: 1500,
      tier: { name: 'Silver', minPoints: 0, multiplier: 1 },
      nextTier: { name: 'Gold', minPoints: 2000, pointsToGo: 500 },
      progress: 0.75,
      earn: { pointsPerUnit: 1, multiplier: 1 },
      redeem: {
        enabled: true,
        rate: 0.1,
        minimumPoints: 100,
        maxPctOfBill: 50,
        oncePerDay: false,
        canRedeemNow: true,
        pointsToMinimum: 0,
      },
    });
  });

  it('says how many points are still needed below the minimum', async () => {
    const service = new LoyaltyService(
      makePrisma({ account: { points: 60, lifetimePoints: 60 } }) as any,
    );
    const v = await service.getGuestView(BIZ, 'c-1');
    expect(v?.redeem).toMatchObject({
      canRedeemNow: false,
      pointsToMinimum: 40,
    });
    expect(v?.pointsValue).toBe(6);
  });

  it('a paused programme still shows the balance, but nothing to use and no guest-page line', async () => {
    const service = new LoyaltyService(
      makePrisma({ loyalty: { enabled: false } }) as any,
    );
    const v = await service.getGuestView(BIZ, 'c-1');
    expect(v).toMatchObject({
      active: false,
      showOnGuestPages: false,
      points: 1234,
      redeem: { enabled: false, canRedeemNow: false },
    });
  });

  it('paying with points off: nothing to use, whatever the balance', async () => {
    const service = new LoyaltyService(
      makePrisma({ loyalty: { redemption: { enabled: false } } }) as any,
    );
    const v = await service.getGuestView(BIZ, 'c-1');
    expect(v?.redeem).toMatchObject({ enabled: false, canRedeemNow: false });
    expect(v?.active).toBe(true);
  });

  it('honours "show points on guest pages" off', async () => {
    const service = new LoyaltyService(
      makePrisma({ loyalty: { showOnGuestPages: false } }) as any,
    );
    const v = await service.getGuestView(BIZ, 'c-1');
    expect(v?.showOnGuestPages).toBe(false);
    expect(v?.active).toBe(true);
  });

  it('the top tier has no progress', async () => {
    const service = new LoyaltyService(
      makePrisma({ account: { lifetimePoints: 9000 } }) as any,
    );
    const v = await service.getGuestView(BIZ, 'c-1');
    expect(v?.tier?.name).toBe('Gold');
    expect(v?.nextTier).toBeNull();
    expect(v?.progress).toBeNull();
    expect(v?.earn.multiplier).toBe(1.5);
  });

  it('null when the loyalty feature is off, without reading the account', async () => {
    const prisma = makePrisma({ features: [] });
    const service = new LoyaltyService(prisma as any);
    await expect(service.getGuestView(BIZ, 'c-1')).resolves.toBeNull();
    expect(prisma.loyaltyAccount.findFirst).not.toHaveBeenCalled();
  });

  it('null when the guest has no account here (a GET never creates one)', async () => {
    const service = new LoyaltyService(makePrisma({ account: null }) as any);
    await expect(service.getGuestView(BIZ, 'c-1')).resolves.toBeNull();
  });

  it('recent moves carry no staff text, only kind, points and order number', async () => {
    const service = new LoyaltyService(
      makePrisma({
        ledger: [
          {
            id: 'lt-2',
            type: 'redeem',
            sourceType: 'order',
            points: -100,
            orderId: 'o-1',
            createdAt: new Date('2026-10-21T10:00:00Z'),
          },
          {
            id: 'lt-1',
            type: 'adjust',
            sourceType: 'manual',
            points: 50,
            orderId: null,
            createdAt: new Date('2026-10-20T10:00:00Z'),
          },
        ],
      }) as any,
    );
    const v = await service.getGuestView(BIZ, 'c-1');
    expect(v?.recent).toEqual([
      {
        id: 'lt-2',
        at: '2026-10-21T10:00:00.000Z',
        kind: 'used',
        points: -100,
        orderNumber: 'ON-0042',
      },
      {
        id: 'lt-1',
        at: '2026-10-20T10:00:00.000Z',
        kind: 'adjusted',
        points: 50,
        orderNumber: null,
      },
    ]);
    for (const r of v.recent) {
      expect(r).not.toHaveProperty('description');
      expect(r).not.toHaveProperty('actorName');
      expect(r).not.toHaveProperty('createdBy');
    }
  });

  it('maps ledger types to guest words', () => {
    expect(guestLedgerKind('earn', 'order')).toBe('earned');
    expect(guestLedgerKind('earn', 'promotion')).toBe('bonus');
    expect(guestLedgerKind('earn', 'referral')).toBe('bonus');
    expect(guestLedgerKind('redeem', 'order')).toBe('used');
    expect(guestLedgerKind('redeem_release', 'order')).toBe('returned');
    expect(guestLedgerKind('reverse', 'order')).toBe('reversed');
    expect(guestLedgerKind('expire', 'expiry')).toBe('expired');
    expect(guestLedgerKind('merge_in', 'merge')).toBe('moved');
    expect(guestLedgerKind('adjust', 'manual')).toBe('adjusted');
  });
});

describe('"show points on guest pages" setting (CX13)', () => {
  it('defaults on for a business that never saved it', async () => {
    const prisma = makePrisma();
    const service = new LoyaltyService(prisma as any);
    const s = await service.getSettings(BIZ);
    expect(s.showOnGuestPages).toBe(true);
  });

  it('the DTO takes a boolean only', async () => {
    const ok = await validate(
      plainToInstance(UpdateLoyaltySettingsDto, { showOnGuestPages: false }),
    );
    expect(ok).toHaveLength(0);
    const bad = await validate(
      plainToInstance(UpdateLoyaltySettingsDto, { showOnGuestPages: 'yes' }),
    );
    expect(bad.map((e) => e.property)).toContain('showOnGuestPages');
  });
});

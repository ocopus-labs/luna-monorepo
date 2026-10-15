import { ConflictException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AnonymizationService,
  DELETION_GRACE_PERIOD_DAYS,
  deletionScheduledFor,
} from './anonymization.service';
import { DataRetentionService } from './data-retention.service';

/** The rejection of `p`, typed for assertions; fails if `p` resolves. */
const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

/**
 * Account deletion (BE-12, PRD 01 AUTH-FR-25..27). Proves the owned-business
 * rule (owner of record, owner member, founding owner of an active franchise)
 * refuses with a stable code and lists the blockers, that a repeat request
 * keeps the original date, that the response carries the schedule, and that the
 * retention cron never anonymises someone who owns a business by then.
 */
const DAY = 24 * 60 * 60 * 1000;
/** `expect.any(Date)` without leaking `any` into the object literals. */
const ANY_DATE: unknown = expect.any(Date);

function makePrisma(opts: {
  businesses?: { id: string; name: string; slug: string }[];
  franchises?: { id: string; name: string; slug: string }[];
  deletionRequestedAt?: Date | null;
}) {
  return {
    restaurant: {
      findMany: jest.fn().mockResolvedValue(opts.businesses ?? []),
    },
    franchise: {
      findMany: jest.fn().mockResolvedValue(opts.franchises ?? []),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        deletionRequestedAt: opts.deletionRequestedAt ?? null,
      }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
}

describe('AnonymizationService.findDeletionBlockers', () => {
  it('queries non-deleted businesses owned by record or by an active owner membership', async () => {
    const prisma = makePrisma({});
    const service = new AnonymizationService(prisma as never);

    await service.findDeletionBlockers('u-1');

    expect(prisma.restaurant.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { not: 'deleted' },
          OR: [
            { ownerId: 'u-1' },
            {
              businessUsers: {
                some: {
                  userId: 'u-1',
                  role: 'restaurant_owner',
                  status: 'active',
                },
              },
            },
          ],
        },
        select: { id: true, name: true, slug: true },
      }),
    );
  });

  it('counts only active franchises the user founded', async () => {
    const prisma = makePrisma({});
    const service = new AnonymizationService(prisma as never);

    await service.findDeletionBlockers('u-1');

    expect(prisma.franchise.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { ownerId: 'u-1', status: 'active' },
      }),
    );
  });
});

describe('AnonymizationService.requestDeletion', () => {
  it('refuses with ACCOUNT_OWNS_BUSINESSES and lists the owned businesses', async () => {
    const biz = { id: 'b-1', name: 'Acme Foods', slug: 'acme-foods' };
    const prisma = makePrisma({ businesses: [biz] });
    const service = new AnonymizationService(prisma as never);

    const err = await rejectionOf(service.requestDeletion('u-1'));

    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getStatus()).toBe(409);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({
        code: 'ACCOUNT_OWNS_BUSINESSES',
        details: { businesses: [biz], franchises: [] },
      }),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('refuses the founding owner of an active franchise with no direct business', async () => {
    const fr = { id: 'f-1', name: 'Chain Co', slug: 'chain-co' };
    const prisma = makePrisma({ franchises: [fr] });
    const service = new AnonymizationService(prisma as never);

    const err = await rejectionOf(service.requestDeletion('u-1'));

    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toEqual(
      expect.objectContaining({
        code: 'ACCOUNT_OWNS_BUSINESSES',
        details: { businesses: [], franchises: [fr] },
      }),
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('records the request and returns the date it will be carried out', async () => {
    const prisma = makePrisma({});
    const service = new AnonymizationService(prisma as never);
    const before = Date.now();

    const res = await service.requestDeletion('u-1');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { deletionRequestedAt: ANY_DATE },
    });
    const requested = res.deletionRequestedAt;
    if (!requested) throw new Error('expected deletionRequestedAt');
    expect(requested.getTime()).toBeGreaterThanOrEqual(before);
    expect(res.deletionScheduledFor).toEqual(
      new Date(requested.getTime() + DELETION_GRACE_PERIOD_DAYS * DAY),
    );
    // Accurate copy: a grace period the user can cancel, not "permanent" and
    // not "contact support".
    expect(res.message).toContain('30-day grace period');
    expect(res.message).toContain('cancel');
    expect(res.message).not.toMatch(
      /contact support|permanent|cannot be undone/i,
    );
  });

  it('keeps the original date on a repeat request', async () => {
    const first = new Date('2026-10-01T10:00:00Z');
    const prisma = makePrisma({ deletionRequestedAt: first });
    const service = new AnonymizationService(prisma as never);

    const res = await service.requestDeletion('u-1');

    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(res.deletionRequestedAt).toEqual(first);
    expect(res.deletionScheduledFor).toEqual(new Date('2026-10-31T10:00:00Z'));
  });
});

describe('AnonymizationService.cancelDeletion', () => {
  it('clears the request and reports no schedule', async () => {
    const prisma = makePrisma({});
    const service = new AnonymizationService(prisma as never);

    const res = await service.cancelDeletion('u-1');

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { deletionRequestedAt: null },
    });
    expect(res).toEqual(
      expect.objectContaining({
        deletionRequestedAt: null,
        deletionScheduledFor: null,
      }),
    );
  });
});

describe('deletionScheduledFor', () => {
  it('is the request time plus the grace period', () => {
    expect(deletionScheduledFor(new Date('2026-01-01T00:00:00Z'))).toEqual(
      new Date('2026-01-31T00:00:00Z'),
    );
  });
});

describe('DataRetentionService — deletion sweep', () => {
  function makeRetention(blockers: {
    businesses: unknown[];
    franchises: unknown[];
  }) {
    const prisma = {
      verification: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      webhookEvent: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      qrBlock: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      notificationRecipient: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      teamInvitation: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'u-1' }]),
      },
    };
    const anonymization = {
      findDeletionBlockers: jest.fn().mockResolvedValue(blockers),
      anonymizeUser: jest.fn().mockResolvedValue(undefined),
    };
    const service = new DataRetentionService(
      prisma as never,
      anonymization as never,
    );
    return { service, prisma, anonymization };
  }

  it('anonymises a user past the grace period who owns nothing', async () => {
    const { service, prisma, anonymization } = makeRetention({
      businesses: [],
      franchises: [],
    });

    await service.executeRetentionPolicies();

    const where: unknown = expect.objectContaining({
      deletionRequestedAt: { lt: ANY_DATE },
      NOT: { email: { endsWith: '@redacted.local' } },
    });
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where }),
    );
    expect(anonymization.anonymizeUser).toHaveBeenCalledWith('u-1');
  });

  it('purges team invitations that ended more than 90 days ago (BE-TEAM-06)', async () => {
    const { service, prisma } = makeRetention({
      businesses: [],
      franchises: [],
    });

    await service.executeRetentionPolicies();

    const [[args]] = prisma.teamInvitation.deleteMany.mock.calls as unknown as [
      [{ where: { OR: Record<string, unknown>[] } }],
    ];
    expect(args.where.OR).toEqual([
      { status: { in: ['cancelled', 'expired'] }, updatedAt: { lt: ANY_DATE } },
      { status: 'pending', expiresAt: { lt: ANY_DATE } },
    ]);
  });

  it('skips a user who has come to own a business during the grace period', async () => {
    const { service, anonymization } = makeRetention({
      businesses: [{ id: 'b-1', name: 'Acme', slug: 'acme' }],
      franchises: [],
    });

    await service.executeRetentionPolicies();

    expect(anonymization.anonymizeUser).not.toHaveBeenCalled();
  });
});

describe('AnonymizationService.anonymizeUser — team invitations', () => {
  it('cancels pending invitations to the address and redacts the email', async () => {
    const tx = {
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'u-1', email: 'Priya@X.test' }),
        update: jest.fn().mockResolvedValue({}),
      },
      notificationRecipient: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      teamInvitation: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      restaurant: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { updateMany: jest.fn() },
      devicePinUser: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $executeRaw: jest.fn().mockResolvedValue(0),
      session: { deleteMany: jest.fn() },
      account: { deleteMany: jest.fn() },
      auditLog: { updateMany: jest.fn() },
      syncCommand: { updateMany: jest.fn() },
    };
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const service = new AnonymizationService(prisma as never);

    await service.anonymizeUser('u-1');

    // Their daily summary recipients go too: nothing more is sent (R7).
    expect(tx.notificationRecipient.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    // OFF-03a: synced offline commands they captured lose their user id.
    expect(tx.syncCommand.updateMany).toHaveBeenCalledWith({
      where: { actorUserId: 'u-1' },
      data: { actorUserId: expect.stringMatching(/^REDACTED-/) },
    });

    const calls = tx.teamInvitation.updateMany.mock.calls as unknown as [
      { where: Record<string, unknown>; data: Record<string, unknown> },
    ][];
    expect(calls[0][0]).toEqual({
      where: { email: 'priya@x.test', status: 'pending' },
      data: { status: 'cancelled', cancelledAt: ANY_DATE },
    });
    expect(calls[1][0].where).toEqual({
      OR: [{ email: 'priya@x.test' }, { acceptedByUserId: 'u-1' }],
    });
    expect(calls[1][0].data).toEqual({
      email: expect.stringMatching(/^deleted-[0-9a-f]+@redacted\.local$/),
      message: null,
    });
    // Before the user's own email is overwritten.
    expect(
      tx.teamInvitation.updateMany.mock.invocationCallOrder[1],
    ).toBeLessThan(tx.user.update.mock.invocationCallOrder[0]);
  });
});

describe('AnonymizationService.anonymizeUser — owner customers (BE-CUS-13)', () => {
  /**
   * The old path wrote ONE `REDACTED-<hash>` phone into every customer row
   * with a single `customer.updateMany`, which violated the per-business phone
   * unique and rolled the whole erasure back as soon as a business had two
   * customers. The mock passed because it never enforced the constraint. What
   * matters is that the placeholder is computed per row in SQL, so assert the
   * statement, not a mock's return value.
   */
  function makeTx(businessIds: string[]) {
    return {
      user: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ id: 'u-1', email: 'o@x.test' }),
        update: jest.fn().mockResolvedValue({}),
      },
      notificationRecipient: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      teamInvitation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      restaurant: {
        findMany: jest
          .fn()
          .mockResolvedValue(businessIds.map((id) => ({ id }))),
      },
      customer: { updateMany: jest.fn() },
      order: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'o-1', restaurantId: 'r-1' },
          { id: 'o-2', restaurantId: 'r-2' },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      payment: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      delivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      receiptDelivery: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      $executeRaw: jest.fn().mockResolvedValue(6),
      devicePinUser: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      session: { deleteMany: jest.fn() },
      account: { deleteMany: jest.fn() },
      auditLog: { updateMany: jest.fn() },
      syncCommand: { updateMany: jest.fn() },
    };
  }
  const run = async (tx: ReturnType<typeof makeTx>) => {
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    await new AnonymizationService(prisma as never).anonymizeUser('u-1');
  };

  it('two businesses: one per-row md5 erase over both, never a shared placeholder', async () => {
    const tx = makeTx(['r-1', 'r-2']);

    await run(tx);

    // No shared-value updateMany on customers any more.
    expect(tx.customer.updateMany).not.toHaveBeenCalled();
    const all = tx.$executeRaw.mock.calls.map((call: unknown[]) => {
      const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
      return Prisma.sql(strings, ...(values as Prisma.Sql[]));
    });
    const erases = all.filter((x: Prisma.Sql) => x.text.includes('md5("id")'));
    expect(erases).toHaveLength(1);
    const q = erases[0];
    // Consent is withdrawn and points zeroed for the same businesses first.
    expect(
      all.some((x: Prisma.Sql) => x.text.includes('"customer_consents"')),
    ).toBe(true);
    expect(
      all.some((x: Prisma.Sql) => x.text.includes('"loyalty_accounts"')),
    ).toBe(true);
    expect(q.text).toContain(`"phone" = 'REDACTED-' || md5("id")`);
    expect(q.text).toMatch(/WHERE "restaurant_id" IN \(\$\d+,\$\d+\)/);
    expect(q.values).toEqual(expect.arrayContaining(['r-1', 'r-2']));
    // The per-row expression is the only phone value; nothing user-derived.
    expect(
      q.values.filter((v) => typeof v === 'string' && v.startsWith('REDACTED')),
    ).toEqual([]);
  });

  it('redacts order/payment copies for those businesses before the customer rows', async () => {
    const tx = makeTx(['r-1', 'r-2']);

    await run(tx);

    expect(tx.order.findMany.mock.calls[0][0]).toMatchObject({
      where: {
        restaurantId: { in: ['r-1', 'r-2'] },
        customerId: { not: null },
      },
    });
    expect(tx.order.updateMany.mock.calls[0][0]).toMatchObject({
      where: { restaurantId: { in: ['r-1', 'r-2'] } },
      data: {
        customerInfo: { name: 'Erased customer' },
        deliveryAddress: null,
      },
    });
    expect(tx.order.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$executeRaw.mock.invocationCallOrder[0],
    );
  });

  it('owns no business: no customer erase at all', async () => {
    const tx = makeTx([]);
    await run(tx);
    // Only the offline-grant name redaction runs as raw SQL; no customer erase.
    const texts = tx.$executeRaw.mock.calls.map((call: unknown[]) =>
      (call[0] as TemplateStringsArray).join('?'),
    );
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain('"offline_grants"');
    expect(tx.order.findMany).not.toHaveBeenCalled();
  });

  it('drops their device PIN registrations and their name from issued offline grants (OFF-02b)', async () => {
    const tx = makeTx([]);
    await run(tx);
    expect(tx.devicePinUser.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    const [strings, ...values] = tx.$executeRaw.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    const q = Prisma.sql(strings, ...(values as Prisma.Sql[]));
    expect(q.text).toContain('UPDATE "offline_grants"');
    expect(q.text).toContain('"Deleted User"');
    expect(q.values).toEqual(['u-1', JSON.stringify([{ uid: 'u-1' }])]);
  });
});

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

/** A `{ count: 0 }` mock for every erasure step a test doesn't look at. */
const counted = () => jest.fn().mockResolvedValue({ count: 0 });
function erasureDefaults<T extends object>(tx: T) {
  return {
    verification: { deleteMany: counted() },
    device: { updateMany: counted() },
    pushSubscription: { deleteMany: counted() },
    deviceToken: { deleteMany: counted() },
    apiKey: { updateMany: counted() },
    agentToolCall: { updateMany: counted() },
    agentSession: { deleteMany: counted() },
    agentFeedback: { deleteMany: counted() },
    agentConsent: { deleteMany: counted() },
    aiAllowanceLedger: { updateMany: counted() },
    twoFactor: { deleteMany: counted() },
    consentRecord: { updateMany: counted() },
    order: { updateMany: counted(), findMany: jest.fn().mockResolvedValue([]) },
    purchaseReceipt: { updateMany: counted() },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    franchise: { findMany: jest.fn().mockResolvedValue([]) },
    dataExportJob: { deleteMany: counted() },
    dataSubjectRequest: { updateMany: counted() },
    managerPin: { deleteMany: counted() },
    businessUser: { updateMany: counted() },
    franchiseUser: { updateMany: counted() },
    franchiseUserOutlet: { deleteMany: counted() },
    franchiseInvite: { updateMany: counted() },
    notificationLog: { updateMany: counted() },
    outboxEvent: { create: jest.fn().mockResolvedValue({}) },
    ...tx,
    user: {
      count: jest.fn().mockResolvedValue(0),
      ...((tx as { user?: object }).user ?? {}),
    },
  };
}

function makePrisma(opts: {
  businesses?: { id: string; name: string; slug: string }[];
  franchises?: { id: string; name: string; slug: string }[];
  deletionRequestedAt?: Date | null;
}) {
  const prisma = {
    business: {
      findMany: jest.fn().mockResolvedValue(opts.businesses ?? []),
    },
    franchise: {
      findMany: jest.fn().mockResolvedValue(opts.franchises ?? []),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({
        deletionRequestedAt: opts.deletionRequestedAt ?? null,
        email: 'u@x.test',
      }),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    dataSubjectRequest: {
      create: jest.fn().mockResolvedValue({ id: 'dsr-1' }),
      updateMany: counted(),
    },
  };
  return {
    ...prisma,
    $transaction: jest.fn((cb: (t: typeof prisma) => unknown) => cb(prisma)),
  };
}

describe('AnonymizationService.findDeletionBlockers', () => {
  it('queries non-deleted businesses owned by record or by an active owner membership', async () => {
    const prisma = makePrisma({});
    const service = new AnonymizationService(prisma as never);

    await service.findDeletionBlockers('u-1');

    expect(prisma.business.findMany).toHaveBeenCalledWith(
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
    // Audited without PII (compliance PR-1).
    const requestedRow: unknown = expect.objectContaining({
      action: 'user.deletion_requested',
      targetType: 'user',
      targetId: 'u-1',
      actorUserId: 'u-1',
    });
    expect(prisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: requestedRow,
    });
    // The ledger (compliance PR-4): a staff erasure request, in progress.
    expect(prisma.dataSubjectRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subjectKind: 'staff',
        subjectId: 'u-1',
        kind: 'erasure',
        channel: 'self_service',
        status: 'in_progress',
        receivedAt: ANY_DATE,
        dueAt: ANY_DATE,
      }),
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

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u-1', deletionRequestedAt: { not: null } },
      data: {
        deletionRequestedAt: null,
        deletionFailedAt: null,
        deletionFailure: null,
      },
    });
    const cancelledRow: unknown = expect.objectContaining({
      action: 'user.deletion_cancelled',
    });
    expect(prisma.platformAuditLog.create).toHaveBeenCalledWith({
      data: cancelledRow,
    });
    // The open erasure request is withdrawn in the ledger.
    expect(prisma.dataSubjectRequest.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        subjectKind: 'staff',
        subjectId: 'u-1',
        kind: 'erasure',
        status: { in: ['open', 'in_progress'] },
      }),
      data: expect.objectContaining({
        status: 'withdrawn',
        resolution: 'withdrawn',
      }),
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
      franchiseInvite: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: 'u-1' }]),
      },
    };
    const anonymization = {
      findDeletionBlockers: jest.fn().mockResolvedValue(blockers),
      anonymizeUser: jest.fn().mockResolvedValue(undefined),
      flagFailure: jest.fn().mockResolvedValue('DB_P2003'),
      retryPendingAvatars: jest
        .fn()
        .mockResolvedValue({ retried: 0, pending: 0 }),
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
      anonymizedAt: null,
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

    const res = await service.executeRetentionPolicies();

    expect(anonymization.anonymizeUser).not.toHaveBeenCalled();
    // Flagged on the account, not only logged (compliance PR-1).
    expect(anonymization.flagFailure).toHaveBeenCalledWith(
      'u-1',
      expect.objectContaining({ code: 'ACCOUNT_OWNS_BUSINESSES' }),
    );
    expect(res.erasure).toMatchObject({ due: 1, blocked: 1, anonymized: 0 });
  });

  it('a failed erasure is flagged on the account and counted, never only logged', async () => {
    const { service, anonymization } = makeRetention({
      businesses: [],
      franchises: [],
    });
    const fk = new Prisma.PrismaClientKnownRequestError('fk', {
      code: 'P2003',
      clientVersion: 'test',
    });
    anonymization.anonymizeUser.mockRejectedValueOnce(fk);

    const res = await service.executeRetentionPolicies();

    expect(anonymization.flagFailure).toHaveBeenCalledWith('u-1', fk);
    expect(res.erasure).toMatchObject({ due: 1, failed: 1, anonymized: 0 });
  });

  it('retries avatars still pending from an earlier run', async () => {
    const { service, anonymization } = makeRetention({
      businesses: [],
      franchises: [],
    });
    anonymization.retryPendingAvatars.mockResolvedValueOnce({
      retried: 2,
      pending: 1,
    });

    const res = await service.executeRetentionPolicies();

    expect(anonymization.retryPendingAvatars).toHaveBeenCalled();
    expect(res.erasure.avatarsPending).toBe(1);
  });
});

describe('AnonymizationService.anonymizeUser — team invitations', () => {
  it('cancels pending invitations to the address and redacts the email', async () => {
    const tx = erasureDefaults({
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
      business: { findMany: jest.fn().mockResolvedValue([]) },
      customer: { updateMany: jest.fn() },
      devicePinUser: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $executeRaw: jest.fn().mockResolvedValue(0),
      session: { deleteMany: jest.fn() },
      account: { deleteMany: jest.fn() },
      auditLog: { updateMany: jest.fn() },
      syncCommand: { updateMany: jest.fn() },
    });
    const prisma = {
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    const service = new AnonymizationService(prisma as never);

    await service.anonymizeUser('u-1');

    // Their daily summary recipients go too: nothing more is sent (R7).
    expect(tx.notificationRecipient.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    // Audit rows and synced offline commands keep the id: it names the
    // tombstone now. Rewriting audit_logs.user_id broke its foreign key and
    // rolled every erasure back (compliance PR-1, staff-erasure.e2e-spec).
    expect(tx.auditLog.updateMany).not.toHaveBeenCalled();
    expect(tx.syncCommand.updateMany).not.toHaveBeenCalled();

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

describe('AnonymizationService.anonymizeUser — compliance PR-1', () => {
  function tx(over: Record<string, unknown> = {}) {
    return erasureDefaults({
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'u-1',
          email: 'a@x.test',
          image: null,
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      notificationRecipient: { deleteMany: counted() },
      teamInvitation: { updateMany: counted() },
      business: { findMany: jest.fn().mockResolvedValue([]) },
      devicePinUser: { deleteMany: counted() },
      $executeRaw: jest.fn().mockResolvedValue(0),
      session: { deleteMany: counted() },
      account: { deleteMany: counted() },
      ...over,
    });
  }
  const run = (t: ReturnType<typeof tx>, cloudinary?: unknown) =>
    new AnonymizationService(
      {
        $transaction: jest.fn((cb: (x: unknown) => unknown) => cb(t)),
        user: t.user,
        platformAuditLog: t.platformAuditLog,
      } as never,
      cloudinary as never,
    ).anonymizeUser('u-1');

  it('re-checks ownership inside the transaction and erases nothing if it owns a business now', async () => {
    const t = tx({
      business: {
        findMany: jest
          .fn()
          .mockResolvedValue([{ id: 'b-1', name: 'Acme', slug: 'acme' }]),
      },
    });
    await expect(run(t)).rejects.toMatchObject({
      code: 'ACCOUNT_OWNS_BUSINESSES',
    });
    expect(t.user.update).not.toHaveBeenCalled();
    expect(t.$executeRaw).not.toHaveBeenCalled();
  });

  it('ends memberships, deletes manager PINs and erases the personal-data tables', async () => {
    const t = tx();
    await run(t);
    const where = { where: { userId: 'u-1' } };
    expect(t.managerPin.deleteMany).toHaveBeenCalledWith({
      where: { businessUser: { userId: 'u-1' } },
    });
    expect(t.businessUser.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', status: { not: 'removed' } },
      data: { status: 'removed', removedAt: ANY_DATE, deactivatedAt: ANY_DATE },
    });
    expect(t.twoFactor.deleteMany).toHaveBeenCalledWith(where);
    expect(t.pushSubscription.deleteMany).toHaveBeenCalledWith(where);
    expect(t.deviceToken.deleteMany).toHaveBeenCalledWith(where);
    expect(t.agentSession.deleteMany).toHaveBeenCalledWith(where);
    // Compliance PR-3: assistant agreements go with the account.
    expect(t.agentConsent.deleteMany).toHaveBeenCalledWith(where);
    expect(t.notificationLog.updateMany).toHaveBeenCalledWith({
      where: { recipientId: 'u-1', type: 'push' },
      data: { recipient: '[erased]' },
    });
    expect(t.consentRecord.updateMany).toHaveBeenCalledWith({
      ...where,
      data: { ipAddress: null, userAgent: null },
    });
    expect(t.purchaseReceipt.updateMany).toHaveBeenCalledWith({
      where: { receivedBy: 'u-1', receivedByName: { not: null } },
      data: { receivedByName: 'Deleted User' },
    });
    // Orders are renamed by raw SQL only; the order rows' money is untouched.
    expect(t.order.updateMany).not.toHaveBeenCalled();
  });

  it('deletes our own avatar asset after commit, but not one another account uses', async () => {
    const image =
      'https://res.cloudinary.com/luna/image/upload/v1/avatars/u1.jpg';
    const cloudinary = {
      cloudName: () => 'luna',
      isAvailable: () => true,
      destroyImage: jest.fn().mockResolvedValue(undefined),
    };
    const own = tx();
    own.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'a@x.test',
      image,
    });
    await run(own, cloudinary);
    expect(cloudinary.destroyImage).toHaveBeenCalledWith('avatars/u1');

    cloudinary.destroyImage.mockClear();
    const shared = tx();
    shared.user.findUnique.mockResolvedValue({
      id: 'u-1',
      email: 'a@x.test',
      image,
    });
    shared.user.count.mockResolvedValue(1);
    await run(shared, cloudinary);
    expect(cloudinary.destroyImage).not.toHaveBeenCalled();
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
    return erasureDefaults({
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
      business: {
        findMany: jest.fn((args: { where: { status?: unknown } }) =>
          Promise.resolve(
            args.where.status === 'deleted'
              ? businessIds.map((id) => ({ id }))
              : [],
          ),
        ),
      },
      customer: { updateMany: jest.fn() },
      estimate: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      order: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'o-1', businessId: 'r-1' },
          { id: 'o-2', businessId: 'r-2' },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      payment: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      delivery: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      einvoiceDocument: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      ewayBillDocument: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      receiptDelivery: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      reservation: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      waitlistEntry: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      $executeRaw: jest.fn().mockResolvedValue(6),
      devicePinUser: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
      session: { deleteMany: jest.fn() },
      account: { deleteMany: jest.fn() },
      auditLog: { updateMany: jest.fn() },
      syncCommand: { updateMany: jest.fn() },
    });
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
    expect(q.text).toMatch(/WHERE "business_id" IN \(\$\d+,\$\d+\)/);
    expect(q.values).toEqual(expect.arrayContaining(['r-1', 'r-2']));
    // The per-row expression is the only phone value; nothing user-derived.
    expect(
      q.values.filter((v) => typeof v === 'string' && v.startsWith('REDACTED')),
    ).toEqual([]);
  });

  it('redacts order/payment copies for those businesses before the customer rows', async () => {
    const tx = makeTx(['r-1', 'r-2']);

    await run(tx);

    // Every guest copy of those deleted businesses, walk-ins included (PR-2).
    expect(tx.order.findMany.mock.calls[0][0].where).toEqual({
      businessId: { in: ['r-1', 'r-2'] },
    });
    expect(tx.order.updateMany.mock.calls[0][0]).toMatchObject({
      where: { businessId: { in: ['r-1', 'r-2'] } },
      data: {
        customerInfo: { name: 'Erased customer' },
        deliveryAddress: null,
      },
    });
    expect(tx.order.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$executeRaw.mock.invocationCallOrder[0],
    );
    // Their reservations and waitlist entries go too (compliance PR-2).
    expect(tx.reservation.updateMany.mock.calls[0][0].where).toEqual({
      businessId: { in: ['r-1', 'r-2'] },
    });
    expect(tx.waitlistEntry.updateMany.mock.calls[0][0].where).toEqual({
      businessId: { in: ['r-1', 'r-2'] },
    });
  });

  it('owns no business: no customer erase at all', async () => {
    const tx = makeTx([]);
    await run(tx);
    // Only the staff-name redactions run as raw SQL (issued offline grants,
    // an open table session); no customer erase.
    const texts = tx.$executeRaw.mock.calls.map((call: unknown[]) =>
      (call[0] as TemplateStringsArray).join('?'),
    );
    expect(texts).toHaveLength(6);
    expect(texts[0]).toContain('"offline_grants"');
    // Staff name on the orders they took, without bumping updated_at.
    expect(texts[1]).toContain('UPDATE "orders" SET "staff_name"');
    expect(texts[1]).not.toContain('updated_at');
    // RX-05: the name on purchase bills they entered.
    expect(texts[2]).toContain('UPDATE "purchase_bills" SET "created_by_name"');
    // RX-06: and on the purchase returns (debit notes) they entered.
    expect(texts[3]).toContain(
      'UPDATE "purchase_returns" SET "created_by_name"',
    );
    // RX-07: and on the vendor payments they recorded.
    expect(texts[4]).toContain(
      'UPDATE "vendor_payments" SET "created_by_name"',
    );
    expect(texts[5]).toContain('UPDATE "tables"');
    expect(tx.order.findMany).not.toHaveBeenCalled();
  });

  it('queues the PostHog person delete as an outbox row inside the erasure transaction (PostHog plan PR 6)', async () => {
    const tx = makeTx([]);
    await run(tx);
    expect(tx.outboxEvent.create).toHaveBeenCalledTimes(1);
    expect(tx.outboxEvent.create).toHaveBeenCalledWith({
      data: {
        type: 'analytics.person_delete',
        payload: { distinctId: 'u-1' },
      },
    });
    // Written before the erasure's own audit row, in the same transaction.
    expect(tx.outboxEvent.create.mock.invocationCallOrder[0]).toBeLessThan(
      tx.platformAuditLog.create.mock.invocationCallOrder[0],
    );
  });

  it('an erasure refused inside the transaction writes no outbox row', async () => {
    const tx = makeTx([]);
    // Ownership gained since the cron's check: refused, rolled back.
    tx.business.findMany = jest.fn((args: { where: { status?: unknown } }) =>
      Promise.resolve(
        args.where.status === 'deleted'
          ? []
          : [{ id: 'r-9', name: 'Owned', slug: 'owned' }],
      ),
    ) as never;
    await expect(run(tx)).rejects.toThrow('owns a business');
    expect(tx.outboxEvent.create).not.toHaveBeenCalled();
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

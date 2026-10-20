import { HttpException } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { BUSINESS_ROLES_KEY } from 'src/lib/common';
import { closeDsr, openDsr } from 'src/lib/privacy';
import { AdminTwoFactorGuard } from 'src/modules/admin';
import {
  AdminLegalHoldController,
  AdminPrivacyRequestController,
  BusinessPrivacyRequestController,
  PublicPrivacyRequestController,
} from './privacy-request.controller';
import { PrivacyRequestService } from './privacy-request.service';

/**
 * The request ledger (compliance PR-4): deadlines (DPDP 90 d, GDPR 30 d),
 * the 75 % alert, the admin and owner queues and their scoping, status
 * changes, and the super admin's legal hold.
 */

const DAY = 86_400_000;

const rejectionOf = (p: Promise<unknown>): Promise<HttpException> =>
  p.then(
    () => {
      throw new Error('expected a rejection');
    },
    (e: unknown) => e as HttpException,
  );

function ledgerDb() {
  return {
    dataSubjectRequest: {
      create: jest.fn(async ({ data }: { data: object }) => data),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn().mockResolvedValue({ id: 'r-1' }),
    },
  };
}

describe('ledger helpers', () => {
  const now = new Date('2027-01-01T00:00:00Z');

  it('a DPDP request is due in 90 days, a GDPR one in 30, from receipt', async () => {
    const db = ledgerDb();
    const dpdp: any = await openDsr(
      db as never,
      {
        subjectKind: 'staff',
        subjectId: 'u-1',
        kind: 'access',
        channel: 'email',
      },
      now,
    );
    expect(dpdp.dueAt).toEqual(new Date(now.getTime() + 90 * DAY));
    expect(dpdp.status).toBe('open');
    expect(dpdp.reference).toMatch(/^DSR-20270101-[0-9A-F]{4}$/);
    const gdpr: any = await openDsr(
      db as never,
      {
        subjectKind: 'guest',
        kind: 'erasure',
        channel: 'email',
        regime: 'gdpr',
        receivedAt: new Date('2026-12-20T00:00:00Z'),
      },
      now,
    );
    expect(gdpr.dueAt).toEqual(new Date('2027-01-19T00:00:00Z'));
  });

  it('a public request awaiting its email check has no clock; a closed status gets closed_at', async () => {
    const db = ledgerDb();
    const pending: any = await openDsr(
      db as never,
      {
        subjectKind: 'unknown',
        kind: 'access',
        channel: 'web_form',
        status: 'pending_verification',
      },
      now,
    );
    expect(pending.receivedAt).toBeNull();
    expect(pending.dueAt).toBeNull();
    const done: any = await openDsr(
      db as never,
      {
        subjectKind: 'staff',
        kind: 'access',
        channel: 'self_service',
        status: 'completed',
      },
      now,
    );
    expect(done.closedAt).toEqual(now);
  });

  it('closeDsr only closes an open request, inside the given business', async () => {
    const db = ledgerDb();
    await closeDsr(
      db as never,
      'r-1',
      { status: 'completed', resolution: 'fulfilled' },
      { restaurantId: 'b-1' },
      now,
    );
    expect(db.dataSubjectRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'r-1',
        status: { in: ['open', 'in_progress'] },
        restaurantId: 'b-1',
      },
      data: { status: 'completed', resolution: 'fulfilled', closedAt: now },
    });
    db.dataSubjectRequest.updateMany.mockResolvedValue({ count: 0 });
    expect(
      await closeDsr(db as never, 'r-1', { status: 'completed' }),
    ).toBeNull();
  });
});

function makeService(over: Record<string, any> = {}) {
  const prisma: Record<string, any> = {
    dataSubjectRequest: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      findFirst: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn(async ({ data }: { data: object }) => ({ ...data })),
    },
    restaurant: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'b-1',
        ownerId: 'owner-1',
        slug: 'chai-point',
        type: 'restaurant',
        legalHoldUntil: null,
      }),
      update: jest.fn().mockResolvedValue({}),
    },
    businessUser: {
      findMany: jest.fn().mockResolvedValue([{ userId: 'owner-2' }]),
    },
    user: {
      findMany: jest.fn().mockResolvedValue([{ email: 'owner@chai.test' }]),
      findUnique: jest
        .fn()
        .mockResolvedValue({ email: 'handler@luna.test', anonymizedAt: null }),
    },
    platformAuditLog: { create: jest.fn().mockResolvedValue({}) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    // A step-up a minute before the legal-hold specs' `now`.
    platformStepUp: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ verifiedAt: new Date('2026-12-31T23:59:00Z') }),
    },
    ...over,
  };
  prisma.$transaction = jest.fn((cb: (t: unknown) => unknown) => cb(prisma));
  const mail = {
    sendBillingNotice: jest.fn().mockResolvedValue({ suppressed: false }),
  };
  const config = {
    get: jest.fn(
      (k: string) =>
        ({
          GRIEVANCE_OFFICER_EMAIL: 'grievance@luna.test',
          PRIVACY_ADMIN_EMAIL: 'privacy-admin@luna.test',
        })[k],
    ),
  };
  const service = new PrivacyRequestService(
    prisma as never,
    mail as never,
    config as never,
  );
  return { service, prisma, mail };
}

const ACTOR = {
  userId: 'u-admin',
  sessionId: 's-admin',
  ipAddress: '203.0.113.0/24',
};

function requestRow(over: Record<string, unknown> = {}) {
  return {
    id: 'req-1',
    reference: 'DSR-20270101-AAAA',
    subjectKind: 'guest',
    subjectId: null,
    restaurantId: 'b-1',
    kind: 'erasure',
    channel: 'web_form',
    regime: 'dpdp',
    status: 'open',
    receivedAt: new Date('2027-01-01T00:00:00Z'),
    dueAt: new Date('2027-04-01T00:00:00Z'),
    alertSentAt: null,
    handledBy: null,
    closedAt: null,
    resolution: null,
    auditRef: null,
    createdAt: new Date('2027-01-01T00:00:00Z'),
    restaurant: { name: 'Chai Point' },
    intake: null,
    ...over,
  };
}

describe('PrivacyRequestService', () => {
  describe('queues', () => {
    it('lists newest first with days remaining; an owner sees only their business and never unverified requests', async () => {
      const { service, prisma } = makeService();
      prisma.dataSubjectRequest.findMany.mockResolvedValue([requestRow()]);
      prisma.dataSubjectRequest.count.mockResolvedValue(1);
      const now = new Date('2027-01-11T00:00:00Z');
      const out = await service.list({}, { restaurantId: 'b-1' }, now);

      const args = prisma.dataSubjectRequest.findMany.mock.calls[0][0];
      expect(args.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
      expect(args.where.AND).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ restaurantId: 'b-1' }),
          { status: { not: 'pending_verification' } },
        ]),
      );
      expect(out.data[0]).toMatchObject({
        reference: 'DSR-20270101-AAAA',
        businessName: 'Chai Point',
        clock: { state: 'on_track', daysRemaining: 80 },
      });
      // The open/overdue counts are bounded to the business too.
      for (const c of prisma.dataSubjectRequest.count.mock.calls.slice(1)) {
        expect(c[0].where.restaurantId).toBe('b-1');
      }
    });

    it("an owner can't override the scope with a businessId filter", async () => {
      const { service, prisma } = makeService();
      await service.list({ businessId: 'b-other' }, { restaurantId: 'b-1' });
      const and = prisma.dataSubjectRequest.findMany.mock.calls[0][0].where.AND;
      expect(and[0].restaurantId).toBe('b-1');
    });

    it('filters by clock: overdue is past due among open requests', async () => {
      const { service, prisma } = makeService();
      const now = new Date('2027-05-01T00:00:00Z');
      await service.list({ clock: 'overdue' }, null, now);
      const and = prisma.dataSubjectRequest.findMany.mock.calls[0][0].where.AND;
      expect(and).toContainEqual({
        status: { in: ['open', 'in_progress'] },
        dueAt: { lt: now },
      });
    });

    it("another business's request id is not found for an owner", async () => {
      const { service, prisma } = makeService();
      const err = await rejectionOf(
        service.get('req-1', { restaurantId: 'b-1' }, ACTOR),
      );
      expect(err.getStatus()).toBe(404);
      expect(
        prisma.dataSubjectRequest.findFirst.mock.calls[0][0].where,
      ).toEqual({
        id: 'req-1',
        restaurantId: 'b-1',
        status: { not: 'pending_verification' },
      });
    });

    it('opens the public contact for the handler and audits that it was read', async () => {
      const { sealText } = await import('src/lib/crypto');
      const { service, prisma } = makeService();
      prisma.dataSubjectRequest.findFirst.mockResolvedValue(
        requestRow({
          intake: {
            emailEnc: sealText('guest@x.test'),
            nameEnc: sealText('Meera'),
            messageEnc: sealText('Please delete my data'),
            restaurantHintEnc: sealText('Chai Point'),
            verifiedAt: new Date(),
          },
        }),
      );
      const out = await service.get('req-1', { restaurantId: 'b-1' }, ACTOR);
      expect(out.contact).toMatchObject({
        email: 'guest@x.test',
        name: 'Meera',
      });
      const audit = prisma.auditLog.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({
        restaurantId: 'b-1',
        action: 'privacy_request.contact_viewed',
        resourceId: 'req-1',
      });
      expect(JSON.stringify(audit)).not.toMatch(/guest@x|Meera/);
    });
  });

  describe('changes', () => {
    it('closing needs a resolution; an owner cannot change the regime; a closed request is frozen', async () => {
      const { service, prisma } = makeService();
      prisma.dataSubjectRequest.findFirst.mockResolvedValue(requestRow());
      const noRes = await rejectionOf(
        service.update(
          'req-1',
          { status: 'completed' },
          { restaurantId: 'b-1' },
          ACTOR,
        ),
      );
      expect(noRes.getResponse()).toMatchObject({
        code: 'PRIVACY_REQUEST_INVALID',
      });
      const regime = await rejectionOf(
        service.update(
          'req-1',
          { regime: 'gdpr' },
          { restaurantId: 'b-1' },
          ACTOR,
        ),
      );
      expect(regime.getStatus()).toBe(400);
      prisma.dataSubjectRequest.findFirst.mockResolvedValue(
        requestRow({ status: 'completed' }),
      );
      const closed = await rejectionOf(
        service.update('req-1', { status: 'in_progress' }, null, ACTOR),
      );
      expect(closed.getStatus()).toBe(400);
    });

    it("an owner's close is scoped to the business, takes the handler, and is in the tenant audit", async () => {
      const { service, prisma } = makeService();
      prisma.dataSubjectRequest.findFirst.mockResolvedValue(requestRow());
      const now = new Date('2027-01-05T00:00:00Z');
      await service.update(
        'req-1',
        { status: 'completed', resolution: 'fulfilled' },
        { restaurantId: 'b-1' },
        ACTOR,
        now,
      );
      expect(prisma.dataSubjectRequest.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'req-1',
          status: { in: ['open', 'in_progress'] },
          restaurantId: 'b-1',
        },
        data: {
          status: 'completed',
          closedAt: now,
          resolution: 'fulfilled',
          handledBy: 'u-admin',
        },
      });
      expect(prisma.auditLog.create.mock.calls.at(-1)[0].data).toMatchObject({
        restaurantId: 'b-1',
        action: 'privacy_request.updated',
      });
    });

    it('switching to GDPR recomputes the deadline from receipt and re-arms the alert', async () => {
      const { service, prisma } = makeService();
      prisma.dataSubjectRequest.findFirst.mockResolvedValue(
        requestRow({ alertSentAt: new Date() }),
      );
      await service.update('req-1', { regime: 'gdpr' }, null, ACTOR);
      expect(
        prisma.dataSubjectRequest.updateMany.mock.calls[0][0].data,
      ).toMatchObject({
        regime: 'gdpr',
        dueAt: new Date('2027-01-31T00:00:00Z'),
        alertSentAt: null,
      });
      expect(prisma.platformAuditLog.create).toHaveBeenCalled();
    });
  });

  describe('the 75 % alert', () => {
    it('fires at 75 % of the window to the owners and the privacy admin, once', async () => {
      const { service, prisma, mail } = makeService();
      prisma.dataSubjectRequest.findMany.mockResolvedValue([requestRow()]);
      // 90-day window: 75 % is 67.5 days after receipt.
      const now = new Date('2027-03-10T00:00:00Z');
      expect(await service.sendDueAlerts(now)).toBe(1);
      const to = mail.sendBillingNotice.mock.calls.map((c) => c[0]);
      expect(to).toEqual(['owner@chai.test', 'privacy-admin@luna.test']);
      const notice = mail.sendBillingNotice.mock.calls[0][1];
      expect(notice.subject).toContain('DSR-20270101-AAAA');
      expect(notice.actions[0].url).toContain(
        '/restaurant/chai-point/settings/privacy-requests',
      );
      expect(prisma.dataSubjectRequest.updateMany).toHaveBeenCalledWith({
        where: { id: 'req-1', alertSentAt: null },
        data: { alertSentAt: now },
      });
    });

    it("doesn't fire before 75 %", async () => {
      const { service, prisma, mail } = makeService();
      prisma.dataSubjectRequest.findMany.mockResolvedValue([requestRow()]);
      expect(
        await service.sendDueAlerts(new Date('2027-03-01T00:00:00Z')),
      ).toBe(0);
      expect(mail.sendBillingNotice).not.toHaveBeenCalled();
    });

    it('a Luna request goes to its handler; a mail failure leaves it armed for the next run', async () => {
      const { service, prisma, mail } = makeService();
      prisma.dataSubjectRequest.findMany.mockResolvedValue([
        requestRow({
          restaurantId: null,
          restaurant: null,
          handledBy: 'u-h',
          regime: 'gdpr',
          dueAt: new Date('2027-01-31T00:00:00Z'),
        }),
      ]);
      const now = new Date('2027-01-25T00:00:00Z');
      await service.sendDueAlerts(now);
      expect(mail.sendBillingNotice.mock.calls.map((c) => c[0])).toEqual([
        'handler@luna.test',
        'privacy-admin@luna.test',
      ]);
      mail.sendBillingNotice.mockRejectedValue(new Error('down'));
      prisma.dataSubjectRequest.updateMany.mockClear();
      expect(await service.sendDueAlerts(now)).toBe(0);
      expect(prisma.dataSubjectRequest.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('legal hold', () => {
    const now = new Date('2027-01-01T00:00:00Z');

    it('sets a future hold and audits before, after and the reason code', async () => {
      const { service, prisma } = makeService();
      const res = await service.setLegalHold(
        'b-1',
        { until: '2028-01-01T00:00:00.000Z', reason: 'litigation' },
        ACTOR,
        now,
      );
      expect(res.legalHoldUntil).toEqual(new Date('2028-01-01T00:00:00Z'));
      expect(prisma.restaurant.update).toHaveBeenCalledWith({
        where: { id: 'b-1' },
        data: { legalHoldUntil: new Date('2028-01-01T00:00:00Z') },
      });
      expect(
        prisma.platformAuditLog.create.mock.calls[0][0].data,
      ).toMatchObject({
        actorUserId: 'u-admin',
        action: 'business.legal_hold_set',
        targetType: 'business',
        targetId: 'b-1',
        reason: 'litigation',
        before: { legalHoldUntil: null },
        after: {
          legalHoldUntil: '2028-01-01T00:00:00.000Z',
          reason: 'litigation',
        },
      });
    });

    it('needs a step-up on this session in the last 15 minutes', async () => {
      for (const verifiedAt of [null, new Date('2026-12-31T23:40:00Z')]) {
        const { service, prisma } = makeService();
        prisma.platformStepUp.findUnique.mockResolvedValue(
          verifiedAt ? { verifiedAt } : null,
        );
        const err = await rejectionOf(
          service.setLegalHold('b-1', { until: null, reason: 'other' }, ACTOR, now),
        );
        expect(err.getResponse()).toMatchObject({ code: 'STEP_UP_REQUIRED' });
        expect(prisma.restaurant.update).not.toHaveBeenCalled();
      }
      const { service, prisma } = makeService();
      await service.setLegalHold('b-1', { until: null, reason: 'other' }, ACTOR, now);
      expect(prisma.platformStepUp.findUnique).toHaveBeenCalledWith({
        where: { sessionId: 's-admin' },
        select: { verifiedAt: true },
      });
    });

    it('clears a hold with null', async () => {
      const { service, prisma } = makeService();
      await service.setLegalHold(
        'b-1',
        { until: null, reason: 'other' },
        ACTOR,
        now,
      );
      expect(prisma.restaurant.update.mock.calls[0][0].data).toEqual({
        legalHoldUntil: null,
      });
      expect(prisma.platformAuditLog.create.mock.calls[0][0].data.action).toBe(
        'business.legal_hold_cleared',
      );
    });

    it('refuses a past date or one more than ten years out; an unknown business is 404', async () => {
      const { service } = makeService();
      for (const until of [
        '2026-12-31T00:00:00.000Z',
        '2037-06-01T00:00:00.000Z',
      ]) {
        const err = await rejectionOf(
          service.setLegalHold('b-1', { until, reason: 'other' }, ACTOR, now),
        );
        expect(err.getResponse()).toMatchObject({ code: 'LEGAL_HOLD_INVALID' });
      }
      const missing = makeService();
      missing.prisma.restaurant.findUnique.mockResolvedValue(null);
      const err = await rejectionOf(
        missing.service.setLegalHold(
          'b-x',
          { until: null, reason: 'other' },
          ACTOR,
          now,
        ),
      );
      expect(err.getStatus()).toBe(404);
    });
  });
});

describe('route authorisation', () => {
  const metadataValues = (target: object) =>
    Reflect.getMetadataKeys(target).map((k) => Reflect.getMetadata(k, target));

  it.each([
    ['legal hold', AdminLegalHoldController],
    ['admin queue', AdminPrivacyRequestController],
  ])(
    'the %s is SUPER_ADMIN only, behind two-step verification',
    (_name, ctrl) => {
      expect(metadataValues(ctrl)).toContainEqual([USER_ROLES.SUPER_ADMIN]);
      expect(Reflect.getMetadata(GUARDS_METADATA, ctrl)).toContain(
        AdminTwoFactorGuard,
      );
      for (const key of Object.getOwnPropertyNames(ctrl.prototype)) {
        if (key === 'constructor') continue;
        const handler = (ctrl.prototype as unknown as Record<string, object>)[
          key
        ];
        // No route on these controllers is public.
        expect(metadataValues(handler)).not.toContainEqual(true);
      }
    },
  );

  it("the legal hold route has no :businessId param, so BusinessAccessGuard doesn't demand membership", () => {
    // A `:businessId` param makes the global guard check the caller's
    // membership and refuse suspended or closing businesses: the very case a
    // hold exists for. Admin business routes use `:id`.
    const path = Reflect.getMetadata(
      PATH_METADATA,
      AdminLegalHoldController.prototype.setLegalHold,
    ) as string;
    expect(path).toBe(':id/legal-hold');
    expect(Reflect.getMetadata(PATH_METADATA, AdminLegalHoldController)).toBe(
      'admin/businesses',
    );
  });

  it('the owner queue is owners and managers (no staff or accountant)', () => {
    const roles = Reflect.getMetadata(
      BUSINESS_ROLES_KEY,
      BusinessPrivacyRequestController,
    );
    expect(roles).toEqual([
      USER_ROLES.SUPER_ADMIN,
      USER_ROLES.FRANCHISE_OWNER,
      USER_ROLES.RESTAURANT_OWNER,
      USER_ROLES.MANAGER,
    ]);
  });

  it('the public form is anonymous and throttled per IP', () => {
    for (const key of ['submit', 'verify'] as const) {
      const handler = PublicPrivacyRequestController.prototype[key];
      const values = metadataValues(handler);
      expect(values).toContainEqual(true);
      const limits = Reflect.getMetadataKeys(handler).filter((k) =>
        String(k).includes('THROTTLER:LIMIT'),
      );
      expect(limits.length).toBeGreaterThan(0);
    }
  });

  describe('intake retention', () => {
    it('deletes never-verified requests after 48 h and strips closed ones after a year', async () => {
      const { service, prisma } = makeService({
        privacyRequestIntake: {
          updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
      });
      prisma.dataSubjectRequest.deleteMany = jest
        .fn()
        .mockResolvedValue({ count: 3 });
      const now = new Date('2027-06-01T00:00:00Z');
      expect(await service.purgeIntakes(now)).toEqual({
        unverified: 3,
        redacted: 2,
      });
      expect(prisma.dataSubjectRequest.deleteMany).toHaveBeenCalledWith({
        where: {
          status: 'pending_verification',
          createdAt: { lt: new Date('2027-05-30T00:00:00Z') },
        },
      });
      const strip = prisma.privacyRequestIntake.updateMany.mock.calls[0][0];
      expect(strip.where.request).toEqual({
        status: { in: ['completed', 'rejected', 'withdrawn'] },
        closedAt: { lt: new Date('2026-06-01T00:00:00Z') },
      });
      expect(strip.data).toEqual({
        emailEnc: 'REDACTED',
        nameEnc: null,
        messageEnc: null,
        restaurantHintEnc: null,
      });
    });
  });
});

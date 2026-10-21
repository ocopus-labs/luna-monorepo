import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { CONSENT_POLICY_VERSION } from '@ocopus/domain';
import { ConsentService, CURRENT_CONSENT_VERSION } from './consent.service';

/**
 * Consent management (GDPR Art. 7). Proves the append-only log captures version
 * + context, that effective state is the latest non-revoked record per type,
 * that withdrawal flips the effective state and stamps revokedAt, and that
 * unknown consent types are rejected.
 */
const makeService = () => {
  const tx = {
    consentRecord: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn((args: any) =>
        Promise.resolve({ id: 'r-new', ...args.data }),
      ),
    },
    agentConsent: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({ id: 'a-1' }),
    },
  };
  const prisma = {
    consentRecord: {
      create: jest.fn((args: any) =>
        Promise.resolve({ id: 'r-1', ...args.data }),
      ),
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    agentConsent: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new ConsentService(prisma as any);
  return { service, prisma, tx };
};

describe('ConsentService.record', () => {
  it('appends a record per choice with the default version + context', async () => {
    const { service, prisma } = makeService();

    const records = await service.record({
      userId: 'u-1',
      sessionId: 's-1',
      consents: [
        { type: 'analytics', granted: true },
        { type: 'marketing', granted: false },
      ],
      context: { ipAddress: '1.2.3.4', userAgent: 'jest' },
    });

    expect(records).toHaveLength(2);
    expect(prisma.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'u-1',
        sessionId: 's-1',
        consentType: 'analytics',
        granted: true,
        version: CURRENT_CONSENT_VERSION,
        ipAddress: '1.2.3.4',
        userAgent: 'jest',
      }),
    });
  });

  it('honors an explicit policy version', async () => {
    const { service, prisma } = makeService();
    await service.record({
      userId: 'u-1',
      consents: [{ type: 'essential', granted: true }],
      version: '2.5',
    });
    expect(prisma.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ version: '2.5' }),
    });
  });

  it('rejects an unknown consent type', async () => {
    const { service } = makeService();
    await expect(
      service.record({
        userId: 'u-1',
        consents: [{ type: 'tracking_everything', granted: true }],
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('ConsentService.getEffective', () => {
  it('returns the latest record per type, treating revoked as not granted', async () => {
    const { service, prisma } = makeService();
    // Newest first (as ordered by the query).
    prisma.consentRecord.findMany.mockResolvedValue([
      { consentType: 'marketing', granted: false, revokedAt: null }, // latest
      { consentType: 'marketing', granted: true, revokedAt: new Date() },
      { consentType: 'analytics', granted: true, revokedAt: null },
      { consentType: 'essential', granted: true, revokedAt: new Date() }, // revoked
    ]);

    const effective = await service.getEffective('u-1');

    expect(effective).toEqual({
      marketing: false, // latest record is granted:false
      analytics: true,
      essential: false, // granted but revoked
    });
  });
});

describe('ConsentService.revoke', () => {
  it('stamps revokedAt on active grants and appends a withdrawal event', async () => {
    const { service, tx } = makeService();

    const record = await service.revoke('u-1', 'marketing', {
      ipAddress: '9.9.9.9',
    });

    expect(tx.consentRecord.updateMany).toHaveBeenCalledWith({
      where: {
        userId: 'u-1',
        consentType: 'marketing',
        granted: true,
        revokedAt: null,
      },
      data: { revokedAt: expect.any(Date) },
    });
    expect(record).toEqual(
      expect.objectContaining({
        consentType: 'marketing',
        granted: false,
        revokedAt: expect.any(Date),
      }),
    );
  });

  it('rejects revoking an unknown consent type', async () => {
    const { service } = makeService();
    await expect(service.revoke('u-1', 'nonsense')).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('notice acknowledgement (compliance PR-5)', () => {
  it('records against the domain notice version, not an env override', () => {
    expect(CURRENT_CONSENT_VERSION).toBe(CONSENT_POLICY_VERSION);
    expect(CURRENT_CONSENT_VERSION).not.toBe('1.0');
  });

  it('records an acknowledgement of the current version', async () => {
    const { service, prisma } = makeService();
    await service.record({
      userId: 'u-1',
      consents: [{ type: 'notice_ack', granted: true }],
      version: CURRENT_CONSENT_VERSION,
    });
    expect(prisma.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        consentType: 'notice_ack',
        granted: true,
        version: CURRENT_CONSENT_VERSION,
      }),
    });
  });

  it('refuses an acknowledgement of a stale notice version (409) and writes nothing', async () => {
    const { service, prisma } = makeService();
    const err = await service
      .record({
        userId: 'u-1',
        consents: [
          { type: 'marketing', granted: true },
          { type: 'notice_ack', granted: true },
        ],
        version: '1.0',
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toEqual(
      expect.objectContaining({ code: 'NOTICE_VERSION_STALE' }),
    );
    expect(prisma.consentRecord.create).not.toHaveBeenCalled();
  });

  it('refuses an anonymous or declined acknowledgement', async () => {
    const { service } = makeService();
    await expect(
      service.record({
        userId: null,
        consents: [{ type: 'notice_ack', granted: true }],
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.record({
        userId: 'u-1',
        consents: [{ type: 'notice_ack', granted: false }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('asks again when the last acknowledgement was of an older version', async () => {
    const { service, prisma } = makeService();
    prisma.consentRecord.findFirst.mockResolvedValue({
      version: '1.0',
      createdAt: new Date('2026-09-01T00:00:00Z'),
    });
    prisma.consentRecord.findMany.mockResolvedValue([
      { consentType: 'marketing', granted: true, revokedAt: null },
    ]);
    const status = await service.noticeStatus('u-1');
    expect(status).toEqual({
      currentVersion: CURRENT_CONSENT_VERSION,
      acknowledgedVersion: '1.0',
      acknowledgedAt: '2026-09-01T00:00:00.000Z',
      required: true,
      optional: { marketing: true, analytics: false },
    });
  });

  it('asks a user who never acknowledged, and not one on the current version', async () => {
    const { service, prisma } = makeService();
    expect((await service.noticeStatus('u-1')).required).toBe(true);
    prisma.consentRecord.findFirst.mockResolvedValue({
      version: CURRENT_CONSENT_VERSION,
      createdAt: new Date(),
    });
    expect((await service.noticeStatus('u-1')).required).toBe(false);
  });

  it('asks 2.0 acknowledgers again for 2.1 and records the analytics choice with it (PostHog plan PR 1)', async () => {
    expect(CURRENT_CONSENT_VERSION).toBe('2.1');
    const { service, prisma } = makeService();
    prisma.consentRecord.findFirst.mockResolvedValue({
      version: '2.0',
      createdAt: new Date('2026-10-18T00:00:00Z'),
    });
    expect((await service.noticeStatus('u-1')).required).toBe(true);
    await service.record({
      userId: 'u-1',
      consents: [
        { type: 'notice_ack', granted: true },
        { type: 'marketing', granted: false },
        { type: 'analytics', granted: true },
      ],
      version: CURRENT_CONSENT_VERSION,
    });
    expect(prisma.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        consentType: 'analytics',
        granted: true,
        version: '2.1',
      }),
    });
  });

  it('cannot withdraw the acknowledgement or essential', async () => {
    const { service } = makeService();
    await expect(service.revoke('u-1', 'notice_ack')).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.revoke('u-1', 'essential')).rejects.toThrow(
      BadRequestException,
    );
  });
});

describe('assistant consent withdrawal (compliance PR-5)', () => {
  it("deletes only this user's consent in that business and audits it", async () => {
    const { service, tx } = makeService();
    const res = await service.withdrawAssistantConsent('u-1', 'b-1', {
      ipAddress: '1.1.1.1',
    });
    expect(res).toEqual({ withdrawn: 1 });
    expect(tx.agentConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1', restaurantId: 'b-1' },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        restaurantId: 'b-1',
        userId: 'u-1',
        action: 'assistant.consent_withdrawn',
      }),
    });
  });

  it('404s when there is nothing to withdraw', async () => {
    const { service, tx } = makeService();
    tx.agentConsent.deleteMany.mockResolvedValue({ count: 0 });
    await expect(
      service.withdrawAssistantConsent('u-1', 'b-1'),
    ).rejects.toThrow(NotFoundException);
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("lists the user's acknowledgements with business names", async () => {
    const { service, prisma } = makeService();
    prisma.agentConsent.findMany.mockResolvedValue([
      {
        restaurantId: 'b-1',
        version: '1',
        acknowledgedAt: new Date('2026-10-01T00:00:00Z'),
        restaurant: { name: 'Spice Route' },
      },
    ]);
    expect(await service.assistantConsents('u-1')).toEqual([
      {
        businessId: 'b-1',
        businessName: 'Spice Route',
        version: '1',
        acknowledgedAt: '2026-10-01T00:00:00.000Z',
      },
    ]);
    expect(prisma.agentConsent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u-1' } }),
    );
  });
});

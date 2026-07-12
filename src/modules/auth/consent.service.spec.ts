import { BadRequestException } from '@nestjs/common';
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
  };
  const prisma = {
    consentRecord: {
      create: jest.fn((args: any) =>
        Promise.resolve({ id: 'r-1', ...args.data }),
      ),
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

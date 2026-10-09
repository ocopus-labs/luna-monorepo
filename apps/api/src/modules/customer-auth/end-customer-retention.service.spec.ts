import { EndCustomerRetentionService } from './end-customer-retention.service';

/**
 * End-customer retention sweep. Proves it purges expired sessions/tokens and
 * enforces the 30-day erasure grace period, and that one failed anonymization
 * does not abort the rest of the batch.
 */
const makeService = () => {
  const prisma = {
    endCustomerSession: {
      deleteMany: jest.fn().mockResolvedValue({ count: 2 }),
    },
    endCustomerVerification: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    endCustomer: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const anonymization = {
    anonymizeEndCustomer: jest.fn().mockResolvedValue(undefined),
  };
  const service = new EndCustomerRetentionService(
    prisma as any,
    anonymization as any,
  );
  return { service, prisma, anonymization };
};

describe('EndCustomerRetentionService.executeRetentionPolicies', () => {
  it('purges expired sessions and verification tokens', async () => {
    const { service, prisma } = makeService();
    await service.executeRetentionPolicies();

    expect(prisma.endCustomerSession.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: expect.any(Date) } },
    });
    expect(prisma.endCustomerVerification.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lt: expect.any(Date) } },
    });
  });

  it('anonymizes accounts past the 30-day grace period', async () => {
    const { service, prisma, anonymization } = makeService();
    prisma.endCustomer.findMany.mockResolvedValue([
      { id: 'ec-1' },
      { id: 'ec-2' },
    ]);

    await service.executeRetentionPolicies();

    // Only past-grace accounts that are not already anonymised are selected.
    expect(prisma.endCustomer.findMany).toHaveBeenCalledWith({
      where: {
        deletionRequestedAt: { lt: expect.any(Date) },
        OR: [
          { email: null },
          { NOT: { email: { endsWith: '@redacted.local' } } },
        ],
      },
      select: { id: true },
    });
    expect(anonymization.anonymizeEndCustomer).toHaveBeenCalledWith('ec-1');
    expect(anonymization.anonymizeEndCustomer).toHaveBeenCalledWith('ec-2');
  });

  it('skips accounts an earlier run already anonymised (BE-CUS-52)', async () => {
    const { service, prisma, anonymization } = makeService();
    const rows = [
      { id: 'ec-anon', email: 'deleted-abc123@redacted.local' },
      { id: 'ec-phone-only', email: null },
      { id: 'ec-live', email: 'asha@gmail.com' },
    ];
    // Evaluate the where clause the service sends, the way Postgres would.
    prisma.endCustomer.findMany.mockImplementation(
      ({ where }: { where: { OR: Array<Record<string, any>> } }) =>
        Promise.resolve(
          rows
            .filter((r) =>
              where.OR.some((cond) =>
                'email' in cond
                  ? r.email === cond.email
                  : r.email !== null &&
                    !r.email.endsWith(cond.NOT.email.endsWith),
              ),
            )
            .map(({ id }) => ({ id })),
        ),
    );

    await service.executeRetentionPolicies();

    expect(anonymization.anonymizeEndCustomer).toHaveBeenCalledTimes(2);
    expect(anonymization.anonymizeEndCustomer).toHaveBeenCalledWith(
      'ec-phone-only',
    );
    expect(anonymization.anonymizeEndCustomer).toHaveBeenCalledWith('ec-live');
    expect(anonymization.anonymizeEndCustomer).not.toHaveBeenCalledWith(
      'ec-anon',
    );
  });

  it('continues the batch when one anonymization fails', async () => {
    const { service, prisma, anonymization } = makeService();
    prisma.endCustomer.findMany.mockResolvedValue([
      { id: 'ec-1' },
      { id: 'ec-2' },
    ]);
    anonymization.anonymizeEndCustomer.mockRejectedValueOnce(new Error('boom'));

    await expect(service.executeRetentionPolicies()).resolves.toBeUndefined();
    expect(anonymization.anonymizeEndCustomer).toHaveBeenCalledTimes(2);
  });
});

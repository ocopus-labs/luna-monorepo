import { NotFoundException } from '@nestjs/common';
import { EndCustomerDataExportService } from './end-customer-data-export.service';

/**
 * GDPR data portability (Article 20) for end-customers. Proves the export
 * aggregates every data category, never leaks session tokens, and skips the
 * order query when the account has no business profiles.
 */
const makeService = () => {
  const prisma = {
    endCustomer: { findUnique: jest.fn() },
    endCustomerSession: { findMany: jest.fn().mockResolvedValue([]) },
    customer: { findMany: jest.fn().mockResolvedValue([]) },
    order: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new EndCustomerDataExportService(prisma as any);
  return { service, prisma };
};

const profile = {
  id: 'ec-1',
  email: 'jane@example.com',
  name: 'Jane',
  phoneNumber: '+1555',
  marketingOptIn: true,
};

describe('EndCustomerDataExportService.generateExport', () => {
  it('throws NotFound for an unknown account', async () => {
    const { service, prisma } = makeService();
    prisma.endCustomer.findUnique.mockResolvedValue(null);
    await expect(service.generateExport('nope')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('never selects the session token (metadata only)', async () => {
    const { service, prisma } = makeService();
    prisma.endCustomer.findUnique.mockResolvedValue(profile);

    await service.generateExport('ec-1');

    const sel = prisma.endCustomerSession.findMany.mock.calls[0][0].select;
    expect(sel.token).toBeUndefined();
    expect(sel.ipAddress).toBe(true);
  });

  it('skips the order query when there are no business profiles', async () => {
    const { service, prisma } = makeService();
    prisma.endCustomer.findUnique.mockResolvedValue(profile);
    prisma.customer.findMany.mockResolvedValue([]);

    const result = await service.generateExport('ec-1');

    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(result.orders).toEqual({ count: 0, records: [] });
  });

  it('aggregates profile, sessions, business profiles and orders', async () => {
    const { service, prisma } = makeService();
    prisma.endCustomer.findUnique.mockResolvedValue(profile);
    prisma.endCustomerSession.findMany.mockResolvedValue([
      { createdAt: new Date(), ipAddress: '1.1.1.1' },
    ]);
    prisma.customer.findMany.mockResolvedValue([
      { id: 'c-1', restaurantId: 'r-1' },
      { id: 'c-2', restaurantId: 'r-2' },
    ]);
    prisma.order.findMany.mockResolvedValue([
      { id: 'o-1', orderNumber: 'ORD-1' },
    ]);

    const result = await service.generateExport('ec-1');

    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { customerId: { in: ['c-1', 'c-2'] } },
      }),
    );
    expect(result.profile).toEqual(profile);
    expect(result.sessions).toMatchObject({ count: 1 });
    expect(result.businessProfiles).toMatchObject({ count: 2 });
    expect(result.orders).toMatchObject({ count: 1 });
    expect(result.exportedAt).toEqual(expect.any(String));
  });
});

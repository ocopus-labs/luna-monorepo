import { NotFoundException } from '@nestjs/common';
import { EndCustomerDataExportService } from './end-customer-data-export.service';
import { encryptField } from '../../lib/crypto';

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
    endCustomerAddress: { findMany: jest.fn().mockResolvedValue([]) },
    couponRedemption: { findMany: jest.fn().mockResolvedValue([]) },
    menuItemReview: { findMany: jest.fn().mockResolvedValue([]) },
    businessReview: { findMany: jest.fn().mockResolvedValue([]) },
    deliveryFeedback: { findMany: jest.fn().mockResolvedValue([]) },
    guestPushSubscription: { findMany: jest.fn().mockResolvedValue([]) },
    reservation: { findMany: jest.fn().mockResolvedValue([]) },
    dataSubjectRequest: {
      create: jest
        .fn()
        .mockResolvedValue({ id: 'dsr-1', reference: 'DSR-20261018-0001' }),
    },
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

  it('QA-6: with no business profiles, exports the orders the account placed', async () => {
    const { service, prisma } = makeService();
    prisma.endCustomer.findUnique.mockResolvedValue(profile);
    prisma.customer.findMany.mockResolvedValue([]);
    prisma.order.findMany.mockResolvedValue([]);

    const result = await service.generateExport('ec-1');

    expect(prisma.order.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { endCustomerId: 'ec-1' } }),
    );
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
        where: {
          OR: [
            { customerId: { in: ['c-1', 'c-2'] } },
            { endCustomerId: 'ec-1' },
          ],
        },
      }),
    );
    expect(result.profile).toEqual(profile);
    expect(result.sessions).toMatchObject({ count: 1 });
    expect(result.businessProfiles).toMatchObject({ count: 2 });
    expect(result.orders).toMatchObject({ count: 1 });
    expect(result.exportedAt).toEqual(expect.any(String));
  });

  it('includes the saved addresses, scoped to this account', async () => {
    const { service, prisma } = makeService();
    prisma.endCustomer.findUnique.mockResolvedValue(profile);
    prisma.endCustomerAddress.findMany.mockResolvedValue([
      { id: 'a-1', line1: '12 MG Road' },
    ]);

    const result = await service.generateExport('ec-1');

    expect(prisma.endCustomerAddress.findMany).toHaveBeenCalledWith({
      where: { endCustomerId: 'ec-1' },
    });
    expect(result.addresses).toEqual({
      count: 1,
      records: [{ id: 'a-1', line1: '12 MG Road' }],
    });
  });

  describe('with encryption enabled (BE-CUS-30)', () => {
    const saved = {
      fk: process.env.FIELD_ENCRYPTION_KEY,
      bk: process.env.BLIND_INDEX_KEY,
    };
    beforeAll(() => {
      process.env.FIELD_ENCRYPTION_KEY = '0123456789abcdef'.repeat(4);
      process.env.BLIND_INDEX_KEY = 'test-blind-index-key-32-chars-min!!';
    });
    afterAll(() => {
      if (saved.fk === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
      else process.env.FIELD_ENCRYPTION_KEY = saved.fk;
      if (saved.bk === undefined) delete process.env.BLIND_INDEX_KEY;
      else process.env.BLIND_INDEX_KEY = saved.bk;
    });

    it('decrypts each business profile, never exporting ciphertext', async () => {
      const { service, prisma } = makeService();
      prisma.endCustomer.findUnique.mockResolvedValue(profile);
      prisma.customer.findMany.mockResolvedValue([
        {
          id: 'c-1',
          restaurantId: 'r-1',
          phone: encryptField('+919876543210'),
          email: encryptField('jane@example.com'),
        },
      ]);

      const result = await service.generateExport('ec-1');

      expect(
        (result.businessProfiles as { records: unknown[] }).records[0],
      ).toMatchObject({
        phone: '+919876543210',
        email: 'jane@example.com',
      });
    });
  });

  it('records the export in the ledger and shows sessions by network only (compliance PR-4)', async () => {
    const { service, prisma } = makeService();
    prisma.endCustomer.findUnique.mockResolvedValue(profile);
    prisma.endCustomerSession.findMany.mockResolvedValue([
      { ipAddress: '203.0.113.50', userAgent: 'Safari' },
    ]);
    const result = await service.generateExport('ec-1');
    expect(prisma.dataSubjectRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subjectKind: 'end_customer',
        subjectId: 'ec-1',
        kind: 'access',
        status: 'completed',
      }),
    });
    expect(result.requestReference).toBe('DSR-20261018-0001');
    expect((result.sessions as any).records[0].ipAddress).toBe(
      '203.0.113.0/24',
    );
  });
});

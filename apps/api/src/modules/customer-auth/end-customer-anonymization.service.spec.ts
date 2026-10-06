import { Prisma } from '@prisma/client';
import { EndCustomerAnonymizationService } from './end-customer-anonymization.service';

/**
 * GDPR erasure (Article 17) for end-customers. Proves the request/cancel grace
 * flow and that anonymization redacts every PII surface (identity, per-business
 * profiles) while deleting auth artifacts — without dropping the account row.
 */
const makeService = () => {
  const tx = {
    endCustomer: {
      findUnique: jest.fn(),
      update: jest.fn().mockResolvedValue({}),
    },
    customer: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    endCustomerSession: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    endCustomerAccount: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    endCustomerVerification: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const prisma = {
    endCustomer: { update: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new EndCustomerAnonymizationService(prisma as any);
  return { service, prisma, tx };
};

describe('EndCustomerAnonymizationService', () => {
  it('requestDeletion stamps deletionRequestedAt', async () => {
    const { service, prisma } = makeService();
    await service.requestDeletion('ec-1');
    expect(prisma.endCustomer.update).toHaveBeenCalledWith({
      where: { id: 'ec-1' },
      data: { deletionRequestedAt: expect.any(Date) },
    });
  });

  it('cancelDeletion clears deletionRequestedAt', async () => {
    const { service, prisma } = makeService();
    await service.cancelDeletion('ec-1');
    expect(prisma.endCustomer.update).toHaveBeenCalledWith({
      where: { id: 'ec-1' },
      data: { deletionRequestedAt: null },
    });
  });

  describe('anonymizeEndCustomer', () => {
    it('is a no-op when the account no longer exists', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue(null);

      await service.anonymizeEndCustomer('ec-gone');

      expect(tx.endCustomer.update).not.toHaveBeenCalled();
      expect(tx.customer.updateMany).not.toHaveBeenCalled();
    });

    it('redacts identity + profiles and deletes auth artifacts', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        email: 'jane@example.com',
        phoneNumber: '+15551234567',
      });

      await service.anonymizeEndCustomer('ec-1');

      // Identity redacted, uniqueness preserved via a hash, verified flags off.
      const idData = tx.endCustomer.update.mock.calls[0][0].data;
      expect(idData.name).toBe('Deleted User');
      expect(idData.email).toMatch(/^deleted-.*@redacted\.local$/);
      expect(idData.phoneNumber).toMatch(/^REDACTED-/);
      expect(idData.image).toBeNull();
      expect(idData.emailVerified).toBe(false);
      expect(idData.phoneNumberVerified).toBe(false);
      expect(idData.marketingOptIn).toBe(false);

      // Per-business Customer profiles scrubbed (incl. blind indexes).
      expect(tx.customer.updateMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1' },
        data: expect.objectContaining({
          name: 'REDACTED',
          email: null,
          taxId: null,
          address: Prisma.JsonNull,
          phoneIndex: null,
          emailIndex: null,
        }),
      });

      // Auth artifacts removed; account row itself is kept.
      expect(tx.endCustomerSession.deleteMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1' },
      });
      expect(tx.endCustomerAccount.deleteMany).toHaveBeenCalledWith({
        where: { endCustomerId: 'ec-1' },
      });

      // Verification tokens purged by the pre-redaction identifiers.
      expect(tx.endCustomerVerification.deleteMany).toHaveBeenCalledWith({
        where: {
          identifier: { in: ['jane@example.com', '+15551234567'] },
        },
      });
    });

    it('skips the verification purge when there are no identifiers', async () => {
      const { service, tx } = makeService();
      tx.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-2',
        email: null,
        phoneNumber: null,
      });

      await service.anonymizeEndCustomer('ec-2');

      expect(tx.endCustomerVerification.deleteMany).not.toHaveBeenCalled();
    });
  });
});

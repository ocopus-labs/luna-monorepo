import { ConflictException } from '@nestjs/common';
import { CustomerLinkerService } from './customer-linker.service';

const makePrisma = () => ({
  customer: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
  endCustomer: { findUnique: jest.fn() },
});

const makeEndCustomer = (
  overrides: Partial<{
    id: string;
    phoneNumber: string | null;
    email: string | null;
    name: string | null;
  }> = {},
) => ({
  id: 'ec-1',
  phoneNumber: '+15550001111',
  email: 'alice@example.com',
  name: 'Alice',
  ...overrides,
});

describe('CustomerLinkerService', () => {
  describe('findOrLinkCustomer', () => {
    it('creates a Customer row when none exists for the restaurant+phone pair', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.customer.findUnique.mockResolvedValue(null);
      const created = {
        id: 'c-1',
        restaurantId: 'r-1',
        phone: '+15550001111',
        endCustomerId: 'ec-1',
      };
      prisma.customer.create.mockResolvedValue(created);

      const endCustomer = makeEndCustomer();
      const result = await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer,
      });

      expect(prisma.customer.findUnique).toHaveBeenCalledWith({
        where: {
          restaurantId_phone: { restaurantId: 'r-1', phone: '+15550001111' },
        },
      });
      expect(prisma.customer.create).toHaveBeenCalledWith({
        data: {
          restaurantId: 'r-1',
          phone: '+15550001111',
          email: 'alice@example.com',
          name: 'Alice',
          endCustomerId: 'ec-1',
          createdBy: 'self-signup',
        },
      });
      expect(result).toBe(created);
    });

    it('stamps endCustomerId onto an existing walk-in row that has null link', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const logSpy = jest.spyOn(service['logger'], 'log');

      const walkIn = {
        id: 'c-2',
        restaurantId: 'r-1',
        phone: '+15550001111',
        endCustomerId: null,
      };
      prisma.customer.findUnique.mockResolvedValue(walkIn);
      const updated = { ...walkIn, endCustomerId: 'ec-1' };
      prisma.customer.update.mockResolvedValue(updated);

      const endCustomer = makeEndCustomer();
      const result = await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer,
      });

      expect(prisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'c-2' },
        data: { endCustomerId: 'ec-1' },
      });
      expect(logSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'customer.walkin_autolink',
          customerId: 'c-2',
          endCustomerId: 'ec-1',
          restaurantId: 'r-1',
        }),
        expect.any(String),
      );
      expect(result).toBe(updated);
    });

    it('returns the existing row idempotently when it already links the same endCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const existing = {
        id: 'c-3',
        restaurantId: 'r-1',
        phone: '+15550001111',
        endCustomerId: 'ec-1',
      };
      prisma.customer.findUnique.mockResolvedValue(existing);

      const endCustomer = makeEndCustomer();
      const result = await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer,
      });

      expect(prisma.customer.update).not.toHaveBeenCalled();
      expect(prisma.customer.create).not.toHaveBeenCalled();
      expect(result).toBe(existing);
    });

    it('throws ConflictException when the existing row links a different endCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const existing = {
        id: 'c-4',
        restaurantId: 'r-1',
        phone: '+15550001111',
        endCustomerId: 'ec-OTHER',
      };
      prisma.customer.findUnique.mockResolvedValue(existing);

      const endCustomer = makeEndCustomer();
      await expect(
        service.findOrLinkCustomer({ restaurantId: 'r-1', endCustomer }),
      ).rejects.toThrow(
        new ConflictException(
          'Customer record already linked to another end-customer',
        ),
      );
    });

    it('throws ConflictException when endCustomer has no phone', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const endCustomer = makeEndCustomer({ phoneNumber: null });
      await expect(
        service.findOrLinkCustomer({ restaurantId: 'r-1', endCustomer }),
      ).rejects.toThrow(
        new ConflictException('End-customer has no verified phone number'),
      );

      expect(prisma.customer.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('assertPhoneAvailable', () => {
    it('resolves when the phone is not used by any EndCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.endCustomer.findUnique.mockResolvedValue(null);

      await expect(
        service.assertPhoneAvailable('ec-1', '+15550001111'),
      ).resolves.toBeUndefined();
    });

    it('resolves when the phone belongs to the same EndCustomer (idempotent)', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        phoneNumber: '+15550001111',
      });

      await expect(
        service.assertPhoneAvailable('ec-1', '+15550001111'),
      ).resolves.toBeUndefined();
    });

    it('throws ConflictException when the phone belongs to a different EndCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-OTHER',
        phoneNumber: '+15550001111',
      });

      await expect(
        service.assertPhoneAvailable('ec-1', '+15550001111'),
      ).rejects.toThrow(
        new ConflictException(
          'This phone is already linked to another account. Please sign in with it instead.',
        ),
      );
    });
  });
});

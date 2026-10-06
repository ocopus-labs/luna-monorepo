import { ConflictException } from '@nestjs/common';
import { CustomerLinkerService } from './customer-linker.service';
import { blindIndex, decryptField } from '../../lib/crypto';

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
  phoneNumber: '+14155550132',
  email: 'alice@example.com',
  name: 'Alice',
  ...overrides,
});

describe('CustomerLinkerService', () => {
  // The repo .env sets FIELD_ENCRYPTION_KEY, so force encryption OFF for the
  // default (plaintext) tests; the nested block below opts back into encryption.
  let savedEnv: { fk?: string; bk?: string };
  beforeAll(() => {
    savedEnv = {
      fk: process.env.FIELD_ENCRYPTION_KEY,
      bk: process.env.BLIND_INDEX_KEY,
    };
    delete process.env.FIELD_ENCRYPTION_KEY;
    delete process.env.BLIND_INDEX_KEY;
  });
  afterAll(() => {
    if (savedEnv.fk !== undefined)
      process.env.FIELD_ENCRYPTION_KEY = savedEnv.fk;
    else delete process.env.FIELD_ENCRYPTION_KEY;
    if (savedEnv.bk !== undefined) process.env.BLIND_INDEX_KEY = savedEnv.bk;
    else delete process.env.BLIND_INDEX_KEY;
  });

  describe('findOrLinkCustomer', () => {
    it('creates a Customer row when none exists for the restaurant+phone pair', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.customer.findUnique.mockResolvedValue(null);
      const created = {
        id: 'c-1',
        restaurantId: 'r-1',
        phone: '+14155550132',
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
          restaurantId_phone: { restaurantId: 'r-1', phone: '+14155550132' },
        },
      });
      expect(prisma.customer.create).toHaveBeenCalledWith({
        data: {
          restaurantId: 'r-1',
          name: 'Alice',
          endCustomerId: 'ec-1',
          createdBy: 'self-signup',
          // Encryption disabled in this suite → plaintext + null blind indexes,
          // but written through the shared encrypted-PII builder.
          phone: '+14155550132',
          phoneIndex: null,
          email: 'alice@example.com',
          emailIndex: null,
        },
      });
      expect(result).toEqual(created);
    });

    it('stamps endCustomerId onto an existing walk-in row that has null link', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const logSpy = jest.spyOn(service['logger'], 'log');

      const walkIn = {
        id: 'c-2',
        restaurantId: 'r-1',
        phone: '+14155550132',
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
      expect(result).toEqual(updated);
    });

    it('returns the existing row idempotently when it already links the same endCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const existing = {
        id: 'c-3',
        restaurantId: 'r-1',
        phone: '+14155550132',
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
      expect(result).toEqual(existing);
    });

    it('throws ConflictException when the existing row links a different endCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const existing = {
        id: 'c-4',
        restaurantId: 'r-1',
        phone: '+14155550132',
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

    it('throws ConflictException when there is no phone at all', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const endCustomer = makeEndCustomer({ phoneNumber: null });
      await expect(
        service.findOrLinkCustomer({ restaurantId: 'r-1', endCustomer }),
      ).rejects.toThrow(
        new ConflictException(
          'No phone number available to identify this customer',
        ),
      );

      expect(prisma.customer.findUnique).not.toHaveBeenCalled();
    });

    // Google sign-in yields no phone number, so without the checkout fallback
    // every Google-only customer is blocked from ordering.
    it('falls back to the phone typed at checkout when the account has none', async () => {
      const prisma = makePrisma();
      prisma.customer.findUnique.mockResolvedValue(null);
      prisma.customer.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => ({
          id: 'c-new',
          ...data,
        }),
      );
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const endCustomer = makeEndCustomer({ phoneNumber: null });
      const result = await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer,
        contactPhone: '  +14155550199  ',
      });

      expect(prisma.customer.findUnique).toHaveBeenCalledWith({
        where: {
          restaurantId_phone: {
            restaurantId: 'r-1',
            phone: '+14155550199',
          },
        },
      });
      expect(prisma.customer.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            phone: '+14155550199',
            endCustomerId: 'ec-1',
          }),
        }),
      );
      expect(result).toEqual(expect.objectContaining({ id: 'c-new' }));
    });

    it('prefers the verified account phone over the typed one', async () => {
      const prisma = makePrisma();
      prisma.customer.findUnique.mockResolvedValue(null);
      prisma.customer.create.mockImplementation(
        ({ data }: { data: Record<string, unknown> }) => ({
          id: 'c-new',
          ...data,
        }),
      );
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer: makeEndCustomer({ phoneNumber: '+14155550132' }),
        contactPhone: '+14155550188',
      });

      expect(prisma.customer.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ phone: '+14155550132' }),
        }),
      );
    });

    // The takeover guard: a typed number is an unverified claim, so it must not
    // absorb a walk-in row and its loyalty balance.
    it('does NOT auto-link a walk-in customer when the phone is unverified', async () => {
      const prisma = makePrisma();
      prisma.customer.findUnique.mockResolvedValue({
        id: 'c-walkin',
        endCustomerId: null,
        phone: '+14155550199',
      });
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const result = await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer: makeEndCustomer({ phoneNumber: null }),
        contactPhone: '+14155550199',
      });

      expect(prisma.customer.update).not.toHaveBeenCalled();
      // Still usable for the order itself — only the identity merge is withheld.
      expect(result).toEqual(expect.objectContaining({ id: 'c-walkin' }));
    });

    it('still auto-links a walk-in customer when the phone is verified', async () => {
      const prisma = makePrisma();
      prisma.customer.findUnique.mockResolvedValue({
        id: 'c-walkin',
        endCustomerId: null,
        phone: '+14155550132',
      });
      prisma.customer.update.mockResolvedValue({
        id: 'c-walkin',
        endCustomerId: 'ec-1',
        phone: '+14155550132',
      });
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      const result = await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer: makeEndCustomer({ phoneNumber: '+14155550132' }),
      });

      expect(prisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'c-walkin' },
        data: { endCustomerId: 'ec-1' },
      });
      expect(result).toEqual(
        expect.objectContaining({ endCustomerId: 'ec-1' }),
      );
    });
  });

  describe('findOrLinkCustomer — with encryption enabled', () => {
    let saved: { fk?: string; bk?: string };
    beforeAll(() => {
      saved = {
        fk: process.env.FIELD_ENCRYPTION_KEY,
        bk: process.env.BLIND_INDEX_KEY,
      };
      process.env.FIELD_ENCRYPTION_KEY = 'a'.repeat(64);
      process.env.BLIND_INDEX_KEY = 'b'.repeat(48);
    });
    afterAll(() => {
      if (saved.fk !== undefined) process.env.FIELD_ENCRYPTION_KEY = saved.fk;
      else delete process.env.FIELD_ENCRYPTION_KEY;
      if (saved.bk !== undefined) process.env.BLIND_INDEX_KEY = saved.bk;
      else delete process.env.BLIND_INDEX_KEY;
    });

    it('looks up by blind index and writes encrypted, indexed PII', async () => {
      const prisma = {
        customer: {
          findFirst: jest.fn().mockResolvedValue(null),
          findUnique: jest.fn(),
          create: jest.fn(({ data }: any) =>
            Promise.resolve({ id: 'c-1', ...data }),
          ),
          update: jest.fn(),
        },
        endCustomer: { findUnique: jest.fn() },
      };
      const service = new CustomerLinkerService(prisma as any);

      const result = await service.findOrLinkCustomer({
        restaurantId: 'r-1',
        endCustomer: makeEndCustomer(),
      });

      // Dedup keyed on the blind index, never the encrypted phone column.
      expect(prisma.customer.findFirst).toHaveBeenCalledWith({
        where: { restaurantId: 'r-1', phoneIndex: blindIndex('+14155550132') },
      });
      expect(prisma.customer.findUnique).not.toHaveBeenCalled();

      const written = prisma.customer.create.mock.calls[0][0].data;
      expect(written.phone).not.toBe('+14155550132'); // ciphertext
      expect(decryptField(written.phone)).toBe('+14155550132');
      expect(written.phoneIndex).toBe(blindIndex('+14155550132'));

      // Caller receives decrypted PII (matches pre-encryption behaviour).
      expect(result.phone).toBe('+14155550132');
    });
  });

  describe('assertPhoneAvailable', () => {
    it('resolves when the phone is not used by any EndCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.endCustomer.findUnique.mockResolvedValue(null);

      await expect(
        service.assertPhoneAvailable('ec-1', '+14155550132'),
      ).resolves.toBeUndefined();
    });

    it('resolves when the phone belongs to the same EndCustomer (idempotent)', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-1',
        phoneNumber: '+14155550132',
      });

      await expect(
        service.assertPhoneAvailable('ec-1', '+14155550132'),
      ).resolves.toBeUndefined();
    });

    it('throws ConflictException when the phone belongs to a different EndCustomer', async () => {
      const prisma = makePrisma();
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      const service = new CustomerLinkerService(prisma as any);

      prisma.endCustomer.findUnique.mockResolvedValue({
        id: 'ec-OTHER',
        phoneNumber: '+14155550132',
      });

      await expect(
        service.assertPhoneAvailable('ec-1', '+14155550132'),
      ).rejects.toThrow(
        new ConflictException(
          'This phone is already linked to another account. Please sign in with it instead.',
        ),
      );
    });
  });
});

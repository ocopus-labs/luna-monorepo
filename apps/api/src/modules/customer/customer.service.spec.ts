import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CustomerService } from './customer.service';
import { encryptField, decryptField, blindIndex } from 'src/lib/crypto';

/**
 * Field-level PII encryption for customers (compliance 3.3). Proves the
 * encrypt-write / decrypt-read symmetry and — critically — that dedup and
 * search key off the deterministic blind index, since AES-GCM's random IV makes
 * the encrypted `phone` column useless for equality. Also proves the update
 * path re-encrypts instead of silently downgrading a row to plaintext.
 */

const makeMocks = () => {
  const tx = {
    customer: {
      create: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'c-1', ...data }),
      ),
      update: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'c-1', ...data }),
      ),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    customer: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    order: { count: jest.fn().mockResolvedValue(0) },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  };
  const service = new CustomerService(prisma as any);
  return { service, prisma, tx };
};

const KEY = 'a'.repeat(64); // 32-byte AES key as 64 hex chars
const BLIND = 'b'.repeat(48);

describe('CustomerService — field encryption enabled', () => {
  let saved: { fk?: string; bk?: string };
  beforeAll(() => {
    saved = {
      fk: process.env.FIELD_ENCRYPTION_KEY,
      bk: process.env.BLIND_INDEX_KEY,
    };
    process.env.FIELD_ENCRYPTION_KEY = KEY;
    process.env.BLIND_INDEX_KEY = BLIND;
  });
  afterAll(() => {
    process.env.FIELD_ENCRYPTION_KEY = saved.fk;
    process.env.BLIND_INDEX_KEY = saved.bk;
    if (saved.fk === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
    if (saved.bk === undefined) delete process.env.BLIND_INDEX_KEY;
  });

  describe('create', () => {
    it('stores ciphertext + blind index and returns decrypted PII', async () => {
      const { service, prisma, tx } = makeMocks();

      const { customer } = await service.create(
        'r-1',
        { name: 'Jane', phone: '+15551234567', email: 'jane@x.com' } as any,
        'u-1',
      );

      // Dedup is keyed by the blind index, not the encrypted phone column.
      expect(prisma.customer.findFirst).toHaveBeenCalledWith({
        where: { restaurantId: 'r-1', phoneIndex: blindIndex('+15551234567') },
      });

      const written = tx.customer.create.mock.calls[0][0].data;
      expect(written.phone).not.toBe('+15551234567'); // ciphertext
      expect(decryptField(written.phone)).toBe('+15551234567'); // round-trips
      expect(written.phoneIndex).toBe(blindIndex('+15551234567'));
      expect(written.emailIndex).toBe(blindIndex('jane@x.com'));

      // API response is decrypted.
      expect(customer.phone).toBe('+15551234567');
      expect(customer.email).toBe('jane@x.com');
    });

    it('rejects a duplicate found via the blind index', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue({ id: 'dupe' });
      await expect(
        service.create('r-1', { name: 'J', phone: '+1555' } as any, 'u-1'),
      ).rejects.toThrow(ConflictException);
    });

    it('maps a concurrent DB unique violation (P2002) to a Conflict', async () => {
      const { service, prisma } = makeMocks();
      // Pre-check passes, but the row loses the race at the unique constraint.
      const p2002 = new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'test',
      });
      prisma.$transaction.mockRejectedValue(p2002);
      await expect(
        service.create('r-1', { name: 'J', phone: '+1555' } as any, 'u-1'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('update', () => {
    const encryptedExisting = {
      id: 'c-1',
      restaurantId: 'r-1',
      phone: encryptField('+1oldphone'),
      phoneIndex: blindIndex('+1oldphone'),
      email: null,
    };

    it('re-encrypts a changed phone and recomputes the index (no plaintext downgrade)', async () => {
      const { service, prisma, tx } = makeMocks();
      prisma.customer.findFirst
        .mockResolvedValueOnce(encryptedExisting) // initial load
        .mockResolvedValueOnce(null); // dup check

      await service.update('r-1', 'c-1', { phone: '+1newphone' } as any, 'u-1');

      const written = tx.customer.update.mock.calls[0][0].data;
      expect(written.phone).not.toBe('+1newphone'); // encrypted, not raw
      expect(decryptField(written.phone)).toBe('+1newphone');
      expect(written.phoneIndex).toBe(blindIndex('+1newphone'));
    });

    it('compares against the decrypted phone when checking for duplicates', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst
        .mockResolvedValueOnce(encryptedExisting)
        .mockResolvedValueOnce({ id: 'other' }); // a duplicate exists

      await expect(
        service.update('r-1', 'c-1', { phone: '+1different' } as any, 'u-1'),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('reads', () => {
    it('findById decrypts the stored PII', async () => {
      const { service, prisma } = makeMocks();
      prisma.customer.findFirst.mockResolvedValue({
        id: 'c-1',
        restaurantId: 'r-1',
        phone: encryptField('+1secret'),
        email: encryptField('e@x.com'),
      });

      const { customer } = await service.findById('r-1', 'c-1');
      expect(customer.phone).toBe('+1secret');
      expect(customer.email).toBe('e@x.com');
    });

    it('findAll searches phone/email via the blind index', async () => {
      const { service, prisma } = makeMocks();
      await service.findAll('r-1', { search: '+1findme' });

      const where = prisma.customer.findMany.mock.calls[0][0].where;
      expect(where.OR).toEqual(
        expect.arrayContaining([
          { phoneIndex: blindIndex('+1findme') },
          { emailIndex: blindIndex('+1findme') },
        ]),
      );
    });
  });
});

describe('CustomerService — encryption disabled (dev)', () => {
  let saved: { fk?: string; bk?: string };
  beforeAll(() => {
    saved = {
      fk: process.env.FIELD_ENCRYPTION_KEY,
      bk: process.env.BLIND_INDEX_KEY,
    };
    delete process.env.FIELD_ENCRYPTION_KEY;
    delete process.env.BLIND_INDEX_KEY;
  });
  afterAll(() => {
    if (saved.fk !== undefined) process.env.FIELD_ENCRYPTION_KEY = saved.fk;
    if (saved.bk !== undefined) process.env.BLIND_INDEX_KEY = saved.bk;
  });

  it('stores plaintext and dedups via the unique phone constraint', async () => {
    const { service, prisma, tx } = makeMocks();

    await service.create('r-1', { name: 'J', phone: '+1555' } as any, 'u-1');

    // Falls back to the DB unique constraint, not the (empty) blind index.
    expect(prisma.customer.findUnique).toHaveBeenCalledWith({
      where: { restaurantId_phone: { restaurantId: 'r-1', phone: '+1555' } },
    });
    const written = tx.customer.create.mock.calls[0][0].data;
    expect(written.phone).toBe('+1555'); // plaintext
    expect(written.phoneIndex).toBeNull();
  });
});

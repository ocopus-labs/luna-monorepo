// AuditLogService comes from the lib/common barrel, which transitively loads
// the ESM-only better-auth dep; stub it so the unit loads in isolation.
jest.mock('src/lib/common', () => ({
  AuditLogService: class AuditLogService {},
}));

import { ReservationService } from './reservation.service';
import { encryptField, decryptField } from 'src/lib/crypto';

/**
 * Field encryption for reservation contact PII (compliance 3.3). Proves phone/
 * email are encrypted at rest and decrypted on read (round-trip), that name is
 * intentionally left plaintext, and that the audit log carries no raw PII.
 */
const makeService = () => {
  const prisma = {
    reservation: {
      create: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'res-1', ...data }),
      ),
      findFirst: jest.fn(),
      update: jest.fn(({ data }: any) =>
        Promise.resolve({ id: 'res-1', ...data }),
      ),
    },
  };
  const audit = { create: jest.fn().mockResolvedValue({}) };
  const service = new ReservationService(prisma as any, audit as any);
  return { service, prisma, audit };
};

const dto = {
  customerName: 'Jane Diner',
  customerPhone: '+15551234567',
  customerEmail: 'jane@example.com',
  partySize: 2,
  reservationDate: '2026-08-01',
  reservationTime: '19:30',
};

describe('ReservationService — contact PII encryption', () => {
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

  it('encrypts phone/email on create, leaves name plaintext, returns decrypted', async () => {
    const { service, prisma, audit } = makeService();

    const result = await service.create('r-1', dto as any, 'u-1');

    const written = prisma.reservation.create.mock.calls[0][0].data;
    expect(written.customerName).toBe('Jane Diner'); // not encrypted
    expect(written.customerPhone).not.toBe('+15551234567'); // ciphertext
    expect(decryptField(written.customerPhone)).toBe('+15551234567');
    expect(decryptField(written.customerEmail)).toBe('jane@example.com');

    // API response is decrypted.
    expect(result.customerPhone).toBe('+15551234567');
    expect(result.customerEmail).toBe('jane@example.com');

    // Audit log carries no raw PII (no name/phone/email).
    const details = audit.create.mock.calls[0][5];
    expect(details).toEqual({ reservationDate: '2026-08-01' });
  });

  it('stores null for an absent phone/email', async () => {
    const { service, prisma } = makeService();
    await service.create(
      'r-1',
      { ...dto, customerPhone: undefined, customerEmail: '' } as any,
      'u-1',
    );
    const written = prisma.reservation.create.mock.calls[0][0].data;
    expect(written.customerPhone).toBeNull();
    expect(written.customerEmail).toBeNull();
  });

  it('findById decrypts stored ciphertext', async () => {
    const { service, prisma } = makeService();
    prisma.reservation.findFirst.mockResolvedValue({
      id: 'res-1',
      restaurantId: 'r-1',
      customerName: 'Jane Diner',
      customerPhone: encryptField('+15559999999'),
      customerEmail: encryptField('secret@x.com'),
    });

    const result = await service.findById('r-1', 'res-1');
    expect(result.customerPhone).toBe('+15559999999');
    expect(result.customerEmail).toBe('secret@x.com');
  });

  it('re-encrypts a changed phone on update (no plaintext downgrade)', async () => {
    const { service, prisma } = makeService();
    prisma.reservation.findFirst.mockResolvedValue({
      id: 'res-1',
      restaurantId: 'r-1',
      status: 'pending',
      tableId: null,
      reservationDate: '2026-08-01',
      reservationTime: '19:30',
      duration: null,
    });

    await service.update(
      'r-1',
      'res-1',
      { customerPhone: '+1444' } as any,
      'u-1',
    );

    const written = prisma.reservation.update.mock.calls[0][0].data;
    expect(written.customerPhone).not.toBe('+1444');
    expect(decryptField(written.customerPhone)).toBe('+1444');
  });
});

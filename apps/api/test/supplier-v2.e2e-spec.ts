// RX-02 supplier v2 against a REAL database (pos_test): the new columns, the
// per-business unique code (including the database's own unique index, as a
// racing writer would hit it), sealed bank details at rest, the opening
// balance's DECIMAL and DATE round-trip, and the SQL CHECKs.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/supplier-v2.e2e-spec.ts
import { randomBytes, randomUUID } from 'crypto';

// Field encryption on, with a throwaway key for this process only.
process.env.FIELD_ENCRYPTION_KEY = randomBytes(32).toString('hex');
process.env.BLIND_INDEX_KEY = randomBytes(32).toString('hex');

import { isCiphertextEnvelope } from 'src/lib/crypto';
import { PrismaService } from 'src/modules/prisma';
import { SupplierService } from 'src/modules/purchase-order';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

d('RX-02 supplier v2 on pos_test', () => {
  let prisma: PrismaService;
  let service: SupplierService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const bizA = randomUUID();
  const bizB = randomUUID();
  const mgr = { userId: ownerId, role: 'manager' };
  const BANK = {
    holder: `Holder ${run}`,
    accountNumber: '001122334455',
    ifsc: 'ICIC0004321',
  };

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `rx02-${run}@example.test`,
        name: 'RX02 Owner',
      },
    });
    for (const id of [bizA, bizB]) {
      await prisma.business.create({
        data: {
          id,
          name: `RX02 ${run} ${id.slice(0, 4)}`,
          slug: `rx02-${run}-${id.slice(0, 6)}`,
          ownerId,
          currency: 'INR',
          address: { city: 'Pune' },
          contact: {},
          businessInfo: {},
          settings: {},
        } as never,
      });
    }
    service = new SupplierService(prisma);
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestAuditRows(prisma, [bizA, bizB]);
    await prisma.business.deleteMany({ where: { id: { in: [bizA, bizB] } } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('creates with every v2 field; the bank details are an envelope at rest', async () => {
    const s = await service.create(
      bizA,
      {
        name: `Dairy Direct ${run}`,
        code: 'sup-001',
        taxId: '27AAPFU0939F1ZV',
        city: 'Pune',
        pincode: '411001',
        creditDays: 45,
        bank: BANK,
        openingBalance: 12500.5,
        openingBalanceOn: '2026-04-01',
      },
      mgr,
    );
    expect(s).toMatchObject({
      code: 'SUP-001',
      stateCode: '27',
      pan: 'AAPFU0939F',
      creditDays: 45,
      bankAccountLast4: '4455',
      openingBalance: '12500.50',
      openingBalanceOn: '2026-04-01',
      openingBalanceCurrency: 'INR',
    });
    const [raw] = await prisma.$queryRaw<
      { bank_details: string; opening_balance: string }[]
    >`SELECT "bank_details", "opening_balance"::text FROM "suppliers" WHERE "id" = ${s.id}`;
    expect(isCiphertextEnvelope(raw.bank_details)).toBe(true);
    expect(raw.bank_details).not.toContain(BANK.accountNumber);
    expect(raw.opening_balance).toBe('12500.50');
    await expect(service.bankDetails(bizA, s.id, mgr)).resolves.toEqual(BANK);
  });

  it('a duplicate code in the same business is SUPPLIER_CODE_TAKEN; another business may reuse it', async () => {
    await expect(
      service.create(bizA, { name: `Other ${run}`, code: 'SUP-001' }, mgr),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_CODE_TAKEN' } });
    await expect(
      service.create(bizB, { name: `Other ${run}`, code: 'SUP-001' }, mgr),
    ).resolves.toMatchObject({ code: 'SUP-001' });
  });

  it('the unique index itself refuses a racing duplicate code (P2002 maps to the code)', async () => {
    // Skip the service pre-check (it runs on the transaction client) to hit
    // the index, as a concurrent writer would.
    const spy = jest
      .spyOn(
        SupplierService as unknown as {
          assertCodeFree: (...a: unknown[]) => Promise<void>;
        },
        'assertCodeFree',
      )
      .mockResolvedValueOnce(undefined);
    await expect(
      service.create(bizA, { name: `Racer ${run}`, code: 'SUP-001' }, mgr),
    ).rejects.toMatchObject({ response: { code: 'SUPPLIER_CODE_TAKEN' } });
    spy.mockRestore();
  });

  it('the CHECKs hold the line below the service', async () => {
    const base = {
      businessId: bizA,
      createdBy: ownerId,
    };
    await expect(
      prisma.supplier.create({
        data: { ...base, name: 'x1', nameKey: `x1-${run}`, pan: 'bad' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.supplier.create({
        data: { ...base, name: 'x2', nameKey: `x2-${run}`, code: 'lower' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.supplier.create({
        data: {
          ...base,
          name: 'x3',
          nameKey: `x3-${run}`,
          bankDetails: 'v1:x',
          bankAccountLast4: null,
        },
      }),
    ).rejects.toThrow();
  });

  it('the real audit rows carry no account number, IFSC or holder', async () => {
    const rows = await prisma.auditLog.findMany({
      where: {
        businessId: bizA,
        resource: { in: ['supplier', 'supplier_export'] },
      },
      select: { action: true, details: true },
    });
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['CREATE', 'supplier.bank_viewed']),
    );
    const text = JSON.stringify(rows);
    expect(text).not.toContain(BANK.accountNumber);
    expect(text).not.toContain(BANK.ifsc);
    expect(text).not.toContain(BANK.holder);
  });

  it('a non-zero opening balance without a currency is refused by the database', async () => {
    await expect(
      prisma.supplier.create({
        data: {
          businessId: bizA,
          createdBy: ownerId,
          name: 'x4',
          nameKey: `x4-${run}`,
          openingBalance: '10',
        },
      }),
    ).rejects.toThrow();
  });

  it('export carries the v2 columns and no bank details', async () => {
    const { csv } = await service.exportCsv(bizA, {}, mgr);
    expect(csv).toContain('SUP-001');
    expect(csv).toContain('Maharashtra,27,27AAPFU0939F1ZV,AAPFU0939F');
    expect(csv).toContain('12500.50');
    expect(csv).not.toContain(BANK.accountNumber);
    expect(csv).not.toContain(BANK.ifsc);
  });
});

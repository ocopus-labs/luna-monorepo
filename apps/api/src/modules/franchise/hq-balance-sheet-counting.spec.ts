/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
jest.mock('src/lib/billing', () => {
  const actual: Record<string, unknown> = jest.requireActual('src/lib/billing');
  return {
    ...actual,
    outletCoverage: jest.fn(
      async (_p: unknown, ids: string[]) =>
        new Map(ids.map((id) => [id, { state: 'covered', graceUntil: null }])),
    ),
  };
});

import { HqBalanceSheetService } from './hq-balance-sheet.service';

/**
 * CQ-25: the HQ balance sheet names an outlet whose year profit it counts
 * only from its first whole books day in the brand. The note never changes
 * what is read: the same statements run with or without it.
 */

const IST = 'Asia/Kolkata';
const NOW = new Date('2026-10-27T06:30:00Z');
const JOINED = new Date('2026-08-10T06:00:00Z'); // 10 Aug 11:30 IST

function makeService(createdAt?: Date, relation = 'company') {
  const raw: Array<{ sql: string; values: unknown[] }> = [];
  const outlet = {
    id: 'b-and',
    name: 'Mehta Fashions Andheri',
    slug: 'and',
    status: 'active',
    businessKind: 'store',
    currency: 'INR',
    timezone: IST,
    franchiseRelation: relation,
    hqAccess: 'manager',
    franchiseJoinedAt: JOINED,
    ...(createdAt ? { createdAt } : {}),
  };
  const prisma: any = {
    franchise: { findUnique: jest.fn(async () => ({ status: 'active' })) },
    franchiseUser: {
      findFirst: jest.fn(async () => ({ id: 'fu', role: 'franchise_owner' })),
    },
    franchiseUserOutlet: { findMany: jest.fn(async () => []) },
    business: {
      findMany: jest.fn(async ({ where }: any) =>
        where.franchiseId
          ? [outlet]
          : [
              {
                id: 'b-and',
                settings: {},
                address: null,
                currency: 'INR',
                enabledFeatures: ['accounting-ledgers'],
              },
            ],
      ),
    },
    businessUser: { findMany: jest.fn(async () => []) },
    ledgerPeriodLock: { findMany: jest.fn(async () => []) },
    $queryRaw: jest.fn(async (q: any) => {
      raw.push({ sql: q.sql, values: q.values });
      return [];
    }),
  };
  return { service: new HqBalanceSheetService(prisma), raw };
}

describe('HQ balance sheet: counting from the join (CQ-25)', () => {
  it('names a company outlet that existed before it joined; reads exactly the same', async () => {
    const plain = makeService();
    const older = makeService(new Date('2025-01-01T00:00:00Z'));
    const a = await plain.service.balanceSheet('f', 'u', {}, NOW);
    const b = await older.service.balanceSheet('f', 'u', {}, NOW);
    expect(older.raw).toEqual(plain.raw);
    const { countingFrom: noteA, ...restA } = a;
    const { countingFrom: noteB, ...restB } = b;
    expect(restB).toEqual(restA);
    expect(noteA).toEqual([]);
    expect(noteB).toEqual([
      {
        businessId: 'b-and',
        name: 'Mehta Fashions Andheri',
        relation: 'company',
        joinedAt: JOINED.toISOString(),
        timeZone: IST,
        from: '2026-08-11',
        clip: 'books',
      },
    ]);
  });

  it('a franchisee is named the same way; its year read still starts after the join', async () => {
    const { service, raw } = makeService(
      new Date('2025-01-01T00:00:00Z'),
      'franchisee',
    );
    const out = await service.balanceSheet('f', 'u', {}, NOW);
    expect(out.countingFrom.map((n) => n.relation)).toEqual(['franchisee']);
    // The year statement reads from the first whole books day, never the FY start.
    expect(raw[1].values).toEqual(expect.arrayContaining(['2026-08-11']));
    expect(raw[1].values).not.toContain('2026-04-01');
  });

  it('no note before the outlet joined (it is left out) or when the year starts after the join', async () => {
    const { service } = makeService(new Date('2025-01-01T00:00:00Z'));
    const before = await service.balanceSheet(
      'f',
      'u',
      { asOf: '2026-07-31' },
      NOW,
    );
    expect(before.countingFrom).toEqual([]);
    const nextYear = await service.balanceSheet(
      'f',
      'u',
      { asOf: '2027-05-01' },
      new Date('2027-05-02T06:00:00Z'),
    );
    expect(nextYear.countingFrom).toEqual([]);
  });
});

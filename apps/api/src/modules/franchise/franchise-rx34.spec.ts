/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});

jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

jest.mock('src/lib/reporting', () => {
  const actual: Record<string, unknown> =
    jest.requireActual('src/lib/reporting');
  return { ...actual, rollupPlan: jest.fn(), rolledSalesFigures: jest.fn() };
});

import { FranchiseService } from './franchise.service';
import { HqReportingService } from './hq-reporting.service';
import { rollupPlan, rolledSalesFigures } from 'src/lib/reporting';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';

// RX-36: every outlet is on Enterprise here (coverage has its own specs).
jest.mock('src/lib/billing', () => {
  const actual: Record<string, unknown> = jest.requireActual('src/lib/billing');
  return {
    ...actual,
    outletCoverage: jest.fn((_p: unknown, ids: readonly string[]) =>
      Promise.resolve(
        new Map(
          ids.map((id) => [
            id,
            {
              businessId: id,
              state: 'covered',
              via: 'plan',
              scope: 'franchise',
              graceUntil: null,
            },
          ]),
        ),
      ),
    ),
  };
});

/**
 * RX-34 (franchise-plan F2): franchise audit rows on every mutation, the
 * area-manager scope (`setStaffOutlets`, invite), and HQ reads through
 * `hqScope` with joined_at clipping.
 */

const FOUNDER = 'u-founder';
const AREA = 'u-area';
const F = 'f-1';
const JOINED = new Date('2026-01-01T00:00:00Z');

type Member = { id: string; userId: string; role: string; status: string };

function makeService(opts: {
  members?: Member[];
  outlets?: Array<Record<string, unknown> & { id: string }>;
  area?: string[];
}) {
  const members = opts.members ?? [
    {
      id: 'fu-founder',
      userId: FOUNDER,
      role: 'franchise_owner',
      status: 'active',
    },
    { id: 'fu-area', userId: AREA, role: 'area_manager', status: 'active' },
  ];
  const byUser = new Map(members.map((m) => [m.userId, m]));
  const outlets = (opts.outlets ?? []).map((o) => ({
    franchiseId: F,
    status: 'active',
    franchiseJoinedAt: JOINED,
    franchiseRelation: 'company',
    hqAccess: 'manager',
    // Pricing v4: the founder's own outlets (company outlets).
    ownerId: FOUNDER,
    ...o,
  }));
  let area = [...(opts.area ?? [])];
  const store = new Map<string, unknown>();
  const cacheManager = {
    get: jest.fn(async (k: string) => store.get(k)),
    set: jest.fn(async (k: string, v: unknown) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
  };
  const inFranchise = (where: any) =>
    outlets.filter(
      (b) =>
        (!where.franchiseId || b.franchiseId === where.franchiseId) &&
        (where.status === 'active'
          ? b.status === 'active'
          : where.status?.not
            ? b.status !== where.status.not
            : true) &&
        (!where.id?.in || where.id.in.includes(b.id)) &&
        (typeof where.id !== 'string' || b.id === where.id),
    );
  const prisma: any = {
    franchise: {
      findUnique: jest.fn(async () => ({
        id: F,
        ownerId: FOUNDER,
        status: 'active',
      })),
      findMany: jest.fn(async () => [{ id: F, ownerId: FOUNDER }]),
    },
    franchiseUser: {
      findFirst: jest.fn(
        async ({ where }: any) => byUser.get(where.userId) ?? null,
      ),
      findUnique: jest.fn(
        async ({ where }: any) =>
          byUser.get(where.franchiseId_userId.userId) ?? null,
      ),
      // RX-42 roster reads select the person and an area manager's outlets.
      findMany: jest.fn(async () =>
        members.map((m) => ({
          ...m,
          joinedAt: new Date(0),
          user: { name: m.userId, email: `${m.userId}@x.test`, image: null },
          outlets:
            m.role === 'area_manager'
              ? area.map((businessId) => ({ businessId }))
              : [],
        })),
      ),
      create: jest.fn(async ({ data }: any) => ({
        id: 'fu-new',
        ...data,
        user: {},
      })),
      count: jest.fn(async () => 1),
    },
    franchiseUserOutlet: {
      findMany: jest.fn(async () => area.map((businessId) => ({ businessId }))),
      deleteMany: jest.fn(async ({ where }: any) => {
        if (where.businessId?.notIn) {
          area = area.filter((id) => where.businessId.notIn.includes(id));
        }
        return { count: 0 };
      }),
      createMany: jest.fn(async ({ data }: any) => {
        for (const d of data)
          if (!area.includes(d.businessId)) area.push(d.businessId);
        return { count: data.length };
      }),
    },
    franchiseInvite: {
      updateMany: jest.fn(async () => ({ count: 0 })),
    },
    franchiseAuditLog: {
      create: jest.fn(async () => ({ id: 'fa' })),
      createMany: jest.fn(async () => ({ count: 1 })),
    },
    business: {
      findMany: jest.fn(async ({ where }: any) => inFranchise(where)),
      count: jest.fn(async ({ where }: any) => inFranchise(where).length),
      findUnique: jest.fn(async () => ({ slug: 'x', franchiseId: F })),
      findFirst: jest.fn(
        async ({ where }: any) => inFranchise(where)[0] ?? null,
      ),
      updateMany: jest.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => ({
        id: where.id,
        franchiseRelation: 'company',
        hqAccess: 'manager',
        configSource: 'hybrid',
      })),
    },
    businessUser: { findMany: jest.fn(async () => []) },
    user: {
      findUnique: jest.fn(async () => ({ id: 'u-new', email: 'n@x.test' })),
    },
    auditLog: {
      create: jest.fn(async () => ({ id: 'al' })),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
    },
    // ML-1 restamp of the join's history window.
    $executeRaw: jest.fn().mockResolvedValue(1),
    // The share-locked re-checks (RX-34 M1) answer from the fixtures; any
    // other raw read (orders placed) answers empty unless a test says so.
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...v: any[]) => {
      // Prisma.sql objects (orders placed) aren't template arrays.
      if (!Array.isArray(strings)) return [];
      const sql = strings.join('?');
      if (sql.includes('FROM businesses') && sql.includes('FOR SHARE')) {
        const [ids, franchiseId] = v as [string[], string];
        return outlets
          .filter(
            (b) =>
              ids.includes(b.id) &&
              b.franchiseId === franchiseId &&
              b.status !== 'deleted',
          )
          .map((b) => ({ id: b.id }));
      }
      // RX-35: linkOutletInTx re-checks the brand is active.
      if (sql.includes('FROM franchises') && sql.includes('FOR SHARE')) {
        return [{ status: 'active' }];
      }
      if (sql.includes('FROM franchise_users') && sql.includes('FOR SHARE')) {
        const m = members.find((x) => x.id === v[0]);
        return m && m.status === 'active' ? [{ role: m.role }] : [];
      }
      return [];
    }),
    $transaction: jest.fn(async (cb: any) => cb(prisma)),
  };
  const service = new FranchiseService(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    cacheManager as never,
  );
  return { service, prisma, store, area: () => area };
}

const auditActions = (prisma: any): string[] => [
  ...prisma.franchiseAuditLog.create.mock.calls.map(
    (c: any) => c[0].data.action,
  ),
  ...prisma.franchiseAuditLog.createMany.mock.calls.flatMap((c: any) =>
    c[0].data.map((d: any) => d.action),
  ),
];

describe('RX-34 franchise audit rows', () => {
  it('adding an outlet writes a franchise row and an outlet audit row in its transaction', async () => {
    const { service, prisma } = makeService({});
    prisma.business.findUnique.mockResolvedValueOnce({
      id: 'b-1',
      franchiseId: null,
      ownerId: FOUNDER,
    });
    await service.addBusiness(F, { businessId: 'b-1' }, FOUNDER);
    expect(auditActions(prisma)).toEqual(['franchise.outlet_added']);
    expect(prisma.franchiseAuditLog.create.mock.calls[0][0].data).toMatchObject(
      {
        franchiseId: F,
        actorUserId: FOUNDER,
        targetType: 'outlet',
        businessId: 'b-1',
        details: { relation: 'company', hqAccess: 'manager' },
      },
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          businessId: 'b-1',
          action: 'franchise.outlet_linked',
        }),
      }),
    );
  });

  it('removing an outlet drops its area scopes and is audited on both sides', async () => {
    const { service, prisma } = makeService({ outlets: [{ id: 'b-1' }] });
    await service.removeBusiness(F, 'b-1', FOUNDER);
    expect(prisma.franchiseUserOutlet.deleteMany).toHaveBeenCalledWith({
      where: { franchiseId: F, businessId: 'b-1' },
    });
    expect(auditActions(prisma)).toEqual(['franchise.outlet_removed']);
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'franchise.outlet_unlinked' }),
      }),
    );
  });

  it('member writes are audited without the invitee’s email', async () => {
    const { service, prisma } = makeService({
      outlets: [{ id: 'b-1' }],
    });
    prisma.franchiseUser.findUnique.mockResolvedValueOnce(null);
    await service.inviteStaff(
      F,
      { email: 'n@x.test', role: 'area_manager', businessIds: ['b-1'] },
      FOUNDER,
    );
    const row = prisma.franchiseAuditLog.create.mock.calls[0][0].data;
    expect(row).toMatchObject({
      action: 'franchise.member_added',
      targetId: 'u-new',
      details: { role: 'area_manager', outlets: ['b-1'] },
    });
    expect(JSON.stringify(row)).not.toContain('n@x.test');
    expect(prisma.franchiseUserOutlet.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          { franchiseId: F, franchiseUserId: 'fu-new', businessId: 'b-1' },
        ],
      }),
    );
  });

  it('an area manager invited with an outlet of another brand is refused, nothing written', async () => {
    const { service, prisma } = makeService({ outlets: [{ id: 'b-1' }] });
    prisma.franchiseUser.findUnique.mockResolvedValueOnce(null);
    await expect(
      service.inviteStaff(
        F,
        {
          email: 'n@x.test',
          role: 'area_manager',
          businessIds: ['b-1', 'b-other'],
        },
        FOUNDER,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'FRANCHISE_OUTLET_SCOPE_INVALID',
      }),
    });
    expect(prisma.franchiseUser.create).not.toHaveBeenCalled();
    expect(prisma.franchiseAuditLog.create).not.toHaveBeenCalled();
  });
});

describe('RX-34 setStaffOutlets (area manager scope)', () => {
  const outlets = [{ id: 'b-1' }, { id: 'b-2' }, { id: 'b-3' }];

  it('replaces the scope, audits added/removed and drops both sets’ access caches', async () => {
    const { service, prisma, store, area } = makeService({
      outlets,
      area: ['b-1', 'b-2'],
    });
    store.set(accessCacheKeys.membership(AREA, 'b-1'), { role: 'manager' });
    store.set(accessCacheKeys.membership(AREA, 'b-3'), null);

    const r = await service.setStaffOutlets(F, AREA, ['b-3', 'b-2'], FOUNDER);

    expect(r).toEqual({ userId: AREA, businessIds: ['b-2', 'b-3'] });
    expect(area().sort()).toEqual(['b-2', 'b-3']);
    expect(prisma.franchiseAuditLog.create.mock.calls[0][0].data).toMatchObject(
      {
        action: 'franchise.member_scope_changed',
        targetId: AREA,
        details: { added: ['b-3'], removed: ['b-1'] },
      },
    );
    expect(store.has(accessCacheKeys.membership(AREA, 'b-1'))).toBe(false);
    expect(store.has(accessCacheKeys.membership(AREA, 'b-3'))).toBe(false);
  });

  it.each([
    ['an outlet outside the franchise', AREA, ['b-1', 'b-x']],
    ['a member who is not an area manager', FOUNDER, ['b-1']],
  ])('400 FRANCHISE_OUTLET_SCOPE_INVALID for %s', async (_l, target, ids) => {
    const { service, prisma } = makeService({ outlets });
    await expect(
      service.setStaffOutlets(F, target, ids, FOUNDER),
    ).rejects.toMatchObject({
      status: 400,
      response: expect.objectContaining({
        code: 'FRANCHISE_OUTLET_SCOPE_INVALID',
      }),
    });
    expect(prisma.franchiseUserOutlet.createMany).not.toHaveBeenCalled();
  });

  it('only a franchise owner may change a scope', async () => {
    const { service } = makeService({ outlets });
    await expect(
      service.setStaffOutlets(F, AREA, ['b-1'], AREA),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'ROLE_REQUIRED' }),
    });
  });
});

describe('RX-34 HQ reads go through hqScope', () => {
  const outlets = [
    { id: 'b-1', name: 'Andheri', currency: 'INR', timezone: 'Asia/Kolkata' },
    { id: 'b-2', name: 'Bandra', currency: 'INR', timezone: 'Asia/Kolkata' },
  ];

  it('an area manager lists only its outlets', async () => {
    const { service } = makeService({ outlets, area: ['b-2'] });
    const rows = await service.getBusinesses(F, AREA);
    expect(rows.map((r: any) => r.id)).toEqual(['b-2']);
  });

  it('the activity view reads each outlet only from its join', async () => {
    const joinedLate = new Date('2026-09-01T06:00:00Z');
    const { service, prisma } = makeService({
      outlets: [outlets[0], { ...outlets[1], franchiseJoinedAt: joinedLate }],
    });
    await service.getAuditTrail(F, FOUNDER);
    expect(prisma.auditLog.findMany.mock.calls[0][0].where.OR).toEqual([
      { businessId: 'b-1', createdAt: { gte: JOINED } },
      { businessId: 'b-2', createdAt: { gte: joinedLate } },
    ]);
  });

  describe('sales are clipped at the join (no pre-join data)', () => {
    // 25 Oct 2026, 12:00 IST.
    const NOW = new Date('2026-10-25T06:30:00Z');
    beforeEach(() => {
      (rollupPlan as jest.Mock).mockReset();
      (rolledSalesFigures as jest.Mock).mockReset();
      // Every closed day rolled, today live.
      (rollupPlan as jest.Mock).mockImplementation(
        async (_p, rq: { from: string; to: string }) => ({
          rolled: rq.from < '2026-10-25' ? [rq.from] : [],
          live: [],
        }),
      );
      (rolledSalesFigures as jest.Mock).mockResolvedValue({
        netSales: 1,
        grossSales: 1,
        refunds: 0,
        tax: 0,
        bills: 1,
        creditNotes: 0,
        averageBill: 1,
        excluded: { count: 0, currencies: [] },
      });
    });

    it('a join mid-range starts the read at the join day, live from the join instant', async () => {
      // Joined 24 Oct 15:00 IST.
      const joined = new Date('2026-10-24T09:30:00Z');
      const { service } = makeService({
        outlets: [{ ...outlets[0], franchiseJoinedAt: joined }],
      });
      await service.getAggregatedAnalytics(
        F,
        FOUNDER,
        { from: '2026-10-20', to: '2026-10-24' },
        NOW,
      );
      const [, rq, plan] = (rolledSalesFigures as jest.Mock).mock.calls[0];
      expect(rq.from).toBe('2026-10-24');
      expect(plan.rolled).toEqual([]);
      const day = parseFinanceRange('2026-10-24', '2026-10-24', 'Asia/Kolkata');
      expect(plan.live).toEqual([
        { from: '2026-10-24', to: '2026-10-24', start: joined, end: day.end },
      ]);
    });

    it('a range wholly before the join reads an empty window', async () => {
      const joined = new Date('2026-10-24T09:30:00Z');
      const { service } = makeService({
        outlets: [{ ...outlets[0], franchiseJoinedAt: joined }],
      });
      await service.getAggregatedAnalytics(
        F,
        FOUNDER,
        { from: '2026-10-01', to: '2026-10-10' },
        NOW,
      );
      const [, , plan] = (rolledSalesFigures as jest.Mock).mock.calls[0];
      expect(plan.rolled).toEqual([]);
      expect(plan.live).toHaveLength(1);
      expect(plan.live[0].start).toEqual(plan.live[0].end);
      expect(rollupPlan).not.toHaveBeenCalled();
    });
  });

  describe('join clipping, every branch (money-path review)', () => {
    // 25 Oct 2026, 12:00 IST (a Sunday).
    const NOW = new Date('2026-10-25T06:30:00Z');
    const TZ = 'Asia/Kolkata';
    const dayOf = (k: string) => parseFinanceRange(k, k, TZ);
    let rollToday = false;

    const keys = (from: string, to: string) => {
      const out: string[] = [];
      for (
        let d = new Date(`${from}T00:00:00Z`);
        d.toISOString().slice(0, 10) <= to;
        d = new Date(d.getTime() + 86_400_000)
      ) {
        out.push(d.toISOString().slice(0, 10));
      }
      return out;
    };

    beforeEach(() => {
      rollToday = false;
      (rollupPlan as jest.Mock).mockReset();
      (rolledSalesFigures as jest.Mock).mockReset();
      // Closed days are rolled; the rest is one live run (as rollupPlan).
      (rollupPlan as jest.Mock).mockImplementation(
        async (_p, rq: { from: string; to: string }) => {
          const all = keys(rq.from, rq.to);
          const rolled = all.filter((k) => k < '2026-10-25' || rollToday);
          const rest = all.filter((k) => !rolled.includes(k));
          return {
            rolled,
            live: rest.length
              ? [
                  {
                    from: rest[0],
                    to: rest[rest.length - 1],
                    start: dayOf(rest[0]).start,
                    end: dayOf(rest[rest.length - 1]).end,
                  },
                ]
              : [],
          };
        },
      );
      (rolledSalesFigures as jest.Mock).mockResolvedValue({
        netSales: 1,
        grossSales: 1,
        refunds: 0,
        tax: 0,
        bills: 1,
        creditNotes: 0,
        averageBill: 1,
        excluded: { count: 0, currencies: [] },
      });
    });

    const outlet = (joined: Date, id = 'b-1') => ({
      id,
      name: id === 'b-1' ? 'Andheri' : 'Bandra',
      currency: 'INR',
      timezone: TZ,
      franchiseJoinedAt: joined,
    });
    type Plan = { rolled: string[]; live: any[] };
    type Call = [unknown, { from: string; to: string }, Plan];
    const salesCalls = () =>
      (rolledSalesFigures as jest.Mock).mock.calls as Call[];
    const isEmpty = (p: Plan) =>
      p.rolled.length === 0 &&
      p.live.length === 1 &&
      p.live[0].start.getTime() === p.live[0].end.getTime();
    /** `ordersPlaced` windows: [id, start, end] per raw (Prisma.sql) call. */
    const orderWindows = (prisma: any): unknown[][] =>
      prisma.$queryRaw.mock.calls
        .filter((c: any[]) => !Array.isArray(c[0]))
        .map((c: any[]) => c[0].values.slice(0, 3));

    it('(a)+(f) the join day not rolled (today): the live run and the orders window start at the join', async () => {
      const joined = new Date('2026-10-25T03:30:00Z'); // 09:00 IST today
      const { service, prisma } = makeService({ outlets: [outlet(joined)] });
      await service.getAggregatedAnalytics(
        F,
        FOUNDER,
        { from: '2026-10-20', to: '2026-10-25' },
        NOW,
      );
      const [, rq, plan] = salesCalls()[0];
      expect(rq.from).toBe('2026-10-25');
      expect(plan.rolled).toEqual([]);
      expect(plan.live).toEqual([
        { from: '2026-10-25', to: '2026-10-25', start: joined, end: NOW },
      ]);
      expect(orderWindows(prisma)[0]).toEqual(['b-1', joined, NOW]);
    });

    it('(b) the join day is the last day and rolled, cut at now: one live run [join, now)', async () => {
      rollToday = true;
      const joined = new Date('2026-10-25T03:30:00Z');
      const { service } = makeService({ outlets: [outlet(joined)] });
      await service.getAggregatedAnalytics(
        F,
        FOUNDER,
        { from: '2026-10-25', to: '2026-10-25' },
        NOW,
      );
      const [, , plan] = salesCalls()[0];
      expect(plan.rolled).toEqual([]);
      expect(plan.live).toEqual([
        { from: '2026-10-25', to: '2026-10-25', start: joined, end: NOW },
      ]);
    });

    it('(c) comparison: a join inside the previous window clips that side and marks the row partial', async () => {
      const joined = new Date('2026-10-18T04:30:00Z'); // 18 Oct 10:00 IST
      const { service, prisma } = makeService({ outlets: [outlet(joined)] });
      const c = await service.getLocationComparison(
        F,
        FOUNDER,
        { from: '2026-10-25', to: '2026-10-25', compare: 'week' } as never,
        NOW,
      );
      const prev = salesCalls().find((x) => x[1].to === '2026-10-18');
      expect(prev[1].from).toBe('2026-10-18');
      expect(prev[2].rolled).toEqual([]);
      expect(prev[2].live[0].start).toEqual(joined);
      // The previous orders window starts at the join.
      expect(orderWindows(prisma)[1][1]).toEqual(joined);
      expect(c.currencies[0].outlets[0].partial).toBe(true);
      expect(c.partial).toBe(true);
    });

    it('CQ-25: a company outlet that sold before it joined is named, its figures unchanged', async () => {
      const joined = new Date('2026-10-18T04:30:00Z'); // 18 Oct 10:00 IST
      const q = {
        from: '2026-10-25',
        to: '2026-10-25',
        compare: 'week',
      } as never;
      const plain = makeService({ outlets: [outlet(joined)] });
      const a = await plain.service.getLocationComparison(F, FOUNDER, q, NOW);
      const callsA = salesCalls().map((c) => [c[1], c[2]]);
      (rolledSalesFigures as jest.Mock).mockClear();
      const older = makeService({
        outlets: [
          { ...outlet(joined), createdAt: new Date('2025-01-01T00:00:00Z') },
        ],
      });
      const b = await older.service.getLocationComparison(F, FOUNDER, q, NOW);
      // Same windows read, same figures: the note changes nothing counted.
      expect(salesCalls().map((c) => [c[1], c[2]])).toEqual(callsA);
      expect(orderWindows(older.prisma)).toEqual(orderWindows(plain.prisma));
      const { countingFrom: noteA, ...restA } = a;
      const { countingFrom: noteB, ...restB } = b;
      restB.asOf = restA.asOf;
      expect(restB).toEqual(restA);
      expect(noteA).toEqual([]);
      expect(noteB).toEqual([
        {
          businessId: 'b-1',
          name: 'Andheri',
          relation: 'company',
          joinedAt: joined.toISOString(),
          timeZone: TZ,
          from: '2026-10-18',
          clip: 'instant',
        },
      ]);
    });

    it('CQ-25: a franchisee keeps the same clip (privacy boundary), now named', async () => {
      const joined = new Date('2026-10-18T04:30:00Z');
      const q = {
        from: '2026-10-25',
        to: '2026-10-25',
        compare: 'week',
      } as never;
      const { service, prisma } = makeService({
        outlets: [
          {
            ...outlet(joined),
            franchiseRelation: 'franchisee',
            createdAt: new Date('2025-01-01T00:00:00Z'),
          },
        ],
      });
      const c = await service.getLocationComparison(F, FOUNDER, q, NOW);
      const prev = salesCalls().find((x) => x[1].to === '2026-10-18');
      // Nothing from before the join is read, on either side.
      expect(prev[1].from).toBe('2026-10-18');
      expect(prev[2].live[0].start).toEqual(joined);
      expect(orderWindows(prisma)[1][1]).toEqual(joined);
      expect(c.countingFrom).toMatchObject([
        { businessId: 'b-1', relation: 'franchisee', from: '2026-10-18' },
      ]);
    });

    it('QA HQ-6: HQ Today still marks an outlet that joined inside last week partial', async () => {
      const joined = new Date('2026-10-18T04:30:00Z'); // 18 Oct 10:00 IST
      const { prisma } = makeService({ outlets: [outlet(joined)] });
      const today = await new HqReportingService(prisma).today(F, FOUNDER, NOW);
      expect(today.currencies[0].outlets[0].partial).toBe(true);
      expect(today.partial).toBe(true);
    });

    it('(d) comparison: a join after the previous window reads an empty previous side', async () => {
      const joined = new Date('2026-10-22T04:30:00Z');
      const { service } = makeService({ outlets: [outlet(joined)] });
      const c = await service.getLocationComparison(
        F,
        FOUNDER,
        { from: '2026-10-25', to: '2026-10-25', compare: 'week' } as never,
        NOW,
      );
      expect(salesCalls().filter((x) => isEmpty(x[2]))).toHaveLength(1);
      // Only the current side reached the rollup.
      expect(rollupPlan).toHaveBeenCalledTimes(1);
      expect(c.currencies[0].outlets[0].partial).toBe(true);
    });

    it('(e) a join just after local midnight: the previous local day is empty, the join day live from the join', async () => {
      const joined = new Date('2026-10-24T18:45:00Z'); // 25 Oct 00:15 IST
      const a = makeService({ outlets: [outlet(joined)] });
      await a.service.getAggregatedAnalytics(
        F,
        FOUNDER,
        { from: '2026-10-24', to: '2026-10-24' },
        NOW,
      );
      expect(rollupPlan).not.toHaveBeenCalled();
      expect(isEmpty(salesCalls()[0][2])).toBe(true);

      (rolledSalesFigures as jest.Mock).mockClear();
      const b = makeService({ outlets: [outlet(joined)] });
      await b.service.getAggregatedAnalytics(
        F,
        FOUNDER,
        { from: '2026-10-25', to: '2026-10-25' },
        NOW,
      );
      const [, rq, plan] = salesCalls()[0];
      expect(rq.from).toBe('2026-10-25');
      // 18:45Z, not the IST midnight at 18:30Z.
      expect(plan.live[0].start).toEqual(joined);
      expect(dayOf('2026-10-25').start).toEqual(
        new Date('2026-10-24T18:30:00Z'),
      );
    });

    it('(g) an area manager sees money for its own outlets only', async () => {
      const { service } = makeService({
        outlets: [outlet(JOINED), outlet(JOINED, 'b-2')],
        area: ['b-2'],
      });
      const r = await service.getAggregatedAnalytics(
        F,
        AREA,
        { from: '2026-10-20', to: '2026-10-24' },
        NOW,
      );
      expect(r.money).toBe(true);
      expect(r.outlets.map((o) => o.businessId)).toEqual(['b-2']);
      expect(r.byCurrency).toHaveLength(1);
      expect(r.byCurrency[0].outlets).toBe(1);
      // RX-42: the staff count is the members it may see (itself, the owner).
      expect(r.totalStaff).toBe(2);
    });
  });
});

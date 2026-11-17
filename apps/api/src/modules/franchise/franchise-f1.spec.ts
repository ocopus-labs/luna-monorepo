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

// The analytics' sales reads, so the grouping, clocks and money rules can be
// checked without SQL (the real definition runs in
// test/franchise-analytics.e2e-spec.ts on pos_test).
jest.mock('src/lib/reporting', () => {
  const actual: Record<string, unknown> =
    jest.requireActual('src/lib/reporting');
  return {
    ...actual,
    rollupPlan: jest.fn(),
    rolledSalesFigures: jest.fn(),
  };
});

import { plainToInstance } from 'class-transformer';
import * as franchiseRolesModule from 'src/lib/franchise/franchise-roles';

// A spy-able money rule (RX-34: every granted role sees money today, so the
// stripping path is exercised by forcing the rule off).
jest.mock('src/lib/franchise/franchise-roles', () => {
  const actual = jest.requireActual<
    typeof import('src/lib/franchise/franchise-roles')
  >('src/lib/franchise/franchise-roles');
  return {
    ...actual,
    franchiseRoleSeesMoney: jest.fn(actual.franchiseRoleSeesMoney),
  };
});
import { validate } from 'class-validator';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';
import { rollupPlan, rolledSalesFigures } from 'src/lib/reporting';
import { parseFinanceRange } from 'src/lib/common/utils/finance-range.util';
import {
  FranchiseService,
  HQ_AUDIT_RESOURCES,
  franchiseRoleSeesMoney,
  readFranchiseRole,
} from './franchise.service';
import { HqReportingService } from './hq-reporting.service';
import {
  FranchiseSettingsDto,
  InviteFranchiseUserDto,
  UpdateFranchiseUserDto,
} from './dto';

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
// The HQ write gate reads the brand's outlets; these specs stub other rows.
jest
  .spyOn(FranchiseService.prototype, 'assertHqWritable')
  .mockResolvedValue(undefined);

/**
 * Franchise F1 (franchise-plan §6): one block per bug.
 * B1 founder-only owners · B10 retired `manager` · B2/B3 pushes 409 + the
 * settings allowlist · B9 delete unlinks · B4 analytics money/currency/clock
 * rules · B5 PII-free activity.
 */

type FU = { userId: string; role: string; status: string };

const FOUNDER = 'u-1';

/** RX-34: every outlet joined its franchise long before these tests' dates. */
const JOINED = new Date('2026-01-01T00:00:00Z');
type Row = { id: string } & Record<string, unknown>;
/** Business rows as Postgres filters them (`id in`), with a join stamp. */
const rowsOf =
  (rows: Row[]) => (args?: { where?: { id?: { in?: string[] } } }) =>
    Promise.resolve(
      rows
        .filter((r) => !args?.where?.id?.in || args.where.id.in.includes(r.id))
        .map((r) => ({ franchiseJoinedAt: JOINED, ...r })),
    );
const CO_OWNER = 'u-2';

const makeService = (members: FU[], franchiseStatus = 'active') => {
  const byUser = new Map(members.map((m) => [m.userId, m]));
  const store = new Map<string, unknown>();
  const cacheManager = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
    del: jest.fn((k: string) => {
      store.delete(k);
      return Promise.resolve();
    }),
  };
  const prisma = {
    franchise: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'f-1',
        ownerId: FOUNDER,
        status: franchiseStatus,
        settings: {},
      }),
      update: jest.fn().mockResolvedValue({ id: 'f-1', name: 'Acme' }),
    },
    franchiseUser: {
      findFirst: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(byUser.get(where.userId) ?? null),
      ),
      findUnique: jest.fn(
        ({ where }: { where: { franchiseId_userId: { userId: string } } }) =>
          Promise.resolve(byUser.get(where.franchiseId_userId.userId) ?? null),
      ),
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(2),
      create: jest.fn(({ data }: { data: { role: string } }) =>
        Promise.resolve({ ...data, user: {} }),
      ),
      update: jest.fn(({ data }: { data: { role?: string } }) =>
        Promise.resolve({ role: data.role ?? 'viewer', user: {} }),
      ),
    },
    business: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue({ slug: 'loc-1' }),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    businessUser: { findMany: jest.fn().mockResolvedValue([]) },
    catalogHead: { updateMany: jest.fn() },
    user: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'u-new', email: 'n@x.test' }),
    },
    auditLog: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $executeRaw: jest.fn(),
    franchiseAuditLog: {
      create: jest.fn().mockResolvedValue({ id: 'fa-1' }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    franchiseUserOutlet: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    franchiseInvite: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    // RX-51: the brand supplier master goes with the franchise.
    brandSupplier: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
    cb(prisma),
  );
  const service = new FranchiseService(
    prisma as never,
    {} as never,
    {} as never,
    {} as never,
    cacheManager as never,
  );
  return { service, prisma, store };
};

const owner = (userId: string, status = 'active'): FU => ({
  userId,
  role: 'franchise_owner',
  status,
});
const viewer = (userId: string): FU => ({
  userId,
  role: 'viewer',
  status: 'active',
});
const code = (c: string) => ({ response: { code: c } });

describe('B1 — only the founder makes franchise owners', () => {
  it('a co-owner inviting an owner gets 403 FOUNDING_OWNER_REQUIRED and nothing is written', async () => {
    const { service, prisma } = makeService([owner(FOUNDER), owner(CO_OWNER)]);
    prisma.franchiseUser.findUnique.mockResolvedValue(null);

    await expect(
      service.inviteStaff(
        'f-1',
        { email: 'n@x.test', role: 'franchise_owner' },
        CO_OWNER,
      ),
    ).rejects.toMatchObject({
      status: 403,
      ...code('FOUNDING_OWNER_REQUIRED'),
    });
    expect(prisma.franchiseUser.create).not.toHaveBeenCalled();
  });

  it('the founder can invite an owner; a co-owner can still invite a viewer', async () => {
    const { service, prisma } = makeService([owner(FOUNDER), owner(CO_OWNER)]);
    prisma.franchiseUser.findUnique.mockResolvedValue(null);

    await service.inviteStaff(
      'f-1',
      { email: 'n@x.test', role: 'franchise_owner' },
      FOUNDER,
    );
    await service.inviteStaff(
      'f-1',
      { email: 'n@x.test', role: 'viewer' },
      CO_OWNER,
    );
    expect(prisma.franchiseUser.create).toHaveBeenCalledTimes(2);
  });

  it('a co-owner cannot promote a viewer to owner; the founder can', async () => {
    const { service, prisma } = makeService([
      owner(FOUNDER),
      owner(CO_OWNER),
      viewer('u-v'),
    ]);

    await expect(
      service.updateStaff('f-1', 'u-v', { role: 'franchise_owner' }, CO_OWNER),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_REQUIRED'));
    expect(prisma.franchiseUser.update).not.toHaveBeenCalled();

    await service.updateStaff(
      'f-1',
      'u-v',
      { role: 'franchise_owner' },
      FOUNDER,
    );
    expect(prisma.franchiseUser.update).toHaveBeenCalledTimes(1);
  });

  it('a co-owner cannot reactivate an inactive owner (that grants ownership again)', async () => {
    const { service, prisma } = makeService([
      owner(FOUNDER),
      owner(CO_OWNER),
      owner('u-3', 'inactive'),
    ]);

    await expect(
      service.updateStaff('f-1', 'u-3', { status: 'active' }, CO_OWNER),
    ).rejects.toMatchObject(code('FOUNDING_OWNER_REQUIRED'));
    expect(prisma.franchiseUser.update).not.toHaveBeenCalled();
  });
});

describe('B10 — franchise manager is retired', () => {
  it('the DTOs refuse manager at invite and update', async () => {
    const invite = await validate(
      plainToInstance(InviteFranchiseUserDto, {
        email: 'n@x.test',
        role: 'manager',
      }),
    );
    const update = await validate(
      plainToInstance(UpdateFranchiseUserDto, { role: 'manager' }),
    );
    expect(invite.map((e) => e.property)).toContain('role');
    expect(update.map((e) => e.property)).toContain('role');
    expect(
      await validate(
        plainToInstance(InviteFranchiseUserDto, {
          email: 'n@x.test',
          role: 'viewer',
        }),
      ),
    ).toHaveLength(0);
  });

  it('the service refuses manager too (MCP and any caller past the DTO)', async () => {
    const { service, prisma } = makeService([owner(FOUNDER), viewer('u-v')]);

    await expect(
      service.inviteStaff(
        'f-1',
        { email: 'n@x.test', role: 'manager' },
        FOUNDER,
      ),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service.updateStaff('f-1', 'u-v', { role: 'manager' }, FOUNDER),
    ).rejects.toMatchObject({ status: 400 });
    expect(prisma.franchiseUser.create).not.toHaveBeenCalled();
    expect(prisma.franchiseUser.update).not.toHaveBeenCalled();
  });

  it('existing manager rows read as viewer', async () => {
    const legacy = { userId: 'u-m', role: 'manager', status: 'active' };
    const { service, prisma } = makeService([owner(FOUNDER), legacy]);
    const row = (r: { userId: string; role: string; status: string }) => ({
      ...r,
      joinedAt: new Date(0),
      user: { name: r.userId, email: `${r.userId}@x.test`, image: null },
      outlets: [],
    });
    prisma.franchiseUser.findMany.mockResolvedValue([
      row(owner(FOUNDER)),
      row(legacy),
    ]);

    expect(readFranchiseRole('manager')).toBe('viewer');
    expect(await service.getUserRole('u-m', 'f-1')).toBe('viewer');
    expect(
      await service.resolveReadAccess('u-m', {
        id: 'f-1',
        ownerId: FOUNDER,
        status: 'active',
      }),
    ).toBe('viewer');
    const staff = await service.getStaff('f-1', FOUNDER);
    expect(staff.find((m) => m.userId === 'u-m')?.role).toBe('viewer');
    // They keep read access.
    await expect(service.getStaff('f-1', 'u-m')).resolves.toBeDefined();
  });
});

// CAT-8b: menu-template / sync-menu are now deprecated "link to brand"
// aliases (franchise-link-brand.spec.ts); the settings pushes stay off.
describe('B3 — settings pushes answer 409 FEATURE_UNAVAILABLE', () => {
  const pushes: [
    string,
    string,
    (s: FranchiseService, u: string) => unknown,
  ][] = [
    [
      'PATCH settings',
      'franchise_settings',
      (s, u) => s.updateSettings('f-1', { receiptFooter: 'x' }, u),
    ],
    [
      'sync-settings',
      'franchise_settings',
      (s, u) => s.syncSettingsToLocations('f-1', u),
    ],
  ];

  it.each(pushes)(
    '%s: 409 for the owner, nothing written',
    async (_n, feature, call) => {
      const { service, prisma } = makeService([owner(FOUNDER)]);

      await expect(call(service, FOUNDER)).rejects.toMatchObject({
        status: 409,
        response: { code: 'FEATURE_UNAVAILABLE', details: { feature } },
      });
      expect(prisma.franchise.update).not.toHaveBeenCalled();
      expect(prisma.business.updateMany).not.toHaveBeenCalled();
      expect(prisma.catalogHead.updateMany).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it.each(pushes)('%s: a viewer still gets 403 first', async (_n, _f, call) => {
    const { service } = makeService([owner(FOUNDER), viewer('u-v')]);
    await expect(call(service, 'u-v')).rejects.toMatchObject(
      code('ROLE_REQUIRED'),
    );
  });

  it('the settings DTO refuses values outside the allowlist rules', async () => {
    const errors = await validate(
      plainToInstance(FranchiseSettingsDto, {
        serviceCharge: 150,
        palette: 'neon',
        receiptFooter: 'x'.repeat(501),
      }),
    );
    expect(errors.map((e) => e.property).sort()).toEqual([
      'palette',
      'receiptFooter',
      'serviceCharge',
    ]);
  });

  it('PATCH /franchise/:id stores only the allowlisted settings keys (never tax, currency, timezone)', async () => {
    const { service, prisma } = makeService([owner(FOUNDER)]);

    await service.update(
      'f-1',
      {
        settings: {
          receiptFooter: 'Thank you',
          serviceCharge: 5,
          currency: 'AED',
          timezone: 'Asia/Dubai',
          taxRate: '0',
          invoicePrefix: 'X',
        } as unknown as FranchiseSettingsDto,
      },
      FOUNDER,
    );

    const [[args]] = prisma.franchise.update.mock.calls as [
      [{ data: { settings: unknown } }],
    ];
    expect(args.data.settings).toEqual({
      receiptFooter: 'Thank you',
      serviceCharge: 5,
    });
  });
});

describe('B9 — deleting a franchise unlinks its outlets', () => {
  it('unlinks every outlet to local config, audits each, and drops access caches', async () => {
    const { service, prisma, store } = makeService([owner(FOUNDER)]);
    prisma.business.findMany.mockImplementation(
      rowsOf([{ id: 'b-1' }, { id: 'b-2' }]),
    );
    prisma.franchiseUser.findMany.mockResolvedValue([{ userId: 'u-9' }]);
    store.set(accessCacheKeys.membership('u-9', 'b-1'), { role: 'x' });
    store.set(accessCacheKeys.membership('u-9', 'b-2'), { role: 'x' });

    await expect(service.delete('f-1', FOUNDER)).resolves.toEqual({
      unlinked: 2,
    });

    expect(prisma.franchise.update).toHaveBeenCalledWith({
      where: { id: 'f-1' },
      data: { status: 'deleted' },
    });
    expect(prisma.business.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['b-1', 'b-2'] }, franchiseId: 'f-1' },
      data: {
        franchiseId: null,
        configSource: 'local',
        franchiseRelation: null,
        hqAccess: null,
        franchiseJoinedAt: null,
        franchiseVisibleFrom: null,
      },
    });
    const [[audit]] = prisma.auditLog.createMany.mock.calls as [
      [{ data: { businessId: string; action: string; details: unknown }[] }],
    ];
    expect(audit.data.map((r) => r.businessId)).toEqual(['b-1', 'b-2']);
    expect(audit.data[0]).toMatchObject({
      action: 'franchise.outlet_unlinked',
      details: { franchiseId: 'f-1', reason: 'franchise_deleted' },
    });
    // One transaction for the status, the unlink and the audit rows.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(store.has(accessCacheKeys.membership('u-9', 'b-1'))).toBe(false);
    expect(store.has(accessCacheKeys.membership('u-9', 'b-2'))).toBe(false);
  });

  it('a co-owner still cannot delete', async () => {
    const { service, prisma } = makeService([owner(FOUNDER), owner(CO_OWNER)]);
    await expect(service.delete('f-1', CO_OWNER)).rejects.toMatchObject(
      code('FOUNDING_OWNER_REQUIRED'),
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('B4 — analytics: per outlet clock and currency, money rules', () => {
  const figures = (net: number, bills: number) => ({
    netSales: net,
    grossSales: net,
    refunds: 0,
    taxableValue: net,
    tax: 0,
    discounts: 0,
    serviceCharge: 0,
    bills,
    creditNotes: 0,
    averageBill: bills ? net / bills : null,
    invoiceTaxableValue: net,
    invoiceTax: 0,
    creditNoteTaxableValue: 0,
    creditNoteTax: 0,
    excluded: { count: 0, currencies: [] },
    rolledDays: 0,
  });
  const outlets = [
    { id: 'b-in', name: 'Mumbai', currency: 'INR', timezone: 'Asia/Kolkata' },
    { id: 'b-in2', name: 'Pune', currency: 'INR', timezone: 'Asia/Kolkata' },
    { id: 'b-ae', name: 'Dubai', currency: 'AED', timezone: 'Asia/Dubai' },
  ];
  const net: Record<string, number> = {
    'b-in': 1000,
    'b-in2': 500,
    'b-ae': 300,
  };
  // 20:00Z: already the 24th in Mumbai (01:30 IST), still the 24th in Dubai
  // (00:00 +04), the 23rd in UTC.
  const NOW = new Date('2026-10-23T20:00:00Z');

  beforeEach(() => {
    (rollupPlan as jest.Mock).mockReset();
    (rolledSalesFigures as jest.Mock).mockReset();
    (rollupPlan as jest.Mock).mockImplementation(
      (_p, rq: { from: string; to: string; timeZone: string }) => {
        const w = parseFinanceRange(rq.from, rq.to, rq.timeZone);
        return Promise.resolve({
          rolled: [],
          live: [{ from: rq.from, to: rq.to, start: w.start, end: w.end }],
        });
      },
    );
    (rolledSalesFigures as jest.Mock).mockImplementation(
      (_p, rq: { businessId: string }) =>
        Promise.resolve(figures(net[rq.businessId], 1)),
    );
  });

  const setup = () => {
    const s = makeService([owner(FOUNDER), viewer('u-v')]);
    s.prisma.business.findMany.mockImplementation(rowsOf(outlets));
    return s;
  };

  it('never sums across currencies: one total per currency', async () => {
    const { service } = setup();
    const a = await service.getAggregatedAnalytics('f-1', FOUNDER, {}, NOW);

    expect(a.byCurrency).toEqual([
      expect.objectContaining({
        currency: 'AED',
        outlets: 1,
        sales: expect.objectContaining({ netSales: 300 }),
      }),
      expect.objectContaining({
        currency: 'INR',
        outlets: 2,
        sales: expect.objectContaining({ netSales: 1500, bills: 2 }),
      }),
    ]);
    expect(JSON.stringify(a)).not.toContain('1800');
  });

  it("each outlet's today is its own local date, cut at now", async () => {
    const { service } = setup();
    const a = await service.getAggregatedAnalytics('f-1', FOUNDER, {}, NOW);

    const mumbai = a.outlets.find((o) => o.businessId === 'b-in')!;
    expect(mumbai).toMatchObject({ from: '2026-10-24', to: '2026-10-24' });
    // The open day is read live up to now, never to the end of the day.
    type Call = [unknown, { businessId: string }, { live: { end: Date }[] }];
    const calls = (rolledSalesFigures as jest.Mock).mock.calls as Call[];
    const call = calls.find((c) => c[1].businessId === 'b-in')!;
    expect(call[1]).toMatchObject({
      timeZone: 'Asia/Kolkata',
      currency: 'INR',
      from: '2026-10-24',
      today: '2026-10-24',
    });
    expect(call[2].live.at(-1).end).toEqual(NOW);
  });

  it('a viewer sees money (plan §7 Q3); a role without revenue visibility gets none', async () => {
    const { service } = setup();
    const v = await service.getAggregatedAnalytics('f-1', 'u-v', {}, NOW);
    expect(v.money).toBe(true);

    // Every granted role sees money today (an area manager for its own
    // outlets, RX-34); the stripping path still holds for a role that
    // doesn't.
    const seesMoney = franchiseRolesModule.franchiseRoleSeesMoney as jest.Mock;
    seesMoney.mockReturnValue(false);
    (rolledSalesFigures as jest.Mock).mockClear();
    const a = await service.getAggregatedAnalytics('f-1', 'u-v', {}, NOW);
    expect(a.money).toBe(false);
    expect(a.byCurrency).toEqual([]);
    expect(
      a.outlets.every((o) => o.sales === null && o.excluded === null),
    ).toBe(true);
    expect(rolledSalesFigures).not.toHaveBeenCalled();

    const c = await service.getLocationComparison('f-1', 'u-v', {}, NOW);
    expect(c.money).toBe(false);
    for (const cur of c.currencies) {
      expect(cur.sales).toBeNull();
      expect(cur.change).toBeNull();
      for (const o of cur.outlets) {
        expect(o.sales).toBeNull();
        expect(o.change).toBeNull();
        expect(o.sharePct).toBeNull();
      }
    }
    seesMoney.mockImplementation(
      jest.requireActual<typeof import('src/lib/franchise/franchise-roles')>(
        'src/lib/franchise/franchise-roles',
      ).franchiseRoleSeesMoney,
    );
  });

  it('franchiseRoleSeesMoney: owner and viewer (and legacy manager) only', () => {
    expect(franchiseRoleSeesMoney('franchise_owner')).toBe(true);
    expect(franchiseRoleSeesMoney('viewer')).toBe(true);
    expect(franchiseRoleSeesMoney('manager')).toBe(true);
    expect(franchiseRoleSeesMoney('area_manager')).toBe(true);
    expect(franchiseRoleSeesMoney('staff')).toBe(false);
    expect(franchiseRoleSeesMoney(undefined)).toBe(false);
  });

  it('refuses a range over 366 days with FINANCE_RANGE_INVALID', async () => {
    const { service } = setup();
    await expect(
      service.getAggregatedAnalytics(
        'f-1',
        FOUNDER,
        { from: '2025-01-01', to: '2026-03-10' },
        NOW,
      ),
    ).rejects.toMatchObject(code('FINANCE_RANGE_INVALID'));
  });

  it('compare is real: previous window per outlet, change, share and rank per currency', async () => {
    const { service } = setup();
    (rolledSalesFigures as jest.Mock).mockImplementation(
      (_p, rq: { businessId: string; from: string }) =>
        Promise.resolve(
          rq.from === '2026-10-10'
            ? figures(net[rq.businessId] / 2, 1) // previous period
            : figures(net[rq.businessId], 2),
        ),
    );

    const c = await service.getLocationComparison(
      'f-1',
      FOUNDER,
      { from: '2026-10-11', to: '2026-10-11' },
      NOW,
    );

    expect(c.mode).toBe('previous_period');
    const inr = c.currencies.find((x) => x.currency === 'INR')!;
    expect(inr.sales?.netSales).toBe(1500);
    expect(inr.change?.netSales).toEqual({
      previous: 750,
      change: 750,
      changePct: 100,
    });
    expect(inr.outlets.map((o) => [o.name, o.rank, o.sharePct])).toEqual([
      ['Mumbai', 1, 66.7],
      ['Pune', 2, 33.3],
    ]);
    expect(inr.outlets[0]).toMatchObject({
      previousFrom: '2026-10-10',
      previousTo: '2026-10-10',
    });
    // The AED outlet is never in the INR table.
    expect(inr.outlets.some((o) => o.businessId === 'b-ae')).toBe(false);
  });

  describe('open ranges stop at now on both sides (no whole future days)', () => {
    type Plan = {
      rolled: string[];
      live: { from: string; to: string; start: Date; end: Date }[];
    };
    type Call = [unknown, { from: string; to: string }, Plan];
    const plans = () => (rolledSalesFigures as jest.Mock).mock.calls as Call[];
    // Fri 23 Oct 14:00 IST.
    const FRI = new Date('2026-10-23T08:30:00Z');
    const mumbaiOnly = () => {
      const s = makeService([owner(FOUNDER)]);
      s.prisma.business.findMany.mockImplementation(rowsOf([outlets[0]]));
      return s;
    };
    /** Every day closed and computed: the rollup would serve all of them. */
    const allRolled = () =>
      (rollupPlan as jest.Mock).mockImplementation(
        (_p, rq: { from: string; to: string; today: string }) => {
          const days: string[] = [];
          for (
            let t = Date.parse(`${rq.from}T00:00:00Z`);
            t <= Date.parse(`${rq.to}T00:00:00Z`);
            t += 86_400_000
          ) {
            const d = new Date(t).toISOString().slice(0, 10);
            if (d < rq.today) days.push(d);
          }
          return Promise.resolve({ rolled: days, live: [] });
        },
      );

    it('"this week" (19–25 Oct) vs last week stops at Fri 16 Oct 14:00, never reading 17–18 Oct', async () => {
      allRolled();
      const { service } = mumbaiOnly();

      await service.getLocationComparison(
        'f-1',
        FOUNDER,
        { from: '2026-10-19', to: '2026-10-25' },
        FRI,
      );

      const prev = plans().find((c) => c[1].from === '2026-10-12')!;
      expect(prev[1].to).toBe('2026-10-16');
      expect(prev[2].rolled).toEqual([
        '2026-10-12',
        '2026-10-13',
        '2026-10-14',
        '2026-10-15',
      ]);
      expect(prev[2].live).toEqual([
        {
          from: '2026-10-16',
          to: '2026-10-16',
          start: new Date('2026-10-15T18:30:00Z'),
          end: new Date('2026-10-16T08:30:00Z'),
        },
      ]);
      // The current side reads up to now, not to the end of the 25th.
      const cur = plans().find((c) => c[1].from === '2026-10-19')!;
      expect(cur[1].to).toBe('2026-10-23');
    });

    it('"this month" (1–31 Oct) vs the previous period stops at 22 Sep 14:00', async () => {
      allRolled();
      const { service } = mumbaiOnly();

      await service.getLocationComparison(
        'f-1',
        FOUNDER,
        { from: '2026-10-01', to: '2026-10-31', compare: 'prev' },
        FRI,
      );

      const prev = plans().find((c) => c[1].from === '2026-08-31')!;
      expect(prev[1].to).toBe('2026-09-22');
      expect(prev[2].rolled).not.toContain('2026-09-22');
      expect(prev[2].rolled.at(-1)).toBe('2026-09-21');
      expect(prev[2].live.at(-1)).toMatchObject({
        from: '2026-09-22',
        end: new Date('2026-09-22T08:30:00Z'),
      });
    });

    it('today vs the same weekday last week: a rolled last day becomes one live run cut at now − 7 days', async () => {
      allRolled();
      const { service } = mumbaiOnly();

      const c = await service.getLocationComparison('f-1', FOUNDER, {}, FRI);

      expect(c.mode).toBe('same_weekday');
      expect(c.partial).toBe(true);
      const prev = plans().find((x) => x[1].from === '2026-10-16')!;
      expect(prev[2].rolled).toEqual([]);
      expect(prev[2].live).toEqual([
        {
          from: '2026-10-16',
          to: '2026-10-16',
          start: new Date('2026-10-15T18:30:00Z'),
          end: new Date('2026-10-16T08:30:00Z'),
        },
      ]);
    });

    it('QA HQ-6: HQ Today cuts both sides at now, so an open day alone is not partial there', async () => {
      allRolled();
      const { prisma } = mumbaiOnly();
      const today = await new HqReportingService(prisma as never).today(
        'f-1',
        FOUNDER,
        FRI,
      );
      expect(today.mode).toBe('same_weekday');
      // The outlet joined long before last week: like for like.
      expect(today.partial).toBe(false);
      expect(today.currencies[0].outlets[0].partial).toBe(false);
    });

    it('a range entirely in the future reads an empty window', async () => {
      const { service } = mumbaiOnly();
      await service.getAggregatedAnalytics(
        'f-1',
        FOUNDER,
        { from: '2026-11-01', to: '2026-11-02' },
        FRI,
      );
      const [call] = plans();
      expect(call[2].rolled).toEqual([]);
      expect(call[2].live).toEqual([
        expect.objectContaining({ start: call[2].live[0].end }),
      ]);
      expect(rollupPlan).not.toHaveBeenCalled();
    });

    it('one mode for every outlet even when the date is today on one clock and tomorrow on another', async () => {
      const { service, prisma } = makeService([owner(FOUNDER)]);
      prisma.business.findMany.mockImplementation(
        rowsOf([
          outlets[0],
          {
            id: 'b-uk',
            name: 'London',
            currency: 'INR',
            timezone: 'Europe/London',
          },
        ]),
      );
      net['b-uk'] = 10;

      // 20:00Z on the 23rd: the 24th is today in Mumbai, tomorrow in London.
      const c = await service.getLocationComparison(
        'f-1',
        FOUNDER,
        { from: '2026-10-24', to: '2026-10-24' },
        NOW,
      );

      expect(c.mode).toBe('same_weekday');
      const rows = c.currencies[0].outlets;
      const london = rows.find((o) => o.businessId === 'b-uk')!;
      const mumbai = rows.find((o) => o.businessId === 'b-in')!;
      expect(mumbai).toMatchObject({
        previousFrom: '2026-10-17',
        partial: true,
      });
      // Same rule (a week earlier), not "the previous period" (the 23rd).
      expect(london).toMatchObject({
        previousFrom: '2026-10-17',
        partial: false,
      });
      expect(c.partial).toBe(true);
      // London hasn't started the 24th, so its previous side (the 17th)
      // stops at now − 7 days, before the 17th began there: empty, never a
      // whole day against nothing.
      type Call = [
        unknown,
        { businessId: string; from: string },
        { live: { start: Date; end: Date }[] },
      ];
      const prevLondon = (
        (rolledSalesFigures as jest.Mock).mock.calls as Call[]
      ).find((x) => x[1].businessId === 'b-uk' && x[1].from === '2026-10-17')!;
      expect(prevLondon[2].live).toEqual([
        expect.objectContaining({ end: prevLondon[2].live[0].start }),
      ]);
    });
  });

  it('compare=week refuses ranges over 7 days', async () => {
    const { service } = setup();
    await expect(
      service.getLocationComparison(
        'f-1',
        FOUNDER,
        { from: '2026-10-01', to: '2026-10-20', compare: 'week' },
        NOW,
      ),
    ).rejects.toMatchObject(code('ANALYTICS_COMPARE_INVALID'));
  });
});

describe('B5 — the activity view is PII-free', () => {
  const row = {
    id: 'a-1',
    createdAt: new Date('2026-10-01T10:00:00Z'),
    businessId: 'b-1',
    action: 'order.cancelled',
    resource: 'order',
    resourceId: 'o-1',
    user: { id: 'u-5', name: 'Asha' },
  };

  it('selects and returns only the allowlisted fields: no details, IP, user agent or email', async () => {
    const { service, prisma } = makeService([owner(FOUNDER)]);
    prisma.business.findMany.mockImplementation(
      rowsOf([{ id: 'b-1', name: 'Mumbai' }]),
    );
    prisma.auditLog.findMany.mockResolvedValue([row]);
    prisma.auditLog.count.mockResolvedValue(1);

    const r = await service.getAuditTrail('f-1', FOUNDER);

    const [[q]] = prisma.auditLog.findMany.mock.calls as [
      [{ select: Record<string, unknown>; where: unknown }],
    ];
    expect(Object.keys(q.select).sort()).toEqual([
      'action',
      'businessId',
      'createdAt',
      'id',
      'resource',
      'resourceId',
      'user',
    ]);
    expect(q.select.user).toEqual({ select: { id: true, name: true } });
    expect(r).toEqual({
      logs: [
        {
          id: 'a-1',
          createdAt: '2026-10-01T10:00:00.000Z',
          businessId: 'b-1',
          businessName: 'Mumbai',
          action: 'order.cancelled',
          resource: 'order',
          resourceId: 'o-1',
          actor: { id: 'u-5', name: 'Asha' },
        },
      ],
      total: 1,
      limit: 50,
      offset: 0,
    });
  });

  it('filters by outlet, resource and action, and clamps paging', async () => {
    const { service, prisma } = makeService([owner(FOUNDER)]);
    prisma.business.findMany.mockImplementation(
      rowsOf([
        { id: 'b-1', name: 'Mumbai' },
        { id: 'b-2', name: 'Pune' },
      ]),
    );

    const r = await service.getAuditTrail('f-1', FOUNDER, {
      businessId: 'b-2',
      resource: 'order',
      action: 'order.cancelled',
      limit: 500,
      offset: -3,
    });

    expect(prisma.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          // RX-34: each outlet only from its join (B5).
          OR: [{ businessId: 'b-2', createdAt: { gte: JOINED } }],
          resource: { in: ['order'] },
          action: 'order.cancelled',
        },
        take: 100,
        skip: 0,
      }),
    );
    expect(r).toMatchObject({ limit: 100, offset: 0 });
  });

  it('guest activity never reaches HQ: only operational resources are read', async () => {
    const { service, prisma } = makeService([owner(FOUNDER)]);
    prisma.business.findMany.mockImplementation(
      rowsOf([{ id: 'b-1', name: 'Mumbai' }]),
    );

    await service.getAuditTrail('f-1', FOUNDER);
    const [[q]] = prisma.auditLog.findMany.mock.calls as [
      [{ where: { resource: { in: string[] } } }],
    ];
    expect(q.where.resource.in).toEqual([...HQ_AUDIT_RESOURCES]);
    for (const guest of [
      'customer',
      'privacy_request',
      'reservation',
      'loyalty',
      'business_review',
      'menu_item_review',
      'campaign',
      'delivery',
    ]) {
      expect(q.where.resource.in).not.toContain(guest);
    }

    // Asking for a guest resource by name reads nothing at all.
    prisma.auditLog.findMany.mockClear();
    const r = await service.getAuditTrail('f-1', FOUNDER, {
      resource: 'customer',
    });
    expect(r.logs).toEqual([]);
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
  });

  it('a businessId outside the franchise reads nothing', async () => {
    const { service, prisma } = makeService([owner(FOUNDER)]);
    prisma.business.findMany.mockImplementation(
      rowsOf([{ id: 'b-1', name: 'Mumbai' }]),
    );

    const r = await service.getAuditTrail('f-1', FOUNDER, {
      businessId: 'b-other',
    });
    expect(r.logs).toEqual([]);
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
  });
});

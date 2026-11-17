/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/no-unsafe-return -- hand-built Prisma mock */
import { TenantContext } from 'src/lib/tenant';
import { countingFromNotes, hqScope, type HqOutlet } from './hq-scope';
import { franchiseAuditDetails } from './franchise-audit';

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

const F = 'f-1';
const JOIN_A = new Date('2026-03-01T00:00:00Z');
const JOIN_B = new Date('2026-09-15T10:30:00Z');
const NOW = new Date('2026-10-25T12:00:00Z');

const BUSINESSES = [
  {
    id: 'b-a',
    name: 'Andheri',
    slug: 'andheri',
    status: 'active',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: JOIN_A,
    franchiseId: F,
  },
  {
    id: 'b-b',
    name: 'Bandra',
    slug: 'bandra',
    status: 'active',
    currency: 'INR',
    timezone: 'Not/AZone',
    franchiseRelation: 'franchisee',
    hqAccess: 'console',
    franchiseJoinedAt: JOIN_B,
    franchiseId: F,
  },
  {
    id: 'b-c',
    name: 'Colaba',
    slug: 'colaba',
    status: 'suspended',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    franchiseRelation: null,
    hqAccess: null,
    franchiseJoinedAt: null,
    franchiseId: F,
  },
  // Another brand's outlet: never in this scope.
  {
    id: 'b-x',
    name: 'Elsewhere',
    slug: 'x',
    status: 'active',
    currency: 'AED',
    timezone: 'Asia/Dubai',
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: JOIN_A,
    franchiseId: 'f-other',
  },
];

function makePrisma(opts: {
  status?: string;
  member?: { id: string; role: string } | null;
  area?: string[];
}) {
  return {
    franchise: {
      findUnique: jest.fn(async () => ({ status: opts.status ?? 'active' })),
    },
    franchiseUser: {
      findFirst: jest.fn(async () =>
        opts.member === undefined
          ? { id: 'fu-1', role: 'franchise_owner' }
          : opts.member,
      ),
    },
    franchiseUserOutlet: {
      findMany: jest.fn(async () =>
        (opts.area ?? []).map((businessId) => ({ businessId })),
      ),
    },
    business: {
      findMany: jest.fn(async ({ where }: any) =>
        BUSINESSES.filter(
          (b) =>
            b.franchiseId === where.franchiseId &&
            (where.status === 'active'
              ? b.status === 'active'
              : b.status !== 'deleted') &&
            (!where.id?.in || where.id.in.includes(b.id)),
        ),
      ),
    },
  } as any;
}

describe('hqScope (RX-34)', () => {
  it('an owner sees every outlet of its franchise, never another brand’s', async () => {
    const s = await hqScope(makePrisma({}), F, 'u-1', { now: NOW });
    expect(s.ids).toEqual(['b-a', 'b-b', 'b-c']);
    expect(s.role).toBe('franchise_owner');
  });

  it('runs cross-tenant (it reads several businesses), after the membership check', async () => {
    const spy = jest.spyOn(TenantContext, 'runCrossTenant');
    await hqScope(makePrisma({}), F, 'u-1', { now: NOW });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('activeOnly drops suspended outlets (reports)', async () => {
    const s = await hqScope(makePrisma({}), F, 'u-1', {
      activeOnly: true,
      now: NOW,
    });
    expect(s.ids).toEqual(['b-a', 'b-b']);
  });

  it('an area manager sees only the outlets in its scope', async () => {
    const prisma = makePrisma({
      member: { id: 'fu-am', role: 'area_manager' },
      area: ['b-b'],
    });
    const s = await hqScope(prisma, F, 'u-am', { now: NOW });
    expect(s.ids).toEqual(['b-b']);
    expect(prisma.franchiseUserOutlet.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { franchiseId: F, franchiseUserId: 'fu-am' },
      }),
    );
  });

  it('an area manager with no outlets sees nothing (and reads no business)', async () => {
    const prisma = makePrisma({
      member: { id: 'fu-am', role: 'area_manager' },
      area: [],
    });
    const s = await hqScope(prisma, F, 'u-am', { now: NOW });
    expect(s.ids).toEqual([]);
    expect(prisma.business.findMany).not.toHaveBeenCalled();
  });

  it('caller-supplied ids are intersected, never trusted', async () => {
    const s = await hqScope(makePrisma({}), F, 'u-1', {
      businessIds: ['b-a', 'b-x', 'b-nope'],
      now: NOW,
    });
    expect(s.ids).toEqual(['b-a']);
    const am = await hqScope(
      makePrisma({
        member: { id: 'fu-am', role: 'area_manager' },
        area: ['b-b'],
      }),
      F,
      'u-am',
      { businessIds: ['b-a', 'b-b'], now: NOW },
    );
    expect(am.ids).toEqual(['b-b']);
  });

  it('clips at the join: joinedAt per outlet, a missing stamp is now (fail closed)', async () => {
    const s = await hqScope(makePrisma({}), F, 'u-1', { now: NOW });
    const early = new Date('2026-01-01T00:00:00Z');
    expect(s.clip('b-a', early)).toEqual(JOIN_A);
    expect(s.clip('b-b', early)).toEqual(JOIN_B);
    expect(s.clip('b-c', early)).toEqual(NOW);
    const late = new Date('2026-10-01T00:00:00Z');
    expect(s.clip('b-a', late)).toEqual(late);
    expect(s.clip('b-x', early)).toBeNull();
  });

  it('CQ-25: createdAt per outlet; a row without it reads as created at the join', async () => {
    const created = new Date('2025-06-01T00:00:00Z');
    const prisma = makePrisma({});
    const rows = BUSINESSES.map((b) =>
      b.id === 'b-a' ? { ...b, createdAt: created } : b,
    );
    prisma.business.findMany = jest.fn(async (args: any) =>
      rows.filter((b) => args.where.franchiseId === b.franchiseId),
    );
    const s = await hqScope(prisma, F, 'u-1', { now: NOW });
    expect(s.byId.get('b-a')?.createdAt).toEqual(created);
    expect(s.byId.get('b-b')?.createdAt).toEqual(JOIN_B);
    // The clip itself is unchanged (franchisee included).
    const early = new Date('2026-01-01T00:00:00Z');
    expect(s.clip('b-a', early)).toEqual(JOIN_A);
    expect(s.clip('b-b', early)).toEqual(JOIN_B);
  });

  it('normalises relation, HQ access, time zone and money per outlet', async () => {
    const s = await hqScope(makePrisma({}), F, 'u-1', { now: NOW });
    expect(s.byId.get('b-b')).toMatchObject({
      relation: 'franchisee',
      hqAccess: 'console',
      timeZone: 'UTC',
      money: true,
    });
    expect(s.byId.get('b-c')).toMatchObject({
      relation: 'company',
      hqAccess: 'manager',
    });
  });

  it.each([
    ['inactive franchise', { status: 'suspended' }, 'FRANCHISE_INACTIVE'],
    ['not a member', { member: null }, 'FRANCHISE_ACCESS_DENIED'],
    [
      'a role outside the allowed set',
      { member: { id: 'fu-v', role: 'viewer' } },
      'ROLE_REQUIRED',
    ],
  ])('refuses: %s', async (_label, opts, code) => {
    await expect(
      hqScope(makePrisma(opts as never), F, 'u-1', {
        roles: ['franchise_owner'],
      }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code }) });
  });
});

describe('hqScope: ML-1 history window by ownership', () => {
  const OWNER = 'u-owner';
  const CREATED = new Date('2025-06-01T00:00:00Z');
  const JOIN = new Date('2026-09-15T10:30:00Z');
  const EARLY = new Date('2025-01-01T00:00:00Z');
  const row = (id: string, ownerId: string, visibleFrom: Date | null) => ({
    id,
    name: id,
    slug: id,
    status: 'active',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    franchiseRelation: ownerId === OWNER ? 'company' : 'franchisee',
    hqAccess: ownerId === OWNER ? 'manager' : 'console',
    franchiseJoinedAt: JOIN,
    franchiseVisibleFrom: visibleFrom,
    createdAt: CREATED,
    ownerId,
    ownerSince: null as Date | null,
    franchiseId: F,
  });
  const scopeOf = (rows: ReturnType<typeof row>[]) => {
    const prisma = makePrisma({});
    prisma.franchise.findUnique = jest.fn(async () => ({
      status: 'active',
      ownerId: OWNER,
    }));
    prisma.business.findMany = jest.fn(async () => rows);
    return hqScope(prisma, F, 'u-1', { now: NOW });
  };

  it("reads the franchise owner's own outlet from its first day", async () => {
    const s = await scopeOf([row('own', OWNER, CREATED)]);
    expect(s.byId.get('own')).toMatchObject({
      joinedAt: JOIN,
      visibleFrom: CREATED,
    });
    expect(s.clip('own', EARLY)).toEqual(CREATED);
  });

  it("keeps another owner's outlet clipped at its join, whatever the column says", async () => {
    // A franchisee row whose column was (wrongly) set to its creation: the
    // read side re-checks ownership and never widens the window.
    const s = await scopeOf([
      row('fr', 'u-franchisee', CREATED),
      row('fr-null', 'u-franchisee', null),
    ]);
    expect(s.byId.get('fr')?.visibleFrom).toEqual(JOIN);
    expect(s.clip('fr', EARLY)).toEqual(JOIN);
    expect(s.clip('fr-null', EARLY)).toEqual(JOIN);
  });

  it('re-clips an outlet once its owner is no longer the franchise owner', async () => {
    const before = await scopeOf([row('sold', OWNER, CREATED)]);
    expect(before.clip('sold', EARLY)).toEqual(CREATED);
    // Same stored column, new owner (a sale not yet re-stamped): clipped.
    const after = await scopeOf([row('sold', 'u-buyer', CREATED)]);
    expect(after.clip('sold', EARLY)).toEqual(JOIN);
  });

  it("never reads before the current owner's time (bought after creation)", async () => {
    const bought = new Date('2026-04-01T00:00:00Z');
    const s = await scopeOf([
      { ...row('bought', OWNER, CREATED), ownerSince: bought },
    ]);
    expect(s.byId.get('bought')?.visibleFrom).toEqual(bought);
    expect(s.clip('bought', EARLY)).toEqual(bought);
    // Bought after it joined: not even back to the join (the seller's time).
    const late = new Date('2026-10-01T00:00:00Z');
    const t = await scopeOf([
      { ...row('late', OWNER, CREATED), ownerSince: late },
    ]);
    expect(t.clip('late', EARLY)).toEqual(late);
  });

  it("the owner's choice to hide history clips at the join", async () => {
    const s = await scopeOf([row('own', OWNER, JOIN)]);
    expect(s.clip('own', EARLY)).toEqual(JOIN);
  });

  it('an own outlet with no window stamp falls back to the join (fail closed)', async () => {
    const s = await scopeOf([row('own', OWNER, null)]);
    expect(s.clip('own', EARLY)).toEqual(JOIN);
  });

  it('no counting-from note for an outlet read from its first day', async () => {
    const s = await scopeOf([
      row('own', OWNER, CREATED),
      row('fr', 'u-x', null),
    ]);
    const notes = countingFromNotes(
      s.outlets.map((o) => ({
        outlet: o,
        readFrom: EARLY,
        firstDay: '2026-09-16',
        clip: 'instant' as const,
      })),
    );
    expect(notes.map((n) => n.businessId)).toEqual(['fr']);
  });
});

describe('franchiseAuditDetails (RX-34)', () => {
  it('keeps ids, enums, numbers, booleans and arrays of them', () => {
    expect(
      franchiseAuditDetails({
        role: 'area_manager',
        outlets: ['b-1', 'b-2'],
        count: 3,
        ok: true,
        none: null,
        reason: 'franchise_deleted',
      }),
    ).toEqual({
      role: 'area_manager',
      outlets: ['b-1', 'b-2'],
      count: 3,
      ok: true,
      none: null,
      reason: 'franchise_deleted',
    });
  });

  it('drops person data, free text and nested objects', () => {
    expect(
      franchiseAuditDetails({
        email: 'a@b.test',
        inviteeEmail: 'x',
        phone: '9999999999',
        name: 'Asha',
        ownerName: 'Ravi',
        address: 'x',
        notes: 'x',
        ipAddress: '1.2.3.4',
        userAgent: 'x',
        reason: 'He asked me to, see the email',
        nested: { id: 'b-1' },
        when: Number.NaN,
      }),
    ).toEqual({});
  });
});

describe('countingFromNotes (CQ-25)', () => {
  const outlet = (o: Partial<HqOutlet>) =>
    ({
      businessId: 'b-a',
      name: 'Mehta Fashions Andheri',
      relation: 'company',
      joinedAt: new Date('2026-11-10T06:30:00Z'),
      visibleFrom: new Date('2026-11-10T06:30:00Z'),
      createdAt: new Date('2026-05-01T04:00:00Z'),
      timeZone: 'Asia/Kolkata',
      ...o,
    }) as HqOutlet;
  const at = (iso: string) => new Date(iso);

  it('names a company outlet that sold before it joined, read from before the join', () => {
    expect(
      countingFromNotes([
        {
          outlet: outlet({}),
          readFrom: at('2026-11-01T00:00:00Z'),
          firstDay: '2026-11-10',
          clip: 'instant',
        },
      ]),
    ).toEqual([
      {
        businessId: 'b-a',
        name: 'Mehta Fashions Andheri',
        relation: 'company',
        joinedAt: '2026-11-10T06:30:00.000Z',
        timeZone: 'Asia/Kolkata',
        from: '2026-11-10',
        clip: 'instant',
      },
    ]);
  });

  it('names a franchisee the same way (the clip is the same for both)', () => {
    const [n] = countingFromNotes([
      {
        outlet: outlet({ relation: 'franchisee' }),
        readFrom: at('2026-11-01T00:00:00Z'),
        firstDay: '2026-11-11',
        clip: 'books',
      },
    ]);
    expect(n).toMatchObject({
      relation: 'franchisee',
      from: '2026-11-11',
      clip: 'books',
    });
  });

  it('says nothing when the report starts after the join', () => {
    expect(
      countingFromNotes([
        {
          outlet: outlet({}),
          readFrom: at('2026-11-12T00:00:00Z'),
          firstDay: '2026-11-10',
          clip: 'instant',
        },
      ]),
    ).toEqual([]);
  });

  it('says nothing for an outlet created as it joined (no life before the brand)', () => {
    const joinedAt = at('2026-11-10T06:30:00Z');
    expect(
      countingFromNotes([
        {
          outlet: outlet({
            joinedAt,
            createdAt: new Date(joinedAt.getTime() - 5_000),
          }),
          readFrom: at('2026-11-01T00:00:00Z'),
          firstDay: '2026-11-10',
          clip: 'instant',
        },
      ]),
    ).toEqual([]);
  });
});

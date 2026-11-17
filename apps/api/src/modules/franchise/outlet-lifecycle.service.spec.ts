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

import { FranchiseService } from './franchise.service';
import { OutletLifecycleService } from './outlet-lifecycle.service';
import { hashJoinCode } from 'src/lib/franchise';
import { accessCacheKeys } from 'src/lib/common/utils/access-cache.util';

// RX-36: every outlet is on Enterprise here (coverage has its own specs).
jest.mock('src/lib/billing', () => {
  const actual = jest.requireActual('src/lib/billing');
  return {
    ...actual,
    outletCoverage: jest.fn(
      async (_p: unknown, ids: readonly string[]) =>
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
  };
});
// The HQ write gate reads the brand's outlets; these specs stub other rows.
jest
  .spyOn(FranchiseService.prototype, 'assertHqWritable')
  .mockResolvedValue(undefined);

/**
 * RX-35 (franchise-plan F3): join codes, a franchisee's consent and join,
 * HQ access, leave, and the self-serve ownership transfer. The real
 * FranchiseService does the link/unlink writes; Prisma and the catalog are
 * hand-built mocks.
 */

const F = 'f-1';
const HQ = 'u-hq';
const OWNER = 'u-owner';
const NEWBIE = 'u-new';
const NOW = new Date('2026-10-25T10:00:00Z');
const LATER = new Date('2026-10-30T10:00:00Z');
/** When the test businesses were created: well before any join. */
const CREATED = new Date('2026-01-01T00:00:00Z');
const CODE = 'K7QM2XRA';

type Biz = {
  id: string;
  ownerId: string;
  franchiseId: string | null;
  franchiseRelation: string | null;
  hqAccess: string | null;
  franchiseJoinedAt: Date | null;
  status: string;
  closingRequestedAt: Date | null;
  name: string;
  slug: string;
  type: string;
  configSource: string;
  businessKind?: string;
  createdAt?: Date;
  ownerSince?: Date | null;
  franchiseVisibleFrom?: Date | null;
};

function world(opts: {
  businesses?: Partial<Biz>[];
  invite?: Record<string, unknown> | null;
  members?: Array<{ userId: string; role: string; status?: string }>;
  users?: Record<string, { email: string; twoFactorEnabled?: boolean }>;
  franchiseStatus?: string;
  subscription?: Record<string, unknown> | null;
  pendingOpenCodes?: number;
}) {
  const businesses = new Map<string, Biz>();
  for (const b of opts.businesses ?? []) {
    const row: Biz = {
      id: 'b-1',
      ownerId: OWNER,
      franchiseId: null,
      franchiseRelation: null,
      hqAccess: null,
      franchiseJoinedAt: null,
      status: 'active',
      closingRequestedAt: null,
      name: 'Kothrud',
      slug: 'kothrud',
      type: 'retail',
      configSource: 'local',
      createdAt: CREATED,
      ...b,
    };
    businesses.set(row.id, row);
  }
  let invite = opts.invite ?? null;
  const members = (
    opts.members ?? [{ userId: HQ, role: 'franchise_owner' }]
  ).map((m) => ({ id: `fu-${m.userId}`, status: 'active', ...m }));
  const users = opts.users ?? {
    [OWNER]: { email: 'owner@example.in' },
    [NEWBIE]: { email: 'new@example.in' },
    [HQ]: { email: 'hq@example.in' },
  };
  const store = new Map<string, unknown>();
  const cache = {
    get: jest.fn(async (k: string) => store.get(k)),
    set: jest.fn(async (k: string, v: unknown) => void store.set(k, v)),
    del: jest.fn(async (k: string) => void store.delete(k)),
  };
  const matches = (b: Biz, where: any) =>
    (where.id === undefined ||
      (typeof where.id === 'string'
        ? b.id === where.id
        : !where.id.in || where.id.in.includes(b.id))) &&
    (where.franchiseId === undefined || b.franchiseId === where.franchiseId) &&
    (where.franchiseRelation === undefined ||
      b.franchiseRelation === where.franchiseRelation) &&
    (where.ownerId === undefined || b.ownerId === where.ownerId) &&
    (where.businessKind === undefined ||
      (b.businessKind ?? 'store') === where.businessKind);
  const audits: any[] = [];
  const tenantAudits: any[] = [];
  const prisma: any = {
    franchise: {
      findUnique: jest.fn(async () => ({
        id: F,
        ownerId: HQ,
        status: opts.franchiseStatus ?? 'active',
      })),
    },
    franchiseUser: {
      findFirst: jest.fn(
        async ({ where }: any) =>
          members.find(
            (m) =>
              m.userId === where.userId &&
              m.status === 'active' &&
              (!where.role || m.role === where.role),
          ) ?? null,
      ),
      findMany: jest.fn(async () => members),
    },
    franchiseUserOutlet: { deleteMany: jest.fn(async () => ({ count: 0 })) },
    franchiseInvite: {
      count: jest.fn(async () => opts.pendingOpenCodes ?? 0),
      create: jest.fn(async ({ data }: any) => {
        invite = { id: 'inv-new', attempts: 0, status: 'pending', ...data };
        return { id: 'inv-new' };
      }),
      findUnique: jest.fn(async ({ where }: any) =>
        invite && invite.codeHash === where.codeHash
          ? {
              franchise: {
                name: 'Zeta Fashion',
                logo: null,
                status: opts.franchiseStatus ?? 'active',
                ownerId: HQ,
              },
              ...invite,
            }
          : null,
      ),
      findFirst: jest.fn(async () =>
        invite && invite.status === 'pending' ? invite : null,
      ),
      findMany: jest.fn(async () => (invite ? [invite] : [])),
      updateMany: jest.fn(async ({ where, data }: any) => {
        if (!invite) return { count: 0 };
        if (where.id && where.id !== invite.id) return { count: 0 };
        if (where.status && where.status !== invite.status) return { count: 0 };
        if (where.kind && where.kind !== invite.kind) return { count: 0 };
        if (data.attempts?.increment) {
          invite.attempts = (invite.attempts as number) + 1;
        } else {
          Object.assign(invite, data);
        }
        return { count: 1 };
      }),
    },
    franchiseAuditLog: {
      create: jest.fn(async ({ data }: any) => {
        audits.push(data);
        return { id: 'fa' };
      }),
      createMany: jest.fn(async ({ data }: any) => {
        audits.push(...data);
        return { count: data.length };
      }),
    },
    auditLog: {
      create: jest.fn(async ({ data }: any) => {
        tenantAudits.push(data);
        return { id: 'al' };
      }),
    },
    business: {
      findUnique: jest.fn(async ({ where }: any) => {
        const b = businesses.get(where.id);
        if (!b) return null;
        return {
          ...b,
          franchise: b.franchiseId
            ? {
                id: b.franchiseId,
                name: 'Zeta Fashion',
                logo: null,
                status: 'active',
                ownerId: HQ,
              }
            : null,
        };
      }),
      findUniqueOrThrow: jest.fn(async ({ where }: any) =>
        businesses.get(where.id),
      ),
      findMany: jest.fn(async ({ where }: any) =>
        [...businesses.values()].filter(
          (b) =>
            matches(b, where) &&
            (where.franchiseId !== null || b.franchiseId === null),
        ),
      ),
      update: jest.fn(async ({ where, data }: any) => {
        Object.assign(businesses.get(where.id), data);
        return businesses.get(where.id);
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hits = [...businesses.values()].filter((b) => matches(b, where));
        for (const b of hits) Object.assign(b, data);
        return { count: hits.length };
      }),
    },
    businessUser: {
      findMany: jest.fn(async () => [{ userId: OWNER }]),
      upsert: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    user: {
      findUnique: jest.fn(async ({ where }: any) =>
        users[where.id]
          ? {
              id: where.id,
              banned: false,
              deletionRequestedAt: null,
              role: 'user',
              twoFactorEnabled: false,
              ...users[where.id],
            }
          : null,
      ),
    },
    subscription: {
      findFirst: jest.fn(async () => opts.subscription ?? null),
      update: jest.fn(async () => ({})),
    },
    $queryRaw: jest.fn(async () => [
      { status: opts.franchiseStatus ?? 'active' },
    ]),
    // ML-1: the two `franchise_visible_from` UPDATEs, on the in-memory rows
    // (the franchise's owner is HQ).
    $executeRaw: jest.fn(async (strings: TemplateStringsArray, ...v: any[]) =>
      executeVisibleFrom(businesses, strings.join('?'), v),
    ),
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));

  const catalog = {
    lockBrandCatalogsInTx: jest.fn(async () => undefined),
    bumpRevisionInTx: jest.fn(async () => 7),
    clearBrandOverridesInTx: jest.fn(async () => undefined),
  };
  const events = { emit: jest.fn() };
  const franchises = new FranchiseService(
    prisma,
    {} as any,
    {} as any,
    {} as any,
    cache as any,
    events as any,
    catalog as any,
  );
  const subscriptions = { handleOwnershipTransfer: jest.fn(async () => {}) };
  const twoFactor = {
    verifyTOTP: jest.fn(async () => ({})),
    verifyBackupCode: jest.fn(async () => ({})),
  };
  const gateway = { setCancelAtPeriodEnd: jest.fn(async () => ({})) };
  const notices = { notifyNewOwner: jest.fn(async () => undefined) };
  const svc = new OutletLifecycleService(
    prisma,
    franchises,
    subscriptions as any,
    { api: twoFactor } as any,
    cache as any,
    events as any,
    gateway as any,
    notices as any,
  );
  return {
    svc,
    franchises,
    prisma,
    cache,
    catalog,
    businesses,
    audits,
    tenantAudits,
    twoFactor,
    gateway,
    subscriptions,
    events,
    notices,
    get invite() {
      return invite;
    },
  };
}

/** ML-1: the brand owner's own business (the franchise's owner is HQ). */
const ownBusiness = (b: Biz) => b.franchiseId === F && b.ownerId === HQ;
const later = (a: Date | null, b: Date) => (a && a > b ? a : b);
/** ML-1 `GREATEST(created_at, owner_since)`. */
const floorOf = (b: Biz) => later(b.ownerSince ?? null, b.createdAt ?? CREATED);

/** ML-1 `restampVisibleFrom` over the in-memory rows. */
function restampRows(businesses: Map<string, Biz>, ids: string[]): number {
  const rows = ids.flatMap((id) => {
    const b = businesses.get(id);
    return b?.franchiseId ? [b] : [];
  });
  for (const b of rows) {
    if (!ownBusiness(b)) b.franchiseVisibleFrom = b.franchiseJoinedAt;
    else if (b.franchiseRelation === 'franchisee') {
      b.franchiseVisibleFrom = later(b.franchiseJoinedAt, floorOf(b));
    } else b.franchiseVisibleFrom = floorOf(b);
  }
  return rows.length;
}

/** ML-1 `writeHistoryChoice`: only while the caller owns outlet and brand. */
function historyChoiceRows(
  businesses: Map<string, Biz>,
  [show, businessId, franchiseId, ownerId]: [boolean, string, string, string],
): number {
  const b = businesses.get(businessId);
  const owns = b?.franchiseId === franchiseId && b?.ownerId === ownerId;
  if (!b || !owns || !ownBusiness(b)) return 0;
  b.franchiseVisibleFrom = show
    ? floorOf(b)
    : later(b.franchiseJoinedAt, floorOf(b));
  return 1;
}

/** A nested `Prisma.sql` fragment (no runtime class to test against). */
const isSqlFragment = (x: unknown) =>
  typeof x === 'object' && x !== null && 'strings' in x && 'values' in x;

/** ML-1: the two `franchise_visible_from` UPDATEs, told apart by their SQL. */
function executeVisibleFrom(
  businesses: Map<string, Biz>,
  sql: string,
  v: any[],
): number {
  // The floor is a nested SQL fragment (`Prisma.sql`), not a value.
  const plain = v.filter((x) => !isSqlFragment(x));
  return sql.includes('ANY(')
    ? restampRows(businesses, plain[0])
    : historyChoiceRows(businesses, plain as [boolean, string, string, string]);
}

const outletInvite = (over: Record<string, unknown> = {}) => ({
  id: 'inv-1',
  franchiseId: F,
  kind: 'outlet',
  codeHash: hashJoinCode(CODE, 'outlet'),
  status: 'pending',
  attempts: 0,
  hqAccess: 'console',
  expiresAt: LATER,
  ...over,
});

const transferInvite = (over: Record<string, unknown> = {}) => ({
  id: 'inv-t',
  franchiseId: F,
  kind: 'transfer',
  codeHash: hashJoinCode(CODE, 'transfer'),
  email: 'new@example.in',
  businessId: 'b-1',
  invitedByUserId: HQ,
  status: 'pending',
  attempts: 0,
  expiresAt: LATER,
  ...over,
});

const code = (c: Promise<unknown>) =>
  c.then(
    () => 'resolved',
    (e: any) => e?.response?.code ?? e?.message,
  );

describe('RX-35 join codes (HQ)', () => {
  it('pricing v4: a join code is a franchise-network write (needs Enterprise, not just a Growth company)', async () => {
    const w = world({});
    const spy = jest.mocked(
      // eslint-disable-next-line @typescript-eslint/unbound-method -- the spied prototype method
      FranchiseService.prototype.assertHqWritable,
    );
    spy.mockClear();
    await w.svc.createJoinCode(F, HQ, {}, NOW);
    expect(spy).toHaveBeenCalledWith(F, HQ, { now: NOW, network: true });
  });

  it('stores only the keyed hash, always as a franchisee code, and audits it', async () => {
    const w = world({});
    const created = await w.svc.createJoinCode(F, HQ, {}, NOW);
    expect(created.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    const data = w.prisma.franchiseInvite.create.mock.calls[0][0].data;
    expect(data.codeHash).toBe(
      hashJoinCode(created.code.replace('-', ''), 'outlet'),
    );
    expect(JSON.stringify(data)).not.toContain(created.code.replace('-', ''));
    expect(data).toMatchObject({
      kind: 'outlet',
      relation: 'franchisee',
      hqAccess: 'console',
      expiresAt: new Date(NOW.getTime() + 7 * 86_400_000),
    });
    expect(w.audits).toEqual([
      expect.objectContaining({
        action: 'franchise.invite_created',
        targetType: 'invite',
        details: { kind: 'outlet', hqAccess: 'console' },
      }),
    ]);
  });

  it('only owners create codes; a viewer is refused', async () => {
    const w = world({ members: [{ userId: HQ, role: 'viewer' }] });
    expect(await code(w.svc.createJoinCode(F, HQ, {}, NOW))).toBe(
      'ROLE_REQUIRED',
    );
  });

  it('caps open codes per brand', async () => {
    const w = world({ pendingOpenCodes: 50 });
    expect(await code(w.svc.createJoinCode(F, HQ, {}, NOW))).toBe(
      'FRANCHISE_JOIN_CODES_LIMIT',
    );
  });

  it('a pending code past its expiry lists as expired; revoke is audited', async () => {
    const w = world({ invite: outletInvite({ expiresAt: NOW }) });
    const [row] = await w.svc.listJoinCodes(F, HQ, NOW);
    expect(row.status).toBe('expired');
    await w.svc.revokeJoinCode(F, 'inv-1', HQ);
    expect(w.invite.status).toBe('revoked');
    expect(w.audits.at(-1)).toMatchObject({
      action: 'franchise.invite_revoked',
    });
  });
});

describe('RX-35 franchisee join (consent)', () => {
  it.each([
    ['malformed', 'NOPE', {}],
    ['unknown', 'ZZZZZZZZ', {}],
    ['expired', CODE, { expiresAt: NOW }],
    ['revoked', CODE, { status: 'revoked' }],
    ['used', CODE, { status: 'accepted' }],
    ['burned', CODE, { attempts: 20 }],
  ])('a %s code is the one invalid answer', async (_label, c, over) => {
    const w = world({ invite: outletInvite(over) });
    expect(await code(w.svc.previewJoin(OWNER, c, NOW))).toBe(
      'FRANCHISE_JOIN_CODE_INVALID',
    );
  });

  it('a code of an inactive brand is the same invalid answer', async () => {
    const w = world({ invite: outletInvite(), franchiseStatus: 'suspended' });
    expect(await code(w.svc.previewJoin(OWNER, CODE, NOW))).toBe(
      'FRANCHISE_JOIN_CODE_INVALID',
    );
  });

  it('the consent names what HQ sees and never sees, lists only the caller’s free businesses, and counts the look', async () => {
    const w = world({
      invite: outletInvite(),
      businesses: [
        { id: 'b-1' },
        { id: 'b-2', franchiseId: 'f-other' },
        { id: 'b-3', ownerId: 'someone-else' },
      ],
    });
    const consent = await w.svc.previewJoin(OWNER, 'k7qm-2xra', NOW);
    expect(consent).toMatchObject({
      brand: { name: 'Zeta Fashion' },
      relation: 'franchisee',
      suggestedHqAccess: 'console',
      hqSees: ['sales', 'menu', 'activity'],
      twoFactorRequired: false,
    });
    expect(consent.hqNeverSees).toEqual(
      expect.arrayContaining(['guests', 'history_before_joining']),
    );
    expect(consent.businesses.map((b) => b.id)).toEqual(['b-1']);
    expect(JSON.stringify(consent)).not.toContain(F);
    expect(w.invite.attempts).toBe(1);
  });

  it('pricing v4 L1: a join re-checks the Enterprise (network) gate at accept time', async () => {
    const gate = jest.mocked(
      // eslint-disable-next-line @typescript-eslint/unbound-method -- the spied prototype method
      FranchiseService.prototype.assertHqWritable,
    );
    gate.mockClear();
    gate.mockRejectedValueOnce(new Error('needs Enterprise'));
    const w = world({ invite: outletInvite(), businesses: [{ id: 'b-1' }] });
    await expect(
      w.svc.acceptJoin(
        OWNER,
        { code: CODE, businessId: 'b-1', hqAccess: 'manager' },
        {},
        NOW,
      ),
    ).rejects.toThrow('needs Enterprise');
    expect(gate).toHaveBeenCalledWith(F, OWNER, { now: NOW, network: true });
    expect(w.invite.status).not.toBe('accepted');
  });

  it('joins as a franchisee with the access the owner chose, consumes the code, audits both sides and drops HQ members’ cached access', async () => {
    const w = world({ invite: outletInvite(), businesses: [{ id: 'b-1' }] });
    await w.cache.set(accessCacheKeys.membership(HQ, 'b-1'), { none: true });
    const out = await w.svc.acceptJoin(
      OWNER,
      { code: CODE, businessId: 'b-1', hqAccess: 'manager' },
      {},
      NOW,
    );
    expect(out).toMatchObject({
      businessId: 'b-1',
      franchiseId: F,
      relation: 'franchisee',
      hqAccess: 'manager',
    });
    expect(w.businesses.get('b-1')).toMatchObject({
      franchiseId: F,
      franchiseRelation: 'franchisee',
      hqAccess: 'manager',
      franchiseJoinedAt: expect.any(Date),
    });
    expect(w.invite).toMatchObject({
      status: 'accepted',
      acceptedByUserId: OWNER,
      acceptedBusinessId: 'b-1',
      hqAccess: 'manager',
    });
    expect(w.audits.map((a) => a.action)).toEqual(['franchise.outlet_joined']);
    expect(w.audits[0].details).toMatchObject({
      relation: 'franchisee',
      hqAccess: 'manager',
      inviteId: 'inv-1',
    });
    expect(w.tenantAudits.map((a) => a.action)).toEqual([
      'franchise.outlet_linked',
    ]);
    expect(w.catalog.bumpRevisionInTx).toHaveBeenCalled();
    expect(w.cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership(HQ, 'b-1'),
    );
    expect(w.prisma.$queryRaw).toHaveBeenCalled();
  });

  it('refuses a business the caller does not own (a franchise owner reaching it through a brand included)', async () => {
    const w = world({
      invite: outletInvite(),
      businesses: [{ id: 'b-1', ownerId: 'someone-else' }],
    });
    expect(
      await code(
        w.svc.acceptJoin(
          HQ,
          { code: CODE, businessId: 'b-1', hqAccess: 'console' },
          {},
          NOW,
        ),
      ),
    ).toBe('OUTLET_OWNER_REQUIRED');
    // A business that doesn't exist reads the same.
    expect(
      await code(
        w.svc.acceptJoin(
          OWNER,
          { code: CODE, businessId: 'nope', hqAccess: 'console' },
          {},
          NOW,
        ),
      ),
    ).toBe('OUTLET_OWNER_REQUIRED');
    expect(w.businesses.get('b-1').franchiseId).toBeNull();
  });

  it.each([
    [{ franchiseId: 'f-other' }, 'OUTLET_IN_FRANCHISE'],
    [{ status: 'deleted' }, 'OUTLET_NOT_ELIGIBLE'],
    [{ closingRequestedAt: NOW }, 'OUTLET_NOT_ELIGIBLE'],
    [{ status: 'suspended' }, 'OUTLET_NOT_ELIGIBLE'],
  ])('refuses a business that %j', async (over, expected) => {
    const w = world({
      invite: outletInvite(),
      businesses: [{ id: 'b-1', ...over }],
    });
    expect(
      await code(
        w.svc.acceptJoin(
          OWNER,
          { code: CODE, businessId: 'b-1', hqAccess: 'console' },
          {},
          NOW,
        ),
      ),
    ).toBe(expected);
    expect(w.invite.status).toBe('pending');
  });

  it('needs a two-step code when the owner has 2FA on', async () => {
    const w = world({
      invite: outletInvite(),
      businesses: [{ id: 'b-1' }],
      users: { [OWNER]: { email: 'owner@example.in', twoFactorEnabled: true } },
    });
    const dto = { code: CODE, businessId: 'b-1', hqAccess: 'console' as const };
    expect(await code(w.svc.acceptJoin(OWNER, dto, {}, NOW))).toBe(
      'STEP_UP_REQUIRED',
    );
    w.twoFactor.verifyTOTP.mockRejectedValueOnce(new Error('bad'));
    expect(
      await code(
        w.svc.acceptJoin(OWNER, { ...dto, twoFactorCode: '123456' }, {}, NOW),
      ),
    ).toBe('STEP_UP_INVALID');
    expect(w.businesses.get('b-1').franchiseId).toBeNull();
    await w.svc.acceptJoin(OWNER, { ...dto, twoFactorCode: '654321' }, {}, NOW);
    expect(w.twoFactor.verifyTOTP).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: { code: '654321' } }),
    );
    expect(w.businesses.get('b-1').franchiseId).toBe(F);
  });

  it('a brand deleted while the owner was accepting refuses the join', async () => {
    const w = world({ invite: outletInvite(), businesses: [{ id: 'b-1' }] });
    w.prisma.$queryRaw.mockResolvedValueOnce([{ status: 'deleted' }]);
    expect(
      await code(
        w.svc.acceptJoin(
          OWNER,
          { code: CODE, businessId: 'b-1', hqAccess: 'console' },
          {},
          NOW,
        ),
      ),
    ).toBe('FRANCHISE_INACTIVE');
  });
});

describe('RX-35 outlet Settings › Brand', () => {
  const member = (over: Partial<Biz> = {}) => ({
    id: 'b-1',
    franchiseId: F,
    franchiseRelation: 'franchisee',
    hqAccess: 'console',
    franchiseJoinedAt: NOW,
    ...over,
  });

  it('a franchisee owner changes HQ access, audited, with HQ caches dropped', async () => {
    const w = world({ businesses: [member()] });
    await w.cache.set(accessCacheKeys.membership(HQ, 'b-1'), { none: true });
    const brand = await w.svc.setHqAccess('b-1', OWNER, 'manager');
    expect(brand.hqAccess).toBe('manager');
    expect(brand.hqSees).toContain('day_to_day');
    expect(w.audits[0]).toMatchObject({
      action: 'franchise.outlet_hq_access_changed',
      details: { from: 'console', to: 'manager' },
    });
    expect(w.tenantAudits[0].action).toBe('franchise.hq_access_changed');
    expect(w.cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership(HQ, 'b-1'),
    );
  });

  it('a company outlet’s HQ access is fixed', async () => {
    const w = world({
      businesses: [
        member({ franchiseRelation: 'company', hqAccess: 'manager' }),
      ],
    });
    expect(await code(w.svc.setHqAccess('b-1', OWNER, 'console'))).toBe(
      'OUTLET_HQ_ACCESS_FIXED',
    );
  });

  it('HQ (FRANCHISE_OWNER through the brand) can never leave or change access for the outlet', async () => {
    const w = world({ businesses: [member()] });
    expect(await code(w.svc.leave('b-1', HQ))).toBe('OUTLET_OWNER_REQUIRED');
    expect(await code(w.svc.setHqAccess('b-1', HQ, 'manager'))).toBe(
      'OUTLET_OWNER_REQUIRED',
    );
    expect(await code(w.svc.startTransfer('b-1', HQ, 'x@example.in'))).toBe(
      'OUTLET_OWNER_REQUIRED',
    );
  });

  it('leaving unlinks at once, drops the brand items with a revision bump, revokes a pending transfer and every HQ member’s cache', async () => {
    const w = world({ businesses: [member()], invite: transferInvite() });
    await w.cache.set(accessCacheKeys.membership(HQ, 'b-1'), { ok: true });
    const out = await w.svc.leave('b-1', OWNER);
    expect(out).toEqual({ left: true, franchiseId: F });
    expect(w.businesses.get('b-1')).toMatchObject({
      franchiseId: null,
      franchiseRelation: null,
      hqAccess: null,
      franchiseJoinedAt: null,
      configSource: 'local',
    });
    expect(w.catalog.clearBrandOverridesInTx).toHaveBeenCalledWith(
      w.prisma,
      'b-1',
      F,
    );
    expect(w.catalog.bumpRevisionInTx).toHaveBeenCalledWith(w.prisma, 'b-1');
    expect(w.events.emit).toHaveBeenCalled();
    expect(w.invite.status).toBe('revoked');
    expect(w.audits[0]).toMatchObject({
      action: 'franchise.outlet_left',
      details: { reason: 'left' },
    });
    expect(w.tenantAudits[0]).toMatchObject({
      action: 'franchise.outlet_unlinked',
      details: { franchiseId: F, reason: 'left' },
    });
    expect(w.cache.del).toHaveBeenCalledWith(
      accessCacheKeys.membership(HQ, 'b-1'),
    );
  });

  it('leaving a brand it is not in says so', async () => {
    const w = world({ businesses: [{ id: 'b-1' }] });
    expect(await code(w.svc.leave('b-1', OWNER))).toBe(
      'OUTLET_NOT_IN_FRANCHISE',
    );
  });

  it('a manager reads the membership without the pending transfer', async () => {
    const w = world({ businesses: [member()], invite: transferInvite() });
    const asManager = await w.svc.getOutletBrand('b-1', 'u-manager', NOW);
    expect(asManager.isOwner).toBe(false);
    expect(asManager.pendingTransfer).toBeNull();
    const asOwner = await w.svc.getOutletBrand('b-1', OWNER, NOW);
    expect(asOwner.pendingTransfer?.email).not.toBe('new@example.in');
    // RX-36: the outlet's own coverage rides along.
    expect(asOwner.coverage).toEqual({ state: 'covered', graceUntil: null });
  });
});

describe('RX-35 ownership transfer', () => {
  const member = (over: Partial<Biz> = {}) => ({
    id: 'b-1',
    franchiseId: F,
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: NOW,
    ownerId: HQ,
    ...over,
  });

  it('starting one stores a hash and the lower-cased address, replaces an older one, and keeps the address out of the audit rows', async () => {
    const w = world({ businesses: [member()] });
    const t = await w.svc.startTransfer('b-1', HQ, 'New@Example.in', NOW);
    const data = w.prisma.franchiseInvite.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      kind: 'transfer',
      email: 'new@example.in',
      businessId: 'b-1',
      codeHash: hashJoinCode(t.code.replace('-', ''), 'transfer'),
    });
    expect(w.prisma.franchiseInvite.updateMany).toHaveBeenCalledWith({
      where: { businessId: 'b-1', kind: 'transfer', status: 'pending' },
      data: { status: 'revoked' },
    });
    expect(JSON.stringify([w.audits, w.tenantAudits])).not.toContain(
      'example.in',
    );
  });

  it('a code for another address, or the owner’s own, is the one invalid answer', async () => {
    const w = world({
      businesses: [member()],
      invite: transferInvite({ email: 'someone@example.in' }),
    });
    expect(await code(w.svc.previewTransfer(NEWBIE, CODE, NOW))).toBe(
      'OUTLET_TRANSFER_INVALID',
    );
    const w2 = world({
      businesses: [member({ ownerId: NEWBIE })],
      invite: transferInvite(),
    });
    expect(await code(w2.svc.previewTransfer(NEWBIE, CODE, NOW))).toBe(
      'OUTLET_TRANSFER_INVALID',
    );
  });

  it('a transfer started by an earlier owner is dead once the outlet changed hands', async () => {
    const w = world({
      businesses: [member({ ownerId: 'u-someone-else' })],
      invite: transferInvite(),
    });
    expect(await code(w.svc.previewTransfer(NEWBIE, CODE, NOW))).toBe(
      'OUTLET_TRANSFER_INVALID',
    );
  });

  it('an outlet that left the brand since can’t be taken with the code', async () => {
    const w = world({
      businesses: [member({ franchiseId: null })],
      invite: transferInvite(),
    });
    expect(await code(w.svc.previewTransfer(NEWBIE, CODE, NOW))).toBe(
      'OUTLET_TRANSFER_INVALID',
    );
  });

  it('company → franchisee: the new owner owns it, picks HQ access, the previous owner is removed by default, audited', async () => {
    const w = world({ businesses: [member()], invite: transferInvite() });
    const consent = await w.svc.previewTransfer(NEWBIE, CODE, NOW);
    expect(consent.relationAfter).toBe('franchisee');
    const out = await w.svc.acceptTransfer(
      NEWBIE,
      { code: CODE, hqAccess: 'console' },
      {},
      NOW,
    );
    expect(out).toMatchObject({
      businessId: 'b-1',
      relation: 'franchisee',
      hqAccess: 'console',
    });
    expect(w.businesses.get('b-1')).toMatchObject({
      ownerId: NEWBIE,
      franchiseRelation: 'franchisee',
      hqAccess: 'console',
      franchiseId: F,
    });
    const demote = w.prisma.businessUser.updateMany.mock.calls[0][0];
    expect(demote.where).toEqual({ userId: HQ, businessId: 'b-1' });
    expect(demote.data).toMatchObject({
      role: 'manager',
      status: 'removed',
      removedAt: expect.any(Date),
    });
    expect(w.invite).toMatchObject({
      status: 'accepted',
      acceptedByUserId: NEWBIE,
    });
    expect(w.audits.at(-1)).toMatchObject({
      action: 'franchise.outlet_transferred',
      details: expect.objectContaining({
        relationFrom: 'company',
        relationTo: 'franchisee',
        previousOwnerKept: false,
      }),
    });
    expect(w.tenantAudits.at(-1)).toMatchObject({
      action: 'business.ownership_transferred',
      details: expect.objectContaining({
        previousOwnerId: HQ,
        newOwnerId: NEWBIE,
      }),
    });
    expect(w.subscriptions.handleOwnershipTransfer).toHaveBeenCalledWith(
      'b-1',
      NEWBIE,
    );
    // RX-36: the §3.6 "choose a plan" notice goes to the new owner.
    expect(w.notices.notifyNewOwner).toHaveBeenCalledWith('b-1', NEWBIE);
  });

  it('RX-36: a failing new-owner notice never undoes the transfer', async () => {
    const w = world({ businesses: [member()], invite: transferInvite() });
    w.notices.notifyNewOwner.mockRejectedValueOnce(new Error('smtp down'));
    await expect(
      w.svc.acceptTransfer(
        NEWBIE,
        { code: CODE, hqAccess: 'console' },
        {},
        NOW,
      ),
    ).resolves.toMatchObject({ businessId: 'b-1' });
    expect(w.businesses.get('b-1')).toMatchObject({ ownerId: NEWBIE });
  });

  it('franchisee → a brand owner: becomes a company outlet with manager access; the previous owner may be kept', async () => {
    const w = world({
      businesses: [
        member({
          ownerId: OWNER,
          franchiseRelation: 'franchisee',
          hqAccess: 'console',
        }),
      ],
      invite: transferInvite({
        email: 'hq@example.in',
        invitedByUserId: OWNER,
      }),
    });
    const out = await w.svc.acceptTransfer(
      HQ,
      { code: CODE, hqAccess: 'console', keepPreviousOwner: true },
      {},
      NOW,
    );
    expect(out).toMatchObject({ relation: 'company', hqAccess: 'manager' });
    const demote = w.prisma.businessUser.updateMany.mock.calls[0][0];
    expect(demote.data.status).toBeUndefined();
    expect(demote.data.role).toBe('manager');
  });

  it('an AutoPay plan paid by the old owner blocks the transfer before anything moves', async () => {
    const w = world({
      businesses: [member()],
      invite: transferInvite(),
      subscription: {
        id: 's-1',
        source: 'razorpay',
        razorpaySubscriptionId: 'sub_rzp',
        billingUserId: HQ,
        cancelAtPeriodEnd: false,
      },
    });
    expect(
      await code(w.svc.acceptTransfer(NEWBIE, { code: CODE }, {}, NOW)),
    ).toBe('BILLING_CHANGE_UNAVAILABLE');
    expect(w.businesses.get('b-1').ownerId).toBe(HQ);
    expect(w.invite.status).toBe('pending');
  });

  it('a failed accept undoes the Dodo cancel it scheduled for the old owner', async () => {
    const w = world({
      businesses: [member()],
      invite: transferInvite(),
      subscription: {
        id: 's-1',
        source: 'dodo',
        dodoSubscriptionId: 'sub_dodo',
        billingUserId: HQ,
        cancelAtPeriodEnd: false,
      },
    });
    w.prisma.auditLog.create.mockRejectedValueOnce(new Error('boom'));
    await expect(
      w.svc.acceptTransfer(NEWBIE, { code: CODE }, {}, NOW),
    ).rejects.toThrow('boom');
    expect(w.gateway.setCancelAtPeriodEnd.mock.calls).toEqual([
      ['sub_dodo', true],
      ['sub_dodo', false],
    ]);
  });

  it('the owner write is conditional: an owner change in between transfers nothing', async () => {
    const w = world({ businesses: [member()], invite: transferInvite() });
    const realUpdateMany = w.prisma.business.updateMany.getMockImplementation();
    w.prisma.business.updateMany.mockImplementation(async (args: any) =>
      args.data.ownerId ? { count: 0 } : realUpdateMany(args),
    );
    expect(
      await code(w.svc.acceptTransfer(NEWBIE, { code: CODE }, {}, NOW)),
    ).toBe('NEW_OWNER_INVALID');
  });

  it('a used code can’t be accepted twice', async () => {
    const w = world({ businesses: [member()], invite: transferInvite() });
    await w.svc.acceptTransfer(NEWBIE, { code: CODE }, {}, NOW);
    expect(
      await code(w.svc.acceptTransfer(NEWBIE, { code: CODE }, {}, NOW)),
    ).toBe('OUTLET_TRANSFER_INVALID');
  });

  // Pricing v4 H1: a Growth brand must not turn company outlets into
  // franchisees by transferring them (the "company, then transfer away"
  // route to a franchise network on Growth).
  describe('pricing v4 H1: company → franchisee needs an Enterprise brand', () => {
    const gate = () =>
      jest.mocked(
        // eslint-disable-next-line @typescript-eslint/unbound-method -- the spied prototype method
        FranchiseService.prototype.assertHqWritable,
      );
    const network = { now: NOW, network: true };

    it('starting a transfer of a company outlet to an outsider runs the network gate', async () => {
      gate().mockClear();
      const w = world({ businesses: [member()] });
      await w.svc.startTransfer('b-1', HQ, 'outsider@example.in', NOW);
      expect(gate()).toHaveBeenCalledWith(F, '', network);
    });

    it('a refused gate stops the start: nothing is written', async () => {
      gate().mockRejectedValueOnce(new Error('needs Enterprise'));
      const w = world({ businesses: [member()] });
      await expect(
        w.svc.startTransfer('b-1', HQ, 'outsider@example.in', NOW),
      ).rejects.toThrow('needs Enterprise');
      expect(w.prisma.franchiseInvite.create).not.toHaveBeenCalled();
    });

    it('to an active owner of the brand it stays a company outlet: no network gate', async () => {
      gate().mockClear();
      const w = world({ businesses: [member()] });
      w.prisma.franchiseUser.findFirst.mockResolvedValueOnce({
        userId: 'u-coowner',
      });
      await w.svc.startTransfer('b-1', HQ, 'coowner@example.in', NOW);
      expect(gate()).not.toHaveBeenCalledWith(F, '', network);
    });

    it('a franchisee outlet changing hands does not grow the network: no gate', async () => {
      gate().mockClear();
      const w = world({
        businesses: [member({ franchiseRelation: 'franchisee' })],
      });
      await w.svc.startTransfer('b-1', HQ, 'outsider@example.in', NOW);
      expect(gate()).not.toHaveBeenCalled();
    });

    it('accepting re-checks at accept time; refused, the outlet stays the company’s', async () => {
      const w = world({ businesses: [member()], invite: transferInvite() });
      gate().mockClear();
      gate().mockRejectedValueOnce(new Error('needs Enterprise'));
      await expect(
        w.svc.acceptTransfer(NEWBIE, { code: CODE }, {}, NOW),
      ).rejects.toThrow('needs Enterprise');
      expect(gate()).toHaveBeenCalledWith(F, NEWBIE, network);
      expect(w.businesses.get('b-1')).toMatchObject({
        ownerId: HQ,
        franchiseRelation: 'company',
      });
    });
  });
});

describe('RX-08 a warehouse stays in its brand', () => {
  const dc = (over: Partial<Biz> = {}) => ({
    id: 'b-1',
    franchiseId: F,
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: NOW,
    ownerId: HQ,
    businessKind: 'warehouse',
    ...over,
  });

  it('its owner cannot leave the franchise; nothing is unlinked', async () => {
    const w = world({ businesses: [dc({ ownerId: OWNER })] });
    expect(await code(w.svc.leave('b-1', OWNER))).toBe(
      'WAREHOUSE_STAYS_IN_BRAND',
    );
    expect(w.businesses.get('b-1')?.franchiseId).toBe(F);
    expect(w.catalog.bumpRevisionInTx).not.toHaveBeenCalled();
  });

  it('it is never handed to a franchisee (preview and accept refuse)', async () => {
    const w = world({ businesses: [dc()], invite: transferInvite() });
    expect(await code(w.svc.previewTransfer(NEWBIE, CODE, NOW))).toBe(
      'WAREHOUSE_STAYS_IN_BRAND',
    );
    const w2 = world({ businesses: [dc()], invite: transferInvite() });
    expect(
      await code(
        w2.svc.acceptTransfer(
          NEWBIE,
          { code: CODE, hqAccess: 'console' },
          {},
          NOW,
        ),
      ),
    ).toBe('WAREHOUSE_STAYS_IN_BRAND');
    expect(w2.businesses.get('b-1')).toMatchObject({
      ownerId: HQ,
      franchiseRelation: 'company',
    });
    expect(w2.invite?.status).toBe('pending');
  });

  it('it may go to another owner of the brand, staying a company outlet', async () => {
    const w = world({
      businesses: [dc({ ownerId: OWNER })],
      invite: transferInvite({
        email: 'hq@example.in',
        invitedByUserId: OWNER,
      }),
    });
    const out = await w.svc.acceptTransfer(HQ, { code: CODE }, {}, NOW);
    expect(out).toMatchObject({ relation: 'company', hqAccess: 'manager' });
  });
});

describe('ML-1 HQ history window by ownership', () => {
  const HISTORY = 'history_before_joining';
  /** Bought by the brand owner between its creation and its join. */
  const BOUGHT = new Date('2026-06-01T00:00:00Z');
  const linkOwn = (w: ReturnType<typeof world>, ownerId: string) =>
    w.prisma.$transaction((tx: any) =>
      w.franchises.linkOutletInTx(tx, {
        franchiseId: F,
        businessId: 'b-1',
        actorUserId: ownerId,
        relation: 'company',
        hqAccess: 'manager',
        configSource: 'hybrid',
        franchiseAction: 'franchise.outlet_linked',
        expectedOwnerId: ownerId,
      }),
    );
  const ownMember = (over: Partial<Biz> = {}): Partial<Biz> => ({
    id: 'b-1',
    ownerId: HQ,
    franchiseId: F,
    franchiseRelation: 'company',
    hqAccess: 'manager',
    franchiseJoinedAt: NOW,
    franchiseVisibleFrom: CREATED,
    businessKind: 'store',
    ...over,
  });
  const show = (on: boolean, twoFactorCode?: string) => ({
    showHistory: on,
    ...(twoFactorCode ? { twoFactorCode } : {}),
  });

  it("the brand owner's own business joins with its full history, shown and changeable", async () => {
    const w = world({
      businesses: [{ id: 'b-1', ownerId: HQ, franchiseId: null }],
    });
    await linkOwn(w, HQ);
    const row = w.businesses.get('b-1');
    expect(row.franchiseJoinedAt).toBeInstanceOf(Date);
    expect(row.franchiseVisibleFrom).toEqual(CREATED);
    const brand = await w.svc.getOutletBrand('b-1', HQ, NOW);
    expect(brand).toMatchObject({ showHistory: true, historyChangeable: true });
    expect(brand.hqSees).toContain(HISTORY);
    expect(brand.hqNeverSees).not.toContain(HISTORY);
  });

  it("another owner's business joins clipped at its join, with no choice", async () => {
    const w = world({ invite: outletInvite(), businesses: [{ id: 'b-1' }] });
    const consent = await w.svc.previewJoin(OWNER, CODE, NOW);
    expect(consent.historyChoice).toBe(false);
    await w.svc.acceptJoin(
      OWNER,
      { code: CODE, businessId: 'b-1', hqAccess: 'console' },
      {},
      NOW,
    );
    const row = w.businesses.get('b-1');
    expect(row.franchiseVisibleFrom).toEqual(row.franchiseJoinedAt);
    const brand = await w.svc.getOutletBrand('b-1', OWNER, NOW);
    expect(brand).toMatchObject({
      showHistory: false,
      historyChangeable: false,
    });
    expect(brand.hqNeverSees).toContain(HISTORY);
    expect(brand.hqSees).not.toContain(HISTORY);
  });

  it.each(['console', 'manager'] as const)(
    'the brand owner joining by code (%s) gets what the consent said: history off, theirs to turn on',
    async (hqAccess) => {
      const w = world({
        invite: outletInvite(),
        businesses: [{ id: 'b-1', ownerId: HQ, franchiseId: null }],
      });
      const consent = await w.svc.previewJoin(HQ, CODE, NOW);
      expect(consent.historyChoice).toBe(true);
      expect(consent.hqNeverSees).toContain(HISTORY);
      expect(consent.hqSees).not.toContain(HISTORY);
      await w.svc.acceptJoin(
        HQ,
        { code: CODE, businessId: 'b-1', hqAccess },
        {},
        NOW,
      );
      const row = w.businesses.get('b-1');
      expect(row.franchiseVisibleFrom).toEqual(row.franchiseJoinedAt);
      const brand = await w.svc.getOutletBrand('b-1', HQ, NOW);
      expect(brand).toMatchObject({
        showHistory: false,
        historyChangeable: true,
      });
      expect(brand.hqSees).not.toContain(HISTORY);
    },
  );

  it('the owner turns the history off and on, audited on both sides with the value read in the transaction', async () => {
    const w = world({ businesses: [ownMember()] });
    const off = await w.svc.setHistory('b-1', HQ, show(false), {});
    expect(off.showHistory).toBe(false);
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(NOW);
    expect(w.audits.at(-1)).toMatchObject({
      action: 'franchise.outlet_history_changed',
      details: { from: true, to: false },
    });
    expect(w.tenantAudits.at(-1)).toMatchObject({
      action: 'franchise.history_changed',
      businessId: 'b-1',
      details: { franchiseId: F, from: true, to: false },
    });
    const on = await w.svc.setHistory('b-1', HQ, show(true), {});
    expect(on.showHistory).toBe(true);
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(CREATED);
    // Same value again: nothing written, nothing audited.
    const audits = w.audits.length;
    await w.svc.setHistory('b-1', HQ, show(true), {});
    expect(w.audits.length).toBe(audits);
  });

  it('widening needs a two-step code when the owner has 2FA on; narrowing never does', async () => {
    const w = world({
      businesses: [ownMember({ franchiseVisibleFrom: NOW })],
      users: { [HQ]: { email: 'hq@example.in', twoFactorEnabled: true } },
    });
    expect(await code(w.svc.setHistory('b-1', HQ, show(true), {}))).toBe(
      'STEP_UP_REQUIRED',
    );
    w.twoFactor.verifyTOTP.mockRejectedValueOnce(new Error('bad'));
    expect(
      await code(w.svc.setHistory('b-1', HQ, show(true, '123456'), {})),
    ).toBe('STEP_UP_INVALID');
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(NOW);
    expect(w.audits).toHaveLength(0);
    await w.svc.setHistory('b-1', HQ, show(true, '654321'), {});
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(CREATED);
    const calls = w.twoFactor.verifyTOTP.mock.calls.length;
    await w.svc.setHistory('b-1', HQ, show(false), {});
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(NOW);
    expect(w.twoFactor.verifyTOTP.mock.calls.length).toBe(calls);
  });

  it('a closing business cannot change it', async () => {
    const w = world({
      businesses: [ownMember({ closingRequestedAt: NOW })],
    });
    expect(await code(w.svc.setHistory('b-1', HQ, show(false), {}))).toBe(
      'OUTLET_NOT_ELIGIBLE',
    );
    expect(w.audits).toHaveLength(0);
  });

  it("a franchisee owner can never open HQ's window before the join", async () => {
    const w = world({
      businesses: [
        {
          id: 'b-1',
          franchiseId: F,
          franchiseRelation: 'franchisee',
          hqAccess: 'console',
          franchiseJoinedAt: NOW,
          franchiseVisibleFrom: NOW,
        },
      ],
    });
    expect(await code(w.svc.setHistory('b-1', OWNER, show(true), {}))).toBe(
      'OUTLET_HISTORY_FIXED',
    );
    // HQ, not the outlet's owner, can't do it for them either.
    expect(await code(w.svc.setHistory('b-1', HQ, show(true), {}))).toBe(
      'OUTLET_OWNER_REQUIRED',
    );
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(NOW);
    expect(w.audits).toHaveLength(0);
  });

  it('an own business sold to someone else is clipped at its join again, in the same commit', async () => {
    const w = world({ businesses: [ownMember()], invite: transferInvite() });
    const consent = await w.svc.previewTransfer(NEWBIE, CODE, NOW);
    expect(consent.relationAfter).toBe('franchisee');
    expect(consent.hqNeverSees).toContain(HISTORY);
    expect(consent.hqSees).not.toContain('day_to_day');
    await w.svc.acceptTransfer(
      NEWBIE,
      { code: CODE, hqAccess: 'console' },
      {},
      NOW,
    );
    const row = w.businesses.get('b-1');
    expect(row.ownerId).toBe(NEWBIE);
    expect(row.franchiseVisibleFrom).toEqual(NOW);
    const brand = await w.svc.getOutletBrand('b-1', NEWBIE, NOW);
    expect(brand).toMatchObject({
      showHistory: false,
      historyChangeable: false,
    });
  });

  it('a business the brand owner buys is read only from the purchase, never the seller’s time', async () => {
    const w = world({
      businesses: [
        {
          id: 'b-1',
          ownerId: OWNER,
          franchiseId: F,
          franchiseRelation: 'franchisee',
          hqAccess: 'console',
          franchiseJoinedAt: NOW,
          franchiseVisibleFrom: NOW,
          businessKind: 'store',
        },
      ],
      invite: transferInvite({
        email: 'hq@example.in',
        invitedByUserId: OWNER,
      }),
    });
    const consent = await w.svc.previewTransfer(HQ, CODE, NOW);
    expect(consent.relationAfter).toBe('company');
    expect(consent.hqSees).toContain('day_to_day');
    expect(consent.hqNeverSees).toContain(HISTORY);
    await w.svc.acceptTransfer(HQ, { code: CODE }, {}, NOW);
    const row = w.businesses.get('b-1');
    expect(row.ownerSince).toBeInstanceOf(Date);
    expect(row.ownerSince.getTime()).toBeGreaterThan(NOW.getTime());
    expect(row.franchiseVisibleFrom).toEqual(row.ownerSince);
    const brand = await w.svc.getOutletBrand('b-1', HQ, NOW);
    expect(brand).toMatchObject({
      showHistory: false,
      historyChangeable: false,
    });
    // The tick box can't reach back to the seller's time.
    expect(await code(w.svc.setHistory('b-1', HQ, show(true), {}))).toBe(
      'OUTLET_HISTORY_FIXED',
    );
    // Leaving and coming back keeps the purchase as the floor.
    await w.svc.leave('b-1', HQ);
    await linkOwn(w, HQ);
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(
      row.ownerSince,
    );
  });

  it('bought before it joined: history from the purchase on the join and on the tick box, never from creation', async () => {
    const w = world({
      businesses: [
        { id: 'b-1', ownerId: HQ, franchiseId: null, ownerSince: BOUGHT },
      ],
    });
    await linkOwn(w, HQ);
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(BOUGHT);
    const brand = await w.svc.getOutletBrand('b-1', HQ, NOW);
    expect(brand).toMatchObject({ showHistory: true, historyChangeable: true });
    await w.svc.setHistory('b-1', HQ, show(false), {});
    const joined = w.businesses.get('b-1').franchiseJoinedAt;
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(joined);
    await w.svc.setHistory('b-1', HQ, show(true), {});
    expect(w.businesses.get('b-1').franchiseVisibleFrom).toEqual(BOUGHT);
  });

  it('leaving the brand clears the window with the other franchise columns', async () => {
    const w = world({ businesses: [ownMember()] });
    await w.svc.leave('b-1', HQ);
    expect(w.businesses.get('b-1')).toMatchObject({
      franchiseId: null,
      franchiseJoinedAt: null,
      franchiseVisibleFrom: null,
    });
  });
});

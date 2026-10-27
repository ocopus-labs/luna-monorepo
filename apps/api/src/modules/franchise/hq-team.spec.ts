import { visibleRoster } from './hq-members';
import { HqTeamService, factsOf, publishedOutletOf } from './hq-team.service';
import { hashJoinCode } from 'src/lib/franchise';

/**
 * RX-42 (franchise-plan §2.7, §4): the narrowed HQ roster, member invites
 * (shown once, accepted only by the named verified account) and the
 * allowlisted activity view.
 */

const F = 'f-1';
const FOUNDER = 'u-founder';

type Row = Parameters<typeof visibleRoster>[0][number];
const row = (
  userId: string,
  role: string,
  outlets: string[] = [],
  status = 'active',
): Row => ({
  userId,
  role,
  status,
  joinedAt: new Date(0),
  user: { name: userId.toUpperCase(), email: `${userId}@x.test`, image: null },
  outlets: outlets.map((businessId) => ({ businessId })),
});

const NAMES = new Map([
  ['b-1', 'Andheri'],
  ['b-2', 'Bandra'],
  ['b-3', 'Colaba'],
]);
const ROWS: Row[] = [
  row(FOUNDER, 'franchise_owner'),
  row('u-co', 'franchise_owner'),
  row('u-gone', 'franchise_owner', [], 'inactive'),
  row('u-am1', 'area_manager', ['b-1', 'b-2']),
  row('u-am2', 'area_manager', ['b-2', 'b-3']),
  row('u-am3', 'area_manager', ['b-3']),
  row('u-view', 'viewer'),
  row('u-legacy', 'manager'),
];

describe('RX-42 visibleRoster', () => {
  it('an owner sees everyone, inactive too, with every email and outlet', () => {
    const r = visibleRoster(ROWS, FOUNDER, FOUNDER, NAMES);
    expect(r).toHaveLength(ROWS.length);
    expect(r.every((m) => m.email?.endsWith('@x.test'))).toBe(true);
    expect(r.find((m) => m.userId === 'u-am2')?.outlets).toEqual([
      { businessId: 'b-2', name: 'Bandra' },
      { businessId: 'b-3', name: 'Colaba' },
    ]);
    expect(r.find((m) => m.userId === FOUNDER)).toMatchObject({
      founder: true,
      you: true,
    });
    expect(r.find((m) => m.userId === 'u-legacy')?.role).toBe('viewer');
  });

  it('an area manager sees itself, the active owners and area managers sharing an outlet; no one else’s email; outlets cut to its scope', () => {
    const r = visibleRoster(ROWS, 'u-am1', FOUNDER, NAMES);
    expect(r.map((m) => m.userId).sort()).toEqual(
      [FOUNDER, 'u-am1', 'u-am2', 'u-co'].sort(),
    );
    // Not the viewer, the legacy manager, the inactive owner or u-am3 (b-3 only).
    for (const m of r) {
      expect(m.email).toBe(m.userId === 'u-am1' ? 'u-am1@x.test' : null);
    }
    // u-am2 runs b-2 and b-3; u-am1 only learns about b-2.
    expect(r.find((m) => m.userId === 'u-am2')?.outlets).toEqual([
      { businessId: 'b-2', name: 'Bandra' },
    ]);
  });

  it('a viewer sees every active member, without emails but its own', () => {
    const r = visibleRoster(ROWS, 'u-view', FOUNDER, NAMES);
    expect(r.some((m) => m.userId === 'u-gone')).toBe(false);
    expect(r).toHaveLength(ROWS.length - 1);
    expect(r.filter((m) => m.email !== null).map((m) => m.userId)).toEqual([
      'u-view',
    ]);
  });

  it('an outlet that left the brand is never named', () => {
    const r = visibleRoster(ROWS, FOUNDER, FOUNDER, new Map([['b-1', 'A']]));
    expect(r.find((m) => m.userId === 'u-am2')?.outlets).toEqual([]);
  });

  it('a caller who is not an active member sees nothing', () => {
    expect(visibleRoster(ROWS, 'u-gone', FOUNDER, NAMES)).toEqual([]);
    expect(visibleRoster(ROWS, 'u-stranger', FOUNDER, NAMES)).toEqual([]);
  });
});

describe('RX-42 factsOf (activity allowlist)', () => {
  it('keeps enum-shaped allowlisted keys only', () => {
    expect(
      factsOf({
        role: 'area_manager',
        kind: 'member',
        outlets: ['b-1'],
        inviteId: 'inv-1',
        email: 'a@b.c',
        reason: 'Left because of the rent',
        status: 'inactive',
      }),
    ).toEqual({ role: 'area_manager', kind: 'member', status: 'inactive' });
    expect(factsOf(null)).toEqual({});
    expect(factsOf(['role'])).toEqual({});
  });
});

describe('QA HQ-4 publishedOutletOf (older publish rows)', () => {
  it('reads the one outlet a publish row published to, and nothing else', () => {
    expect(
      publishedOutletOf('franchise.brand_published', {
        published: ['b-1'],
        skipped: [],
      }),
    ).toBe('b-1');
    // Many outlets, none, or another action: no single outlet to name.
    expect(
      publishedOutletOf('franchise.brand_published', {
        published: ['b-1', 'b-2'],
      }),
    ).toBeNull();
    expect(
      publishedOutletOf('franchise.brand_published', { published: [] }),
    ).toBeNull();
    expect(
      publishedOutletOf('franchise.member_added', { published: ['b-1'] }),
    ).toBeNull();
    expect(
      publishedOutletOf('franchise.brand_published', { published: [7] }),
    ).toBeNull();
    expect(publishedOutletOf('franchise.brand_published', null)).toBeNull();
  });
});

// ── Service ─────────────────────────────────────────────────────────────

function makeTeam(opts: {
  /** The inviter's live row at accept (default: an active owner). */
  senderRole?: string | null;
  callerRole?: string;
  invite?: Record<string, unknown> | null;
  user?: { email: string; emailVerified: boolean };
  existingMember?: boolean;
}) {
  const created: any[] = [];
  const prisma: any = {
    franchiseInvite: {
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => opts.invite ?? null),
      create: jest.fn(async ({ data }: any) => {
        created.push(data);
        return { id: 'inv-1' };
      }),
      updateMany: jest.fn(async () => ({ count: 1 })),
    },
    franchise: {
      findUnique: jest.fn(async () => ({ ownerId: FOUNDER, name: 'Chai' })),
    },
    franchiseUser: {
      findUnique: jest.fn(async () =>
        opts.existingMember ? { id: 'fu' } : null,
      ),
      create: jest.fn(async () => ({ id: 'fu-new' })),
    },
    franchiseUserOutlet: { createMany: jest.fn(async () => ({ count: 1 })) },
    franchiseAuditLog: { create: jest.fn(async () => ({ id: 'fa' })) },
    business: { findMany: jest.fn(async () => [{ id: 'b-1', name: 'A' }]) },
    user: {
      findUnique: jest.fn(
        async () => opts.user ?? { email: 'n@x.test', emailVerified: true },
      ),
    },
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) =>
      strings.join('?').includes('FROM franchise_users')
        ? opts.senderRole === null
          ? []
          : [{ role: opts.senderRole ?? 'franchise_owner' }]
        : [{ id: 'b-1' }],
    ),
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  const franchises: any = {
    validateFranchiseAccess: jest.fn(async (_u: string, _f: string, roles) => {
      const role = opts.callerRole ?? 'franchise_owner';
      if (!roles.includes(role)) {
        throw Object.assign(new Error('role'), { status: 403 });
      }
      return role;
    }),
    assertHqWritable: jest.fn(async () => undefined),
    assertFoundingOwner: jest.fn(async (_f: string, userId: string) => {
      if (userId !== FOUNDER) {
        throw Object.assign(new Error('founder'), {
          status: 403,
          code: 'FOUNDING_OWNER_REQUIRED',
        });
      }
    }),
    lockOutletsInFranchise: jest.fn(async (_tx, _f, ids) => [...(ids ?? [])]),
  };
  const service = new HqTeamService(prisma, franchises);
  return { service, prisma, franchises, created };
}

const NOW = new Date('2026-10-26T10:00:00Z');
const LATER = new Date('2026-10-30T10:00:00Z');

describe('RX-42 member invites', () => {
  it('stores only the code hash and the lowercased address, returns the code once and the address masked', async () => {
    const { service, created, prisma } = makeTeam({});
    const out = await service.createInvite(
      F,
      FOUNDER,
      {
        email: ' Priya@Example.com ',
        role: 'area_manager',
        businessIds: ['b-1'],
      },
      NOW,
    );
    expect(out.code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(out.email).toBe('p•••@example.com');
    expect(created[0]).toMatchObject({
      kind: 'member',
      email: 'priya@example.com',
      role: 'area_manager',
      businessIds: ['b-1'],
    });
    expect(created[0].codeHash).toBe(
      hashJoinCode(out.code.replace('-', ''), 'member'),
    );
    expect(JSON.stringify(created[0])).not.toContain(out.code);
    // The audit row names no address.
    const audit = prisma.franchiseAuditLog.create.mock.calls[0][0].data;
    expect(JSON.stringify(audit)).not.toContain('priya');
  });

  it('only the founder invites an owner; a non-owner invites nobody', async () => {
    const co = makeTeam({});
    await expect(
      co.service.createInvite(
        F,
        'u-co',
        { email: 'x@x.test', role: 'franchise_owner' },
        NOW,
      ),
    ).rejects.toMatchObject({ code: 'FOUNDING_OWNER_REQUIRED' });
    const am = makeTeam({ callerRole: 'area_manager' });
    await expect(
      am.service.createInvite(
        F,
        'u-am',
        { email: 'x@x.test', role: 'viewer' },
        NOW,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(am.prisma.franchiseInvite.create).not.toHaveBeenCalled();
  });

  it('refuses a second open invite to the same address', async () => {
    const { service, prisma } = makeTeam({});
    prisma.franchiseInvite.findMany.mockResolvedValue([{ email: 'x@x.test' }]);
    await expect(
      service.createInvite(
        F,
        FOUNDER,
        { email: 'X@x.test', role: 'viewer' },
        NOW,
      ),
    ).rejects.toMatchObject({
      response: { code: 'FRANCHISE_INVITE_EXISTS' },
    });
  });

  it('lists invites with masked addresses only', async () => {
    const { service, prisma } = makeTeam({});
    prisma.franchiseInvite.findMany.mockResolvedValue([
      {
        id: 'inv-1',
        email: 'priya@example.com',
        role: 'area_manager',
        status: 'pending',
        businessIds: ['b-1', 'b-gone'],
        expiresAt: NOW,
        createdAt: NOW,
        acceptedAt: null,
      },
    ]);
    const [r] = await service.listInvites(F, FOUNDER, LATER);
    expect(r.email).toBe('p•••@example.com');
    expect(r.status).toBe('expired');
    expect(r.outlets).toEqual([{ businessId: 'b-1', name: 'A' }]);
  });

  const invite = (over: Record<string, unknown> = {}) => ({
    id: 'inv-1',
    kind: 'member',
    status: 'pending',
    attempts: 0,
    expiresAt: LATER,
    email: 'n@x.test',
    role: 'area_manager',
    businessIds: ['b-1', 'b-left'],
    franchiseId: F,
    invitedByUserId: FOUNDER,
    franchise: {
      name: 'Chai',
      logo: null,
      slug: 'chai',
      status: 'active',
      incomplete: false,
    },
    ...over,
  });

  it('accepting adds the member with the outlets still in the brand', async () => {
    const { service, prisma } = makeTeam({ invite: invite() });
    const out = await service.acceptInvite('u-new', 'abcd-efgh', NOW);
    expect(out).toEqual({ franchiseId: F, slug: 'chai', role: 'area_manager' });
    expect(prisma.franchiseUser.create.mock.calls[0][0].data).toMatchObject({
      userId: 'u-new',
      role: 'area_manager',
      permissions: [],
    });
    expect(prisma.franchiseUserOutlet.createMany.mock.calls[0][0].data).toEqual(
      [{ franchiseId: F, franchiseUserId: 'fu-new', businessId: 'b-1' }],
    );
  });

  it.each([
    ['another account', { invite: invite({ email: 'other@x.test' }) }],
    ['an expired invite', { invite: invite({ expiresAt: NOW }) }],
    ['a revoked invite', { invite: invite({ status: 'revoked' }) }],
    ['a join code', { invite: invite({ kind: 'outlet' }) }],
    [
      'a suspended brand',
      { invite: invite({ franchise: { status: 'suspended' } }) },
    ],
    ['an unknown code', { invite: null }],
  ])('one answer for %s', async (_label, o) => {
    const { service, prisma } = makeTeam(o);
    await expect(
      service.previewInvite('u-new', 'abcd-efgh', NOW),
    ).rejects.toMatchObject({ response: { code: 'FRANCHISE_INVITE_INVALID' } });
    expect(prisma.franchiseUser.create).not.toHaveBeenCalled();
  });

  it('a malformed code never reaches the database', async () => {
    const { service, prisma } = makeTeam({ invite: invite() });
    await expect(
      service.acceptInvite('u-new', 'nope', NOW),
    ).rejects.toMatchObject({ response: { code: 'FRANCHISE_INVITE_INVALID' } });
    expect(prisma.franchiseInvite.findUnique).not.toHaveBeenCalled();
  });

  it('an unverified address must verify first; an existing member is told so', async () => {
    const unverified = makeTeam({
      invite: invite(),
      user: { email: 'n@x.test', emailVerified: false },
    });
    await expect(
      unverified.service.acceptInvite('u-new', 'abcd-efgh', NOW),
    ).rejects.toMatchObject({
      response: { code: 'INVITATION_EMAIL_UNVERIFIED' },
    });
    const member = makeTeam({ invite: invite(), existingMember: true });
    await expect(
      member.service.acceptInvite('u-new', 'abcd-efgh', NOW),
    ).rejects.toMatchObject({ response: { code: 'FRANCHISE_ALREADY_MEMBER' } });
  });

  it('an owner invite dies when its sender no longer founds the brand', async () => {
    const { service, prisma } = makeTeam({
      invite: invite({ role: 'franchise_owner', invitedByUserId: 'u-co' }),
    });
    await expect(
      service.acceptInvite('u-new', 'abcd-efgh', NOW),
    ).rejects.toMatchObject({ response: { code: 'FRANCHISE_INVITE_INVALID' } });
    expect(prisma.franchiseUser.create).not.toHaveBeenCalled();
  });

  it('an invite dies with its sender: removed, suspended or no longer an owner', async () => {
    for (const senderRole of [null, 'viewer']) {
      const { service, prisma } = makeTeam({ invite: invite(), senderRole });
      await expect(
        service.acceptInvite('u-new', 'abcd-efgh', NOW),
      ).rejects.toMatchObject({
        response: { code: 'FRANCHISE_INVITE_INVALID' },
      });
      expect(prisma.franchiseUser.create).not.toHaveBeenCalled();
    }
  });

  it('a draft brand takes no members by invite', async () => {
    const { service } = makeTeam({
      invite: invite({
        franchise: {
          name: 'C',
          logo: null,
          slug: 'c',
          status: 'active',
          incomplete: true,
        },
      }),
    });
    await expect(
      service.previewInvite('u-new', 'abcd-efgh', NOW),
    ).rejects.toMatchObject({ response: { code: 'FRANCHISE_INVITE_INVALID' } });
  });

  it('two invites for one person accepted at once: the loser is told it is a member', async () => {
    const { service, prisma } = makeTeam({ invite: invite() });
    const { Prisma } = jest.requireActual('@prisma/client');
    prisma.franchiseUser.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', {
        code: 'P2002',
        clientVersion: 'x',
      }),
    );
    await expect(
      service.acceptInvite('u-new', 'abcd-efgh', NOW),
    ).rejects.toMatchObject({ response: { code: 'FRANCHISE_ALREADY_MEMBER' } });
  });
});

jest.mock('@thallesp/nestjs-better-auth', () => {
  const noop = () => () => undefined;
  return {
    AllowAnonymous: noop,
    OptionalAuth: noop,
    Session: noop,
    Roles: noop,
    Hook: noop,
    BeforeHook: noop,
    AfterHook: noop,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import { getRolePermissions } from 'src/lib/auth/roles.constants';
import { TeamInvitationService } from './team-invitation.service';
import { TeamService, type TeamActor } from './team.service';
import { TeamClockService } from './team-clock.service';

/**
 * Invitation lifecycle (BE-TEAM-06/-07/-01/-08; D3, D4): stored, hashed,
 * accepted by link for new and existing accounts alike, seat counted at
 * accept, expiry, resend and cancel.
 */

const OWNER: TeamActor = { userId: 'u-owner', role: 'restaurant_owner' };
const MANAGER: TeamActor = {
  userId: 'u-mgr',
  role: 'manager',
  permissions: getRolePermissions('manager'),
};
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const code = (c: string) => ({
  response: expect.objectContaining({ code: c }),
});
const DAY = 24 * 3600_000;

type Inv = Record<string, any>;

function setup(
  opts: { seat?: boolean; users?: Inv[]; members?: Inv[]; settings?: Inv } = {},
) {
  const invitations: Inv[] = [];
  const members: Inv[] = opts.members ?? [];
  const users: Inv[] = opts.users ?? [];
  const restaurant = {
    id: 'b-1',
    name: 'Acme <Cafe>',
    slug: 'acme',
    type: 'restaurant',
    status: 'active',
  };
  const matches = (row: Inv, where: Inv) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'NOT') return !matches(row, v);
      if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
      if (v && typeof v === 'object' && 'not' in v) return row[k] !== v.not;
      return row[k] === v;
    });
  const prisma: Record<string, any> = {
    teamInvitation: {
      findFirst: jest.fn(({ where }) =>
        Promise.resolve(invitations.find((r) => matches(r, where)) ?? null),
      ),
      findFirstOrThrow: jest.fn(({ where }) =>
        Promise.resolve(invitations.find((r) => matches(r, where))),
      ),
      findUnique: jest.fn(({ where }) => {
        const r = invitations.find((i) => i.tokenHash === where.tokenHash);
        return Promise.resolve(
          r
            ? { ...r, business: restaurant, invitedBy: { id: 'u-owner', name: 'Asha' } }
            : null,
        );
      }),
      findMany: jest.fn(() => Promise.resolve(invitations)),
      count: jest.fn(() => Promise.resolve(invitations.length)),
      create: jest.fn(({ data }) => {
        if (
          invitations.some(
            (r) =>
              r.status === 'pending' &&
              r.email === data.email &&
              r.businessId === data.businessId,
          )
        ) {
          return Promise.reject(
            new Prisma.PrismaClientKnownRequestError('dup', {
              code: 'P2002',
              clientVersion: 'x',
            }),
          );
        }
        const row = {
          id: `inv-${invitations.length + 1}`,
          status: 'pending',
          sentAt: new Date(),
          createdAt: new Date(),
          acceptedAt: null,
          acceptedByUserId: null,
          ...data,
        };
        invitations.push(row);
        return Promise.resolve(row);
      }),
      update: jest.fn(({ where, data }) => {
        const r = invitations.find((i) => i.id === where.id)!;
        Object.assign(r, data);
        return Promise.resolve(r);
      }),
      updateMany: jest.fn(({ where, data }) => {
        const rows = invitations.filter((r) => matches(r, where));
        rows.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: rows.length });
      }),
    },
    user: {
      findUnique: jest.fn(({ where }) =>
        Promise.resolve(
          users.find((u) =>
            where.email ? u.email === where.email : u.id === where.id,
          ) ?? null,
        ),
      ),
    },
    businessUser: {
      findFirst: jest.fn(({ where }) =>
        Promise.resolve(members.find((m) => matches(m, where)) ?? null),
      ),
      create: jest.fn(({ data }) => {
        const m = { id: 'bu-new', joinedAt: new Date(), ...data };
        members.push(m);
        return Promise.resolve({ id: m.id });
      }),
      count: jest.fn(({ where }) =>
        Promise.resolve(members.filter((m) => matches(m, where)).length),
      ),
      update: jest.fn(({ where, data }) => {
        const m = members.find((x) => x.id === where.id)!;
        Object.assign(m, data);
        return Promise.resolve(m);
      }),
    },
    business: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          name: 'Acme <Cafe>',
          franchiseId: null,
          settings: opts.settings ?? {},
        }),
      ),
      findMany: jest.fn().mockResolvedValue([]),
    },
    franchiseUser: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(prisma)),
  };
  const audit = { create: jest.fn().mockResolvedValue(undefined) };
  const cache = {
    get: jest.fn(),
    set: jest.fn(),
    del: jest.fn().mockResolvedValue(undefined),
  };
  const team = new TeamService(
    prisma as never,
    audit as never,
    new TeamClockService(prisma as never, audit as never),
    cache as never,
  );
  // findByIdOrFail after accept reads the member with its user.
  jest.spyOn(team, 'findByIdOrFail').mockImplementation(async (_b, id) => {
    const m = members.find((x) => x.id === id)!;
    return {
      ...m,
      user: { id: m.userId, name: 'Priya', email: 'priya@x.test', image: null },
    } as never;
  });
  const usage = {
    checkTeamMemberLimit: jest
      .fn()
      .mockResolvedValue(
        opts.seat === false
          ? { allowed: false, current: 5, limit: 5 }
          : { allowed: true, current: 1, limit: 5 },
      ),
  };
  const email = { send: jest.fn().mockResolvedValue(undefined) };
  const service = new TeamInvitationService(
    prisma as never,
    team,
    usage as never,
    email as never,
    audit as never,
    cache as never,
  );
  return { service, prisma, invitations, members, email, audit, usage };
}

/** The raw token is only in the email: pull it from the action URL. */
const tokenFrom = (email: { send: jest.Mock }, call = 0) =>
  /\/invite\/([A-Za-z0-9_-]+)/.exec(
    String(email.send.mock.calls[call][0].text),
  )![1];

describe('TeamInvitationService — create', () => {
  it('stores a hashed token, never the token, and emails a 7-day link', async () => {
    const { service, invitations, email } = setup();
    const inv = await service.create(
      'b-1',
      { email: 'priya@x.test', role: 'staff' },
      OWNER,
    );

    expect(inv).toMatchObject({
      email: 'priya@x.test',
      role: 'staff',
      status: 'pending',
    });
    const token = tokenFrom(email);
    expect(token.length).toBeGreaterThan(30);
    expect(invitations[0].tokenHash).toBe(sha(token));
    expect(JSON.stringify(invitations[0])).not.toContain(token);
    const ttl = invitations[0].expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(6.9 * DAY);
    expect(ttl).toBeLessThanOrEqual(7 * DAY);
  });

  it('existing accounts get the same link: nobody is added, and the reply is identical (D3)', async () => {
    const { service, prisma, email } = setup({
      users: [{ id: 'u-p', email: 'priya@x.test', emailVerified: true }],
    });
    const inv = await service.create(
      'b-1',
      { email: 'priya@x.test', role: 'staff' },
      OWNER,
    );
    expect(inv.status).toBe('pending');
    expect(prisma.businessUser.create).not.toHaveBeenCalled();
    expect(email.send.mock.calls[0][0].text).toContain('/invite/');
  });

  it('escapes the business name and message in the email', async () => {
    const { service, email } = setup();
    await service.create(
      'b-1',
      { email: 'p@x.test', role: 'staff', message: '<script>x</script>' },
      OWNER,
    );
    const sent = email.send.mock.calls[0][0];
    expect(sent.html).toContain('Acme &lt;Cafe&gt;');
    expect(sent.html).not.toContain('<script>');
    expect(sent.subject).toBe('Join Acme <Cafe>');
  });

  it('in the invitee’s own language, else the business default staff language (i18n PR 5)', async () => {
    const own = setup({
      users: [
        {
          id: 'u-p',
          email: 'priya@x.test',
          preferences: { language: 'hi-IN' },
        },
      ],
      settings: { language: 'mr' },
    });
    await own.service.create(
      'b-1',
      { email: 'priya@x.test', role: 'staff' },
      OWNER,
    );
    expect(own.email.send.mock.calls[0][0].html).toContain('<html lang="hi">');
    expect(own.email.send.mock.calls[0][0].subject).toBe(
      'Acme <Cafe> से जुड़ें',
    );

    const biz = setup({ settings: { language: 'mr' } });
    await biz.service.create(
      'b-1',
      { email: 'new@x.test', role: 'staff' },
      OWNER,
    );
    const sent = biz.email.send.mock.calls[0][0];
    expect(sent.text).toContain('स्टाफ म्हणून');
    expect(sent.html).toContain('<html lang="mr">');

    const none = setup();
    await none.service.create(
      'b-1',
      { email: 'n@x.test', role: 'staff' },
      OWNER,
    );
    expect(none.email.send.mock.calls[0][0].html).toContain('<html lang="en">');
  });

  it('managers may only invite staff (BE-TEAM-05)', async () => {
    const { service } = setup();
    await expect(
      service.create(
        'b-1',
        {
          email: 'a@x.test',
          role: 'accountant',
          customPermissions: ['operations:read'],
        },
        MANAGER,
      ),
    ).rejects.toMatchObject(code('TEAM_ROLE_ESCALATION'));
    await expect(
      service.create('b-1', { email: 'a@x.test', role: 'manager' }, MANAGER),
    ).rejects.toMatchObject(code('TEAM_ROLE_ESCALATION'));
  });

  it('refuses an email already on the team', async () => {
    const { service } = setup({
      users: [{ id: 'u-p', email: 'priya@x.test' }],
      members: [
        { id: 'bu-p', businessId: 'b-1', userId: 'u-p', status: 'active' },
      ],
    });
    await expect(
      service.create('b-1', { email: 'priya@x.test', role: 'staff' }, OWNER),
    ).rejects.toMatchObject(code('TEAM_ALREADY_MEMBER'));
  });

  it('refuses a second pending invitation, and replaces an expired one', async () => {
    const { service, invitations } = setup();
    await service.create('b-1', { email: 'p@x.test', role: 'staff' }, OWNER);
    await expect(
      service.create('b-1', { email: 'p@x.test', role: 'staff' }, OWNER),
    ).rejects.toMatchObject(code('TEAM_INVITATION_EXISTS'));

    invitations[0].expiresAt = new Date(Date.now() - 1000);
    await expect(
      service.create('b-1', { email: 'p@x.test', role: 'staff' }, OWNER),
    ).resolves.toMatchObject({ status: 'pending' });
    expect(invitations[0].status).toBe('expired');
  });

  it('refuses with PLAN_LIMIT_REACHED and the counts (BE-TEAM-01)', async () => {
    const { service } = setup({ seat: false });
    await expect(
      service.create('b-1', { email: 'p@x.test', role: 'staff' }, OWNER),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'PLAN_LIMIT_REACHED',
        details: expect.objectContaining({
          current: 5,
          limit: 5,
          metric: 'teamMembers',
        }),
      }),
    });
  });

  it('stores a custom set equal to the defaults as defaults', async () => {
    const { service, invitations } = setup();
    await service.create(
      'b-1',
      {
        email: 'p@x.test',
        role: 'staff',
        customPermissions: getRolePermissions('staff'),
      },
      OWNER,
    );
    expect(invitations[0].permissions).toEqual([]);
  });
});

describe('TeamInvitationService — accept', () => {
  async function invited(overrides: Parameters<typeof setup>[0] = {}) {
    const ctx = setup({
      users: [{ id: 'u-p', email: 'priya@x.test', emailVerified: true }],
      ...overrides,
    });
    await ctx.service.create(
      'b-1',
      { email: 'priya@x.test', role: 'staff' },
      OWNER,
    );
    return { ...ctx, token: tokenFrom(ctx.email) };
  }

  it('the verified invitee joins with the role; the seat is checked at accept', async () => {
    const { service, token, members, invitations, usage } = await invited();
    usage.checkTeamMemberLimit.mockClear();

    const res = await service.accept(token, 'u-p');

    expect(res.business).toEqual({
      id: 'b-1',
      name: 'Acme <Cafe>',
      slug: 'acme',
      type: 'restaurant',
    });
    expect(members[0]).toMatchObject({
      userId: 'u-p',
      role: 'staff',
      status: 'active',
    });
    expect(invitations[0]).toMatchObject({
      status: 'accepted',
      acceptedByUserId: 'u-p',
    });
    expect(usage.checkTeamMemberLimit).toHaveBeenCalled();
  });

  it('a different account cannot accept it', async () => {
    const { service, token } = await invited({
      users: [
        { id: 'u-p', email: 'priya@x.test', emailVerified: true },
        { id: 'u-z', email: 'zed@x.test', emailVerified: true },
      ],
    });
    await expect(service.accept(token, 'u-z')).rejects.toMatchObject(
      code('INVITATION_EMAIL_MISMATCH'),
    );
  });

  it('an unverified email cannot accept it', async () => {
    const { service, token } = await invited({
      users: [{ id: 'u-p', email: 'priya@x.test', emailVerified: false }],
    });
    await expect(service.accept(token, 'u-p')).rejects.toMatchObject(
      code('INVITATION_EMAIL_UNVERIFIED'),
    );
  });

  it('expired, cancelled and unknown links are refused', async () => {
    const { service, token, invitations } = await invited();
    invitations[0].expiresAt = new Date(Date.now() - 1);
    await expect(service.accept(token, 'u-p')).rejects.toMatchObject(
      code('INVITATION_EXPIRED'),
    );
    invitations[0].status = 'cancelled';
    await expect(service.accept(token, 'u-p')).rejects.toMatchObject(
      code('INVITATION_CANCELLED'),
    );
    await expect(service.accept('nope', 'u-p')).rejects.toMatchObject(
      code('INVITATION_NOT_FOUND'),
    );
  });

  it('a full plan refuses at accept, counting seats under a lock in the transaction', async () => {
    const { service, token, members, prisma } = await invited({
      members: Array.from({ length: 5 }, (_, i) => ({
        id: `bu-${i}`,
        businessId: 'b-1',
        userId: `u-${i}`,
        status: 'active',
      })),
    });
    await expect(service.accept(token, 'u-p')).rejects.toMatchObject(
      code('PLAN_LIMIT_REACHED'),
    );
    expect(members).toHaveLength(5);
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('a suspended business takes no new members', async () => {
    const { service, token, prisma } = await invited();
    const original = prisma.teamInvitation.findUnique.getMockImplementation();
    prisma.teamInvitation.findUnique.mockImplementation(async (args: never) => {
      const row = await original(args);
      return row
        ? { ...row, business: { ...row.business, status: 'suspended' } }
        : row;
    });
    await expect(service.accept(token, 'u-p')).rejects.toMatchObject(
      code('BUSINESS_SUSPENDED'),
    );
  });

  it('a removed member coming back reuses their row', async () => {
    const { service, token, prisma, members } = await invited({
      members: [
        { id: 'bu-old', businessId: 'b-1', userId: 'u-p', status: 'removed' },
      ],
    });
    await service.accept(token, 'u-p');
    expect(prisma.businessUser.create).not.toHaveBeenCalled();
    expect(members[0]).toMatchObject({
      id: 'bu-old',
      status: 'active',
      removedAt: null,
    });
  });

  it('opening an accepted link again lands the same person in the business', async () => {
    const { service, token } = await invited();
    await service.accept(token, 'u-p');
    jest.spyOn((service as any).team, 'findByUserId').mockResolvedValue({
      id: 'bu-new',
      userId: 'u-p',
      role: 'staff',
      status: 'active',
      permissions: [],
      joinedAt: new Date(),
      user: { id: 'u-p', name: 'Priya', email: 'priya@x.test', image: null },
    });
    await expect(service.accept(token, 'u-p')).resolves.toMatchObject({
      business: { slug: 'acme' },
    });
  });
});

describe('TeamInvitationService — resend, cancel, preview, list', () => {
  it('resend issues a new link and the old one stops working (D4)', async () => {
    const { service, email, invitations } = setup({
      users: [{ id: 'u-p', email: 'priya@x.test', emailVerified: true }],
    });
    await service.create(
      'b-1',
      { email: 'priya@x.test', role: 'staff' },
      OWNER,
    );
    const first = tokenFrom(email, 0);
    invitations[0].expiresAt = new Date(Date.now() - 1);

    await service.resend('b-1', 'inv-1', OWNER);
    const second = tokenFrom(email, 1);

    expect(second).not.toBe(first);
    await expect(service.preview(first)).rejects.toMatchObject(
      code('INVITATION_NOT_FOUND'),
    );
    await expect(service.preview(second)).resolves.toMatchObject({
      status: 'pending',
    });
  });

  it('cancel kills the link; cancelling twice is refused', async () => {
    const { service, email } = setup();
    await service.create('b-1', { email: 'p@x.test', role: 'staff' }, OWNER);
    await service.cancel('b-1', 'inv-1', OWNER);
    await expect(service.preview(tokenFrom(email))).resolves.toMatchObject({
      status: 'cancelled',
    });
    await expect(service.cancel('b-1', 'inv-1', OWNER)).rejects.toMatchObject(
      code('INVITATION_NOT_PENDING'),
    );
  });

  it('managers see and act on staff invitations only', async () => {
    const { service, prisma } = setup();
    await service.list('b-1', MANAGER);
    expect(prisma.teamInvitation.findMany.mock.calls[0][0].where).toMatchObject(
      {
        businessId: 'b-1',
        role: 'staff',
      },
    );
    await service.list('b-1', OWNER);
    expect(
      prisma.teamInvitation.findMany.mock.calls[1][0].where.role,
    ).toBeUndefined();
  });

  it('a pending preview shows the invited email and inviter', async () => {
    const { service, email } = setup();
    await service.create('b-1', { email: 'p@x.test', role: 'staff' }, OWNER);
    await expect(service.preview(tokenFrom(email))).resolves.toMatchObject({
      status: 'pending',
      email: 'p@x.test',
      inviterName: 'Asha',
    });
  });

  it('the preview is flagged expired after 7 days and hides the email', async () => {
    const { service, email, invitations } = setup();
    await service.create('b-1', { email: 'p@x.test', role: 'staff' }, OWNER);
    invitations[0].expiresAt = new Date(Date.now() - 1);
    const preview = await service.preview(tokenFrom(email));
    // Past pending, the link shows the outcome, not who was invited.
    expect(preview).toMatchObject({
      status: 'expired',
      roleLabel: 'Staff',
      business: { name: 'Acme <Cafe>' },
      inviterName: null,
    });
    expect(preview.email).toBeUndefined();
  });
});

describe('TeamInvitationService — my invitations (CQ-22, V-25)', () => {
  async function invited(verified = true) {
    const ctx = setup({
      users: [{ id: 'u-p', email: 'priya@x.test', emailVerified: verified }],
    });
    await ctx.service.create(
      'b-1',
      { email: 'priya@x.test', role: 'staff' },
      OWNER,
    );
    // The by-id read carries the business, as the real include does.
    const plain = ctx.prisma.teamInvitation.findFirst.getMockImplementation()!;
    ctx.prisma.teamInvitation.findFirst.mockImplementation(
      async (args: any) => {
        const r = await plain(args);
        return r && args.include
          ? {
              ...r,
              business: {
                id: 'b-1',
                name: 'Acme <Cafe>',
                slug: 'acme',
                type: 'restaurant',
                status: 'active',
                logo: null,
              },
              invitedBy: null,
            }
          : r;
      },
    );
    ctx.prisma.teamInvitation.findMany.mockImplementation(async () =>
      ctx.invitations.map((r) => ({
        ...r,
        business: { name: 'Acme <Cafe>', type: 'restaurant', logo: null },
        invitedBy: { name: 'Asha' },
      })),
    );
    return ctx;
  }

  it('lists open invitations for the verified email only, by that email', async () => {
    const { service, prisma } = await invited();
    const list = await service.listMine('u-p');
    expect(list).toEqual([
      expect.objectContaining({
        role: 'staff',
        inviterName: 'Asha',
        business: { name: 'Acme <Cafe>', type: 'restaurant', logo: null },
      }),
    ]);
    const where = prisma.teamInvitation.findMany.mock.calls.at(-1)[0].where;
    expect(where).toMatchObject({
      email: 'priya@x.test',
      status: 'pending',
      business: { status: 'active' },
    });
    expect(where.expiresAt.gt).toBeInstanceOf(Date);
    expect(JSON.stringify(list)).not.toMatch(/token/i);
  });

  it('an unverified email sees none', async () => {
    const { service, prisma } = await invited(false);
    prisma.teamInvitation.findMany.mockClear();
    expect(await service.listMine('u-p')).toEqual([]);
    expect(prisma.teamInvitation.findMany).not.toHaveBeenCalled();
  });

  it('accepts by id for the invited account, the same as the link', async () => {
    const { service, invitations, members } = await invited();
    const res = await service.acceptMine(invitations[0].id, 'u-p');
    expect(res.business.slug).toBe('acme');
    expect(members[0]).toMatchObject({
      userId: 'u-p',
      role: 'staff',
      status: 'active',
    });
    expect(invitations[0]).toMatchObject({
      status: 'accepted',
      acceptedByUserId: 'u-p',
    });
  });

  it("someone else's invitation id is a 404", async () => {
    const ctx = await invited();
    ctx.prisma.user.findUnique.mockResolvedValueOnce({ email: 'other@x.test' });
    await expect(
      ctx.service.acceptMine(ctx.invitations[0].id, 'u-z'),
    ).rejects.toMatchObject({ status: 404 });
    expect(ctx.invitations[0].status).toBe('pending');
  });
});

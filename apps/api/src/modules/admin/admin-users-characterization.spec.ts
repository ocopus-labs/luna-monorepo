import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { LIVE_STATUSES } from 'src/lib/billing';
import {
  type Row,
  CTX,
  HOUR,
  at,
  makeService,
  dataOf,
  expectHttp,
  platformRow,
  userBusinessesKey,
  delOrder,
  quietLogs,
  BIZ_REF,
  livePlan,
} from './admin-characterization.harness-spec';

/** CH-4a characterisation (see admin-characterization.harness-spec.ts). */

quietLogs();

const userDetail = (over: Row = {}) => ({
  id: 'u-1',
  email: 'ravi@example.test',
  accounts: [{ providerId: 'credential' }, { providerId: 'google' }],
  sessions: [{ createdAt: at(-HOUR) }],
  businessUsers: [{ role: 'manager', status: 'active', business: BIZ_REF }],
  ownedRestaurants: [
    { id: 'b-1', name: 'Cafe' },
    { id: 'b-2', name: 'Bar' },
  ],
  ...over,
});

const FREE_BILLING = {
  plan: 'Free',
  slug: 'free',
  status: 'active',
  source: 'free',
};

async function loadUser(user: Row, plans: Row[] = [], paying = 0) {
  const h = makeService();
  h.prisma.user.findUnique.mockResolvedValue(user);
  h.prisma.subscription.findMany.mockResolvedValue(plans);
  h.prisma.subscription.count.mockResolvedValue(paying);
  const result = (await h.svc.getUserDetails('u-1')) as Row;
  return { h, result };
}

describe('getUserDetails', () => {
  it('returns null for a missing user', async () => {
    await expect(makeService().svc.getUserDetails('u-x')).resolves.toBeNull();
  });

  it('derives auth methods and last login, hiding accounts and sessions', async () => {
    const { result } = await loadUser(userDetail());
    expect(result).toMatchObject({
      authMethods: ['credential', 'google'],
      lastLogin: at(-HOUR),
      accounts: undefined,
      sessions: undefined,
    });
  });

  it('memberships carry business and the deprecated restaurant alias', async () => {
    const { result } = await loadUser(userDetail());
    expect(result.businessUsers).toEqual([
      {
        role: 'manager',
        status: 'active',
        business: BIZ_REF,
        restaurant: BIZ_REF,
      },
    ]);
  });

  it('owned businesses get the live plan, else Free; paid count from the gateway', async () => {
    const { h, result } = await loadUser(
      userDetail(),
      [livePlan('b-1', { cancelAtPeriodEnd: true })],
      1,
    );
    expect(result.ownedRestaurants).toEqual([
      {
        id: 'b-1',
        name: 'Cafe',
        billing: {
          plan: 'Pro',
          slug: 'pro',
          status: 'cancel_scheduled',
          source: 'razorpay',
        },
      },
      { id: 'b-2', name: 'Bar', billing: FREE_BILLING },
    ]);
    expect(result.paidSubscriptions).toBe(1);
    expect(h.prisma.subscription.count).toHaveBeenCalledWith({
      where: {
        billingUserId: 'u-1',
        source: { in: ['dodo', 'razorpay'] },
        status: { in: [...LIVE_STATUSES] },
      },
    });
  });

  it('reads live plans for the owned businesses only', async () => {
    const { h } = await loadUser(userDetail());
    expect(h.prisma.subscription.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          businessId: { in: ['b-1', 'b-2'] },
          status: { in: [...LIVE_STATUSES] },
        },
      }),
    );
  });

  it('no sessions → null lastLogin; no owned businesses → no plan query', async () => {
    const { h, result } = await loadUser(
      userDetail({ sessions: [], ownedRestaurants: [] }),
    );
    expect(result.lastLogin).toBeNull();
    expect(result.ownedRestaurants).toEqual([]);
    expect(h.prisma.subscription.findMany).not.toHaveBeenCalled();
  });

  it('a live plan without a scheduled cancel shows its own status', async () => {
    const { result } = await loadUser(userDetail(), [
      livePlan('b-2', { status: 'past_due', source: 'dodo' }),
    ]);
    expect(result.ownedRestaurants).toContainEqual({
      id: 'b-2',
      name: 'Bar',
      billing: { plan: 'Pro', slug: 'pro', status: 'past_due', source: 'dodo' },
    });
  });
});

// ── 6. updateUserProfile ─────────────────────────────────────────────────

const SELECTED_USER = {
  id: 'u-1',
  name: 'R',
  email: 'new@example.test',
  emailVerified: false,
};

function profileService(sessions = 2) {
  const h = makeService();
  h.prisma.user.findUnique.mockResolvedValue({
    id: 'u-1',
    email: 'Ravi@Example.test',
  });
  h.tx.user.update.mockResolvedValue(SELECTED_USER);
  h.tx.session.deleteMany.mockResolvedValue({ count: sessions });
  return h;
}

describe('updateUserProfile', () => {
  it('throws NotFound for a missing user', async () => {
    const h = makeService();
    await expectHttp(
      h.svc.updateUserProfile('u-1', { name: 'x' }, CTX),
      NotFoundException,
      { message: 'User not found' },
    );
  });

  it('refuses an email another account uses (EMAIL_TAKEN), case-insensitively', async () => {
    const h = profileService();
    h.prisma.user.findFirst.mockResolvedValue({ id: 'u-2' });
    await expectHttp(
      h.svc.updateUserProfile('u-1', { email: '  New@Example.TEST ' }, CTX),
      ConflictException,
      {
        code: 'EMAIL_TAKEN',
        message: 'Another account already uses that email.',
      },
    );
    expect(h.prisma.user.findFirst).toHaveBeenCalledWith({
      where: {
        email: { equals: 'new@example.test', mode: 'insensitive' },
        id: { not: 'u-1' },
      },
      select: { id: true },
    });
    expect(h.prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing given', {}],
    ['only the same email in another case', { email: 'RAVI@example.test' }],
  ])('refuses an edit with %s', async (_label, dto) => {
    const h = profileService();
    await expectHttp(
      h.svc.updateUserProfile('u-1', dto, CTX),
      BadRequestException,
      { message: 'No fields to update' },
    );
    expect(h.prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it('the same email in another case is not a change', async () => {
    const h = profileService();
    await h.svc.updateUserProfile(
      'u-1',
      { name: 'R', email: 'RAVI@example.test' },
      CTX,
    );
    expect(dataOf(h.tx.user.update)).toEqual({ name: 'R' });
    expect(h.tx.session.deleteMany).not.toHaveBeenCalled();
    expect(h.tx.platformAuditLog.create).toHaveBeenCalledWith(
      platformRow({
        action: 'admin.user.update_profile',
        targetType: 'user',
        targetId: 'u-1',
        after: {
          updatedFields: ['name'],
          emailVerificationReset: false,
          sessionsRevoked: 0,
        },
      }),
    );
  });

  it('an email change resets verification and revokes sessions in the transaction', async () => {
    const h = profileService(2);
    const result = await h.svc.updateUserProfile(
      'u-1',
      { email: ' New@Example.test' },
      CTX,
    );
    expect(result).toEqual(SELECTED_USER);
    expect(h.tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' },
      data: { email: 'new@example.test', emailVerified: false },
      select: { id: true, name: true, email: true, emailVerified: true },
    });
    expect(h.tx.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'u-1' },
    });
    expect(dataOf(h.tx.platformAuditLog.create).after).toEqual({
      updatedFields: ['email'],
      emailVerificationReset: true,
      sessionsRevoked: 2,
    });
  });

  it.each([
    [2, true],
    [0, false],
  ])(
    'with %i sessions revoked, user access invalidated: %s',
    async (sessions, invalidated) => {
      const h = profileService(sessions);
      await h.svc.updateUserProfile('u-1', { email: 'new@example.test' }, CTX);
      expect(delOrder(h, userBusinessesKey) > 0).toBe(invalidated);
    },
  );
});

// ── Plans: shared fixtures ───────────────────────────────────────────────

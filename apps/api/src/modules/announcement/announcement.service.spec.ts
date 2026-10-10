/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/require-await -- hand-built Prisma mocks are untyped */
/**
 * Announcement targeting (BE-PA-33, platform-admin brief §11): roles come
 * from business memberships and plans from each business's live row, never
 * from the global platform role or a caller-supplied plan.
 */
import {
  AnnouncementService,
  announcementMatches,
  targetPlanSlugs,
  type AnnouncementAudience,
} from './announcement.service';

const who = (
  roles: string[],
  plans: string[],
  platformRole: string | null = 'user',
): AnnouncementAudience => ({
  platformRole,
  roles: new Set(roles),
  planSlugs: new Set(plans),
});
const a = (target: string, targetMeta: unknown = null) => ({
  target,
  targetMeta: targetMeta as never,
});

describe('announcementMatches', () => {
  it('business_owners = owns any business, whatever the platform role says', () => {
    // A platform `user` who owns a business: the old check (global role) missed them.
    expect(
      announcementMatches(
        a('business_owners'),
        who(['restaurant_owner'], ['pro']),
      ),
    ).toBe(true);
    expect(
      announcementMatches(a('business_owners'), who(['franchise_owner'], [])),
    ).toBe(true);
    expect(
      announcementMatches(
        a('business_owners'),
        who(['manager', 'staff'], ['pro']),
      ),
    ).toBe(false);
    expect(announcementMatches(a('business_owners'), who([], []))).toBe(false);
  });

  it('staff = manager, staff or accountant of any business', () => {
    expect(announcementMatches(a('staff'), who(['accountant'], ['free']))).toBe(
      true,
    );
    expect(announcementMatches(a('staff'), who(['manager'], ['free']))).toBe(
      true,
    );
    expect(
      announcementMatches(a('staff'), who(['restaurant_owner'], ['free'])),
    ).toBe(false);
  });

  it('specific_plan matches the live plan of any business they belong to', () => {
    const t = a('specific_plan', { planSlugs: ['enterprise', 'pro'] });
    expect(announcementMatches(t, who(['staff'], ['free', 'pro']))).toBe(true);
    expect(announcementMatches(t, who(['restaurant_owner'], ['free']))).toBe(
      false,
    );
    // The legacy single-slug shape still reads.
    expect(
      announcementMatches(
        a('specific_plan', { planSlug: 'pro' }),
        who(['staff'], ['pro']),
      ),
    ).toBe(true);
    expect(
      announcementMatches(a('specific_plan', null), who(['staff'], ['pro'])),
    ).toBe(false);
  });

  it('all reaches everyone; an unknown target reaches nobody; super admins see everything', () => {
    expect(announcementMatches(a('all'), who([], []))).toBe(true);
    expect(
      announcementMatches(a('vip'), who(['restaurant_owner'], ['pro'])),
    ).toBe(false);
    expect(announcementMatches(a('staff'), who([], [], 'super_admin'))).toBe(
      true,
    );
  });

  it('reads plan slugs from either meta shape', () => {
    expect(targetPlanSlugs({ planSlugs: ['a', 'b'], planSlug: 'c' })).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(targetPlanSlugs(['x'] as never)).toEqual([]);
  });
});

describe('AnnouncementService', () => {
  function make() {
    const prisma = {
      businessUser: {
        findMany: jest.fn().mockResolvedValue([
          { role: 'restaurant_owner', restaurantId: 'b1' },
          { role: 'staff', restaurantId: 'b2' },
        ]),
      },
      subscription: {
        // b2 has no live row: it's on Free.
        findMany: jest
          .fn()
          .mockResolvedValue([{ restaurantId: 'b1', plan: { slug: 'pro' } }]),
      },
      subscriptionPlan: { findMany: jest.fn() },
      announcement: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'all', target: 'all', targetMeta: null },
          { id: 'owners', target: 'business_owners', targetMeta: null },
          {
            id: 'free',
            target: 'specific_plan',
            targetMeta: { planSlugs: ['free'] },
          },
          {
            id: 'ent',
            target: 'specific_plan',
            targetMeta: { planSlugs: ['enterprise'] },
          },
        ]),
        create: jest.fn(
          async ({ data }: { data: Record<string, unknown> }) => ({
            id: 'n1',
            ...data,
          }),
        ),
      },
      $transaction: jest.fn(),
      platformAuditLog: { create: jest.fn() },
    };
    prisma.$transaction.mockImplementation(
      async (fn: (t: unknown) => unknown) => fn(prisma),
    );
    return { prisma, svc: new AnnouncementService(prisma as never) };
  }

  it('derives the audience from active memberships and live plans', async () => {
    const { svc, prisma } = make();
    const out = await svc.getActiveForUser('u1', 'user');
    expect(out.map((x) => x.id)).toEqual(['all', 'owners', 'free']);
    expect(prisma.businessUser.findMany).toHaveBeenCalledWith({
      where: { userId: 'u1', status: 'active' },
      select: { role: true, restaurantId: true },
    });
  });

  it('plan targeting needs plans that exist, and audits the create', async () => {
    const { svc, prisma } = make();
    const actor = { adminId: 'admin-1', ipAddress: '1.2.3.4' };
    await expect(
      svc.create(
        {
          title: 't',
          content: 'c',
          target: 'specific_plan',
          targetMeta: { planSlugs: [] },
        },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { code: 'ANNOUNCEMENT_TARGET_INVALID' },
    });
    prisma.subscriptionPlan.findMany.mockResolvedValueOnce([{ slug: 'pro' }]);
    await expect(
      svc.create(
        {
          title: 't',
          content: 'c',
          target: 'specific_plan',
          targetMeta: { planSlugs: ['pro', 'nope'] },
        },
        actor,
      ),
    ).rejects.toMatchObject({
      response: { code: 'ANNOUNCEMENT_TARGET_INVALID' },
    });

    await svc.create(
      { title: 'Hi', content: 'Body', target: 'business_owners' },
      actor,
    );
    expect(prisma.announcement.create.mock.calls[0][0].data).toMatchObject({
      target: 'business_owners',
      type: 'info',
      createdBy: 'admin-1',
    });
    expect(prisma.platformAuditLog.create.mock.calls[0][0].data).toMatchObject({
      actorUserId: 'admin-1',
      action: 'admin.announcement.create',
      targetType: 'announcement',
    });
  });

  it('refuses an end before the start', async () => {
    const { svc } = make();
    await expect(
      svc.create(
        {
          title: 't',
          content: 'c',
          publishAt: '2026-10-10T10:00:00Z',
          expiresAt: '2026-10-10T09:00:00Z',
        },
        { adminId: 'a' },
      ),
    ).rejects.toBeDefined();
  });
});

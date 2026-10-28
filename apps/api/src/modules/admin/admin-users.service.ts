import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { invalidateUserAccess } from 'src/lib/common';
import {
  GATEWAY_BILLED_WHERE,
  LIVE_STATUSES,
  transferBusinessOwnership,
} from 'src/lib/billing';
import {
  column,
  flag,
  istDateRange,
  nullsLast,
  offsetPage,
  offsetResult,
  searchText,
  snapshotAt,
  sortOrderBy,
  type OffsetResult,
} from 'src/lib/admin-list';
import {
  BulkUserAction,
  type BulkUserActionDto,
} from './dto/bulk-user-action.dto';
import type { AdminUpdateUserProfileDto } from './dto/admin-update.dto';
import type { AdminUserListQueryDto } from './dto/admin-list-queries.dto';
import { anonymiseUserInTx, assertUserDeletable } from './admin-user-deletion';
import {
  LOOKS_LIKE_ID,
  adminAudit,
  freePlan,
  livePlansFor,
  type AdminContext,
  type AdminDeps,
  type UserId,
  type BusinessId,
} from './admin-shared';

/** pa04 filters. */
export type UserListFilters = Omit<
  AdminUserListQueryDto,
  'page' | 'limit' | 'asOf' | 'sortBy' | 'sortOrder'
>;

/** Sort allowlist → Prisma `orderBy` (the DTO rejects anything else). */
const USER_SORT = {
  createdAt: column('createdAt'),
  updatedAt: column('updatedAt'),
  name: nullsLast('name'),
  email: column('email'),
} as const;

const USER_DETAIL_SELECT = {
  id: true,
  name: true,
  email: true,
  emailVerified: true,
  image: true,
  role: true,
  banned: true,
  banReason: true,
  banExpires: true,
  twoFactorEnabled: true,
  deletionRequestedAt: true,
  anonymizedAt: true,
  deletionFailedAt: true,
  deletionFailure: true,
  createdAt: true,
  updatedAt: true,
  accounts: { select: { providerId: true } },
  businessUsers: {
    select: {
      role: true,
      status: true,
      business: {
        select: {
          id: true,
          name: true,
          slug: true,
          type: true,
          status: true,
        },
      },
    },
    take: 100,
  },
  ownedRestaurants: {
    select: {
      id: true,
      name: true,
      logo: true,
      slug: true,
      type: true,
      status: true,
      createdAt: true,
    },
    take: 100,
  },
  sessions: {
    orderBy: { createdAt: 'desc' as const },
    take: 1,
    select: { createdAt: true },
  },
  _count: {
    select: {
      orders: true,
      sessions: true,
      businessUsers: true,
      ownedRestaurants: true,
    },
  },
} satisfies Prisma.UserSelect;

type UserDetailRow = Prisma.UserGetPayload<{
  select: typeof USER_DETAIL_SELECT;
}>;

/**
 * A nullable boolean column as a filter: "yes" is `true`, "no" is false or
 * unset (SQL `<> true` alone would drop the NULL rows).
 */
function nullableFlagWhere(
  key: 'banned' | 'twoFactorEnabled',
  value: boolean | undefined,
): Prisma.UserWhereInput[] {
  if (value === true) return [{ [key]: true }];
  if (value === false) return [{ OR: [{ [key]: false }, { [key]: null }] }];
  return [];
}

function userSearchWhere(search: string | undefined): Prisma.UserWhereInput[] {
  if (!search) return [];
  return [
    {
      OR: [
        { name: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        ...(LOOKS_LIKE_ID.test(search) ? [{ id: search }] : []),
      ],
    },
  ];
}

/** Platform role filter: `user` is anyone not a super admin, incl. unset. */
function userRoleWhere(role: string | undefined): Prisma.UserWhereInput[] {
  if (role === 'super_admin') return [{ role: 'super_admin' }];
  if (role === 'user') {
    return [{ OR: [{ role: { not: 'super_admin' } }, { role: null }] }];
  }
  return [];
}

function optionalWhere<T>(
  value: T | undefined | null,
  where: (v: T) => Prisma.UserWhereInput,
): Prisma.UserWhereInput[] {
  return value === undefined || value === null ? [] : [where(value)];
}

/**
 * pa04 filters: role, banned, 2FA, verified, signed up in an IST range,
 * search. `banned`, `twoFactorEnabled` and `role` are nullable: "not" means
 * false or unset (SQL `<> true` alone would drop the NULL rows).
 */
export function userWhere(filters: UserListFilters): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [
    ...nullableFlagWhere('banned', flag(filters.banned)),
    ...nullableFlagWhere('twoFactorEnabled', flag(filters.twoFactor)),
    ...optionalWhere(flag(filters.emailVerified), (v) => ({
      emailVerified: v,
    })),
    ...optionalWhere(istDateRange(filters.from, filters.to), (v) => ({
      createdAt: v,
    })),
    ...userSearchWhere(searchText(filters.search)),
    ...userRoleWhere(filters.role),
  ];
  return and.length ? { AND: and } : {};
}

function userDetail(
  user: UserDetailRow,
  plans: Map<string, ReturnType<typeof freePlan>>,
  paying: number,
) {
  return {
    ...user,
    accounts: undefined,
    sessions: undefined,
    authMethods: user.accounts.map((a) => a.providerId),
    lastLogin: user.sessions[0]?.createdAt || null,
    // `business`, plus the deprecated wire name `restaurant` until FND-3
    // (AdminUserMembershipDto)
    businessUsers: user.businessUsers.map(({ business, ...m }) => ({
      ...m,
      business,
      restaurant: business,
    })),
    ownedRestaurants: user.ownedRestaurants.map((b) => ({
      ...b,
      billing: plans.get(b.id) ?? freePlan(),
    })),
    paidSubscriptions: paying,
  };
}

/** A ban can't land on a super admin or on the admin themself. */
function assertBannable(
  user: { role: string | null },
  userId: UserId,
  ctx: AdminContext,
) {
  if (user.role === 'super_admin') {
    throw new ForbiddenException('Cannot ban a super admin account');
  }
  if (userId === ctx.adminId) {
    throw new BadRequestException('You cannot ban yourself');
  }
}

/** A new email is a change only if it differs from the stored one. */
function changedEmail(
  dto: AdminUpdateUserProfileDto,
  existingEmail: string,
): string | undefined {
  const email = dto.email?.trim().toLowerCase();
  return email && email !== existingEmail.toLowerCase() ? email : undefined;
}

/** Platform users: list, detail, profile, role, ban, delete and transfer. */
export class AdminUsersService {
  constructor(private readonly deps: AdminDeps) {}

  private get prisma() {
    return this.deps.prisma;
  }

  /** pa04: newest first by default; same paging contract as pa02. */
  async listAllUsers(
    q: AdminUserListQueryDto = {},
  ): Promise<OffsetResult<any>> {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);
    const where: Prisma.UserWhereInput = {
      AND: [userWhere(q), { createdAt: { lte: asOf } }],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      USER_SORT,
      'createdAt',
    ) as Prisma.UserOrderByWithRelationInput[];

    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy,
        select: {
          id: true,
          name: true,
          email: true,
          emailVerified: true,
          image: true,
          role: true,
          banned: true,
          twoFactorEnabled: true,
          createdAt: true,
          updatedAt: true,
          _count: {
            select: {
              businessUsers: true,
              ownedRestaurants: true,
              orders: true,
            },
          },
        },
      }),
      this.prisma.user.count({ where }),
    ]);

    return offsetResult(data, total, p, asOf);
  }

  async getUserDetails(id: UserId): Promise<any> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: USER_DETAIL_SELECT,
    });

    if (!user) return null;

    const [plans, paying] = await Promise.all([
      livePlansFor(
        this.prisma,
        user.ownedRestaurants.map((b) => b.id),
      ),
      this.prisma.subscription.count({
        where: {
          billingUserId: id,
          source: GATEWAY_BILLED_WHERE,
          status: { in: [...LIVE_STATUSES] },
        },
      }),
    ]);

    return userDetail(user, plans, paying);
  }

  /** `EMAIL_TAKEN` when another account already has the address. */
  private async assertEmailFree(email: string, userId: UserId) {
    const taken = await this.prisma.user.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        id: { not: userId },
      },
      select: { id: true },
    });
    if (taken) {
      throw new ConflictException({
        code: 'EMAIL_TAKEN',
        message: 'Another account already uses that email.',
      });
    }
  }

  /**
   * The columns a profile edit writes. A new email must be free and resets
   * verification; nothing to change is refused.
   */
  private async profileChanges(
    userId: UserId,
    dto: AdminUpdateUserProfileDto,
    existingEmail: string,
  ) {
    const data: Prisma.UserUpdateInput = {};
    if (dto.name !== undefined) data.name = dto.name;
    const email = changedEmail(dto, existingEmail);
    if (email) {
      await this.assertEmailFree(email, userId);
      data.email = email;
      data.emailVerified = false;
    }
    const fields = Object.keys(data).filter((k) => k !== 'emailVerified');
    if (fields.length === 0) {
      throw new BadRequestException('No fields to update');
    }
    return { data, emailChanged: !!email, fields };
  }

  /**
   * Admin edit of a user's name or email (BE-PA-22). A new email resets
   * verification, must be free (`EMAIL_TAKEN`), and revokes the user's
   * sessions so the old address can't keep acting. Returns only the edited
   * fields, never the full user row.
   */
  async updateUserProfile(
    userId: UserId,
    dto: AdminUpdateUserProfileDto,
    ctx: AdminContext,
  ): Promise<{
    id: string;
    name: string | null;
    email: string;
    emailVerified: boolean;
  }> {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!existing) throw new NotFoundException('User not found');

    const { data, emailChanged, fields } = await this.profileChanges(
      userId,
      dto,
      existing.email,
    );

    const { user, revoked } = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: userId },
        data,
        select: { id: true, name: true, email: true, emailVerified: true },
      });
      const revoked = emailChanged
        ? (await tx.session.deleteMany({ where: { userId } })).count
        : 0;
      await adminAudit(tx, ctx, {
        action: 'admin.user.update_profile',
        targetType: 'user',
        targetId: userId,
        after: {
          updatedFields: fields,
          emailVerificationReset: emailChanged,
          sessionsRevoked: revoked,
        },
      });
      return { user, revoked };
    });
    if (revoked > 0) {
      await invalidateUserAccess(this.deps.cacheManager, this.prisma, userId);
    }

    this.deps.logger.log(
      `Admin ${ctx.adminId} updated profile for user ${userId}: ${fields.join(', ')}`,
    );
    return user;
  }

  /** `LAST_SUPER_ADMIN` when a demotion would leave no super admin. */
  private async assertNotLastSuperAdmin(
    tx: Prisma.TransactionClient,
    previousRole: string | null,
    role: string,
  ) {
    if (previousRole !== 'super_admin' || role === 'super_admin') return;
    const admins = await tx.user.count({ where: { role: 'super_admin' } });
    if (admins <= 1) {
      throw new ConflictException({
        code: 'LAST_SUPER_ADMIN',
        message: "The last super admin can't be demoted.",
      });
    }
  }

  /**
   * Platform role: exactly `user` or `super_admin` (BE-PA-03, BE-37). An
   * admin can't change their own role (`ROLE_CHANGE_SELF`) or demote the last
   * super admin (`LAST_SUPER_ADMIN`); the target's sessions are revoked in
   * the same transaction so the new role applies at once.
   * Granting super_admin needs step-up (checked by the controller, §8).
   */
  async updateUserGlobalRole(
    userId: UserId,
    role: 'user' | 'super_admin',
    ctx: AdminContext,
    reason?: string,
  ): Promise<{ id: string; role: string | null }> {
    if (userId === ctx.adminId) {
      throw new BadRequestException({
        code: 'ROLE_CHANGE_SELF',
        message: "You can't change your own platform role.",
      });
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const previous = await tx.user.findUnique({
        where: { id: userId },
        select: { role: true },
      });
      if (!previous) throw new NotFoundException('User not found');
      await this.assertNotLastSuperAdmin(tx, previous.role, role);
      const user = await tx.user.update({
        where: { id: userId },
        data: { role },
        select: { id: true, role: true },
      });
      const sessions = await tx.session.deleteMany({ where: { userId } });
      await adminAudit(tx, ctx, {
        action: 'admin.user.update_role',
        targetType: 'user',
        targetId: userId,
        reason: reason ?? null,
        before: { role: previous.role ?? null },
        after: { role, sessionsRevoked: sessions.count },
      });
      return { user, previousRole: previous.role };
    });

    await invalidateUserAccess(this.deps.cacheManager, this.prisma, userId);
    this.deps.logger.log(
      `Admin ${ctx.adminId} updated user ${userId} role: ${result.previousRole} → ${role} [ip=${ctx.ipAddress}]`,
    );

    return result.user;
  }

  async bulkUserAction(
    dto: BulkUserActionDto,
    ctx: AdminContext,
  ): Promise<{
    processed: number;
    failed: number;
    failures: Array<{ id: string; reason: string }>;
  }> {
    let processed = 0;
    const failures: Array<{ id: string; reason: string }> = [];

    // Per user through the same path as the single-user routes (each its own
    // transaction with its audit row), so one failure never aborts the rest.
    for (const userId of dto.ids) {
      try {
        await this.bulkUserStep(dto, userId, ctx);
        processed++;
      } catch (error) {
        failures.push({
          id: userId,
          reason: error instanceof Error ? error.message : String(error),
        });
        this.deps.logger.warn(
          `Bulk user action failed for user ${userId}: ${error}`,
        );
      }
    }

    this.deps.logger.log(
      `Admin ${ctx.adminId} performed bulk ${dto.action} on ${processed} users (${failures.length} failed) [ip=${ctx.ipAddress}]`,
    );

    return { processed, failed: failures.length, failures };
  }

  private bulkUserStep(
    dto: BulkUserActionDto,
    userId: UserId,
    ctx: AdminContext,
  ): Promise<unknown> {
    return dto.action === BulkUserAction.BAN
      ? this.adminBanUser(userId, { reason: dto.reason }, ctx)
      : this.adminUnbanUser(userId, ctx);
  }

  /**
   * Platform ban (H1). Sets `User.banned` with reason and optional expiry (the
   * Better Auth admin plugin lifts a ban whose `banExpires` has passed), deletes
   * every session so the ban bites immediately rather than at the next sign-in,
   * and drops the user's cached business access. Membership rows are left
   * alone: the membership resolver refuses banned users, and an unban then
   * restores exactly the access they had.
   *
   * Recorded as one platform audit row in the same transaction (BE-PA-01);
   * it used to be copied onto each of the user's businesses only.
   */
  async adminBanUser(
    userId: UserId,
    dto: { reason?: string; expiresIn?: number },
    ctx: AdminContext,
  ): Promise<{ message: string; sessionsRevoked: number }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, banned: true },
    });
    if (!user) throw new NotFoundException('User not found');
    assertBannable(user, userId, ctx);

    const banExpires = dto.expiresIn
      ? new Date(Date.now() + dto.expiresIn * 1000)
      : null;

    const sessions = await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          banned: true,
          banReason: dto.reason || null,
          banExpires,
        },
      });
      const deleted = await tx.session.deleteMany({ where: { userId } });
      // Their devices stop getting business alerts at once (the push fan-out
      // also refuses banned users); an unbanned user's apps register again.
      await tx.pushSubscription.deleteMany({ where: { userId } });
      await adminAudit(tx, ctx, {
        action: 'admin.user.ban',
        targetType: 'user',
        targetId: userId,
        reason: dto.reason ?? null,
        before: { banned: !!user.banned },
        after: {
          banned: true,
          banExpires: banExpires?.toISOString() ?? null,
          sessionsRevoked: deleted.count,
        },
      });
      return deleted;
    });

    await invalidateUserAccess(this.deps.cacheManager, this.prisma, userId);

    this.deps.logger.log(
      `Admin ${ctx.adminId} banned user ${userId} (expires ${banExpires?.toISOString() ?? 'never'}, ${sessions.count} sessions revoked)`,
    );
    return {
      message: 'User banned successfully',
      sessionsRevoked: sessions.count,
    };
  }

  /**
   * Lift a platform ban. Clears `User.banned` only — membership status is never
   * touched (the legacy unban reactivated every membership, including ones an
   * owner had deliberately suspended).
   */
  async adminUnbanUser(
    userId: UserId,
    ctx: AdminContext,
  ): Promise<{ message: string }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, banned: true },
    });
    if (!user) throw new NotFoundException('User not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: { banned: false, banReason: null, banExpires: null },
      });
      await adminAudit(tx, ctx, {
        action: 'admin.user.unban',
        targetType: 'user',
        targetId: userId,
        before: { banned: !!user.banned },
        after: { banned: false },
      });
    });

    await invalidateUserAccess(this.deps.cacheManager, this.prisma, userId);

    this.deps.logger.log(`Admin ${ctx.adminId} unbanned user ${userId}`);
    return { message: 'User unbanned successfully' };
  }

  /**
   * Delete a user (BE-PA-24). Refused (`USER_DELETE_BLOCKED`) while they own
   * a business or pay for a live Dodo plan: transfer the businesses and
   * cancel the plans first, so nobody keeps being charged and no business
   * loses its owner. Otherwise the account is **anonymised**, not
   * hard-deleted: sign-in, sessions, 2FA and memberships go, the row stays
   * as an id with a placeholder email, so orders, audit rows and billing
   * history that point at it stay intact.
   */
  async adminDeleteUser(userId: UserId, ctx: AdminContext): Promise<void> {
    const user = await assertUserDeletable(this.prisma, userId);

    // Dropped first, while the memberships that say which entries exist are
    // still there to be read. The sessions go in the same transaction, so no
    // request can refill the cache afterwards.
    await invalidateUserAccess(this.deps.cacheManager, this.prisma, userId);

    await this.prisma.$transaction(async (tx) => {
      await anonymiseUserInTx(tx, userId);
      // The audit row carries the id only: the email and name are gone.
      await adminAudit(tx, ctx, {
        action: 'admin.user.delete',
        targetType: 'user',
        targetId: userId,
        before: { role: user.role ?? null },
        after: { anonymised: true },
      });
    });
  }

  /**
   * Move a business to a new owner. The new owner must exist and not be
   * banned (`NEW_OWNER_INVALID`, BE-PA-25). After commit the billing follows
   * the §3.6 rule (`handleOwnershipTransfer`: a trial ends; the old payer's
   * Dodo subscription is set to cancel at period end).
   */
  async adminTransferOwnership(
    businessId: BusinessId,
    newOwnerId: UserId,
    ctx: AdminContext,
    reason: string,
  ): Promise<any> {
    const { prisma, gateway, cacheManager, events, logger } = this.deps;
    // RX-35: the one implementation shared with the self-serve franchise
    // transfer (validation, §3.6 billing, membership rewrite, caches).
    await transferBusinessOwnership(
      {
        prisma,
        gateway,
        cache: cacheManager,
        events,
        subscriptions: this.deps.subscriptionService,
        logger,
      },
      {
        businessId,
        newOwnerId,
        previousOwner: 'manager',
        tenantAudit: {
          userId: ctx.adminId,
          action: 'admin.transfer_ownership',
          ipAddress: ctx.ipAddress || null,
          userAgent: ctx.userAgent || null,
        },
        inTx: async (tx, { previousOwnerId, oldPayerCancelScheduled }) => {
          await adminAudit(tx, ctx, {
            action: 'admin.business.transfer_ownership',
            targetType: 'business',
            targetId: businessId,
            businessId,
            reason: reason ?? null,
            before: { ownerId: previousOwnerId },
            after: { ownerId: newOwnerId, oldPayerCancelScheduled },
          });
        },
      },
    );
    // §3.6: the new owner is asked to choose a plan before a paid plan the
    // previous owner pays for ends (templated notice, MAIL_DELIVERY aware).
    await this.deps.notices
      .notifyNewOwner(businessId, newOwnerId)
      .catch((err) =>
        logger.warn(
          `Ownership transfer of ${businessId}: new-owner notice failed: ${err instanceof Error ? err.message : err}`,
        ),
      );
    return { message: 'Ownership transferred successfully' };
  }
}

import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { emitMemberChanged } from 'src/lib/events/member.events';
import { Cache } from 'cache-manager';
import type { Prisma } from '@prisma/client';
import {
  canAssignRole,
  manageRefusal,
  TEAM_MEMBER_REMOVED,
  type TeamChange,
  type TeamRefusal,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  UpdateTeamMemberDto,
  UpdateMemberRoleDto,
  UpdateMemberPermissionsDto,
  type TeamMemberDto,
  type TeamStatsDto,
} from './dto';
import {
  TeamMember,
  TeamMemberStatus,
  TEAM_MEMBER_STATUSES,
  ASSIGNABLE_ROLES,
} from './interfaces';
import {
  USER_ROLES,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  getRolePermissions,
  getRoleDisplayName,
  getEffectivePermissions,
  getRoleRank,
  isOwnerRole,
  OWNER_ROLES,
  UserRole,
} from 'src/lib/auth/roles.constants';
import { getResourceLabel } from 'src/lib/auth/business-adapter';
// Direct imports, not the `src/lib/common` barrel (ESM-only Better Auth
// decorators; see team-clock.service.ts).
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import type { AuditContext } from 'src/lib/common/services/audit-log.service';
import { franchiseRoleForBusiness } from 'src/lib/common/utils/business-membership.util';
import { invalidateMemberAccess } from 'src/lib/common/utils/access-cache.util';
import {
  dateOnlyKeyInTz,
  formatDateOnlyInTz,
} from 'src/lib/common/utils/date.util';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import { TeamClockService } from './team-clock.service';

/**
 * Who is making a team change: their user id plus the membership
 * BusinessAccessGuard resolved for them (`@CurrentBusinessUser()`). Every rule
 * below is decided from this — the role and the *effective* permissions of the
 * caller — rather than from the route's `@BusinessRoles` alone (IDT-02).
 */
export interface TeamActor {
  userId: string;
  role: string;
  permissions?: readonly string[];
  /** The caller's membership id here (absent for franchise-fallback access). */
  businessUserId?: string;
}

/** Who is reading: decides which colleague fields they get (D8, BE-TEAM-29). */
export interface TeamViewer {
  userId: string;
  role: string;
}

const MANAGER_RANK = getRoleRank(USER_ROLES.MANAGER);

/** Managers and above see colleagues' emails and permission lists. */
export const seesTeamPii = (role: string) => getRoleRank(role) >= MANAGER_RANK;

const MEMBER_INCLUDE = {
  user: { select: { id: true, name: true, email: true, image: true } },
} as const;

type MemberRow = Prisma.BusinessUserGetPayload<{
  include: typeof MEMBER_INCLUDE;
}>;

/** The bodies `manageRefusal` maps to (codes literal, for the registry check). */
const REFUSALS: Record<TeamRefusal, { code: TeamRefusal; message: string }> = {
  TEAM_SELF_EDIT: {
    code: 'TEAM_SELF_EDIT',
    message: 'You cannot change your own role, status or permissions.',
  },
  TEAM_TARGET_SENIOR: {
    code: 'TEAM_TARGET_SENIOR',
    message: 'You cannot modify a member with a more senior role.',
  },
  TEAM_OWNER_REQUIRED: {
    code: 'TEAM_OWNER_REQUIRED',
    message: 'Only a business owner can change a manager or another owner.',
  },
  TEAM_OWNER_FIXED: {
    code: 'TEAM_OWNER_FIXED',
    message:
      'An owner holds every permission; change their role to narrow their access.',
  },
};

/**
 * Team members (PRD 11 §5.1–5.4, team-brief §5): the list, a member, role and
 * permission changes, suspend / reactivate, remove and leave.
 *
 * The who-may-do-what rules are `manageRefusal` / `canAssignRole` from
 * `@ocopus/domain`, which the web app uses to offer the same actions.
 * Removal is soft (BE-TEAM-11): the row becomes `removed`, keeps past rota,
 * leave and clock history, its open clock shift closes, future shifts and
 * pending leave are cancelled and its approval PIN is deleted.
 */
@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);

  constructor(
    private prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly clock: TeamClockService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    @Optional() private readonly events?: EventEmitter2,
  ) {}

  // ==================== AUTHORIZATION RULES (IDT-02) ====================

  /**
   * May `actor` make `change` to `target`? Ranks the target by the higher of
   * their direct role and their franchise role here (H2).
   */
  private async assertCanManage(
    restaurantId: string,
    actor: TeamActor,
    target: TeamMember,
    change: TeamChange,
  ): Promise<void> {
    const franchiseRole = await franchiseRoleForBusiness(
      this.prisma,
      target.userId,
      restaurantId,
    );
    const refusal = manageRefusal(
      actor,
      { userId: target.userId, role: target.role, franchiseRole },
      change,
    );
    if (refusal) {
      throw new ForbiddenException(REFUSALS[refusal]);
    }
  }

  /** Owners assign any assignable role; managers only `staff` (BE-TEAM-05). */
  assertCanAssignRole(actor: TeamActor, role: string): void {
    if (!canAssignRole(actor.role, role)) {
      throw new ForbiddenException({
        code: 'TEAM_ROLE_ESCALATION',
        message: `You cannot assign the ${getRoleDisplayName(role as UserRole) || role} role.`,
      });
    }
  }

  /**
   * A caller can only grant permissions they hold themselves — measured by
   * their effective permissions (role defaults minus anything revoked from
   * them), not by their role's defaults.
   */
  assertCanGrant(actor: TeamActor, permissions: readonly string[]): void {
    const held = new Set(
      getEffectivePermissions(actor.role, actor.permissions),
    );
    const exceeding = [...new Set(permissions)].filter((p) => !held.has(p));
    if (exceeding.length > 0) {
      throw new ForbiddenException({
        code: 'TEAM_PERMISSION_ESCALATION',
        message: `You cannot grant permissions you do not hold: ${exceeding.join(', ')}`,
        permissions: exceeding,
        details: { permissions: exceeding },
      });
    }
  }

  /**
   * Refuses to add someone whose franchise access here already outranks the
   * role being assigned (H2).
   */
  async assertFranchiseDoesNotOutrank(
    restaurantId: string,
    userId: string,
    role: string,
  ): Promise<void> {
    const franchiseRole = await franchiseRoleForBusiness(
      this.prisma,
      userId,
      restaurantId,
    );
    if (franchiseRole && getRoleRank(franchiseRole) > getRoleRank(role)) {
      throw new ForbiddenException({
        code: 'TEAM_FRANCHISE_OUTRANKS',
        message:
          'This person already has a higher franchise role here; they don’t need a separate role.',
      });
    }
  }

  /** The last *active* owner can't be demoted, suspended, removed or leave. */
  private async assertNotLastActiveOwner(
    restaurantId: string,
    target: TeamMember,
    action: string,
  ): Promise<void> {
    if (!isOwnerRole(target.role) || target.status !== 'active') return;
    const activeOwners = await this.prisma.businessUser.count({
      where: {
        restaurantId,
        role: { in: [...OWNER_ROLES] },
        status: TEAM_MEMBER_STATUSES.ACTIVE,
      },
    });
    if (activeOwners <= 1) {
      throw new ForbiddenException({
        code: 'LAST_OWNER',
        message: `Cannot ${action} the only active business owner. Add another owner first.`,
      });
    }
  }

  /**
   * Pending invitations a member sent stop when they lose the standing that
   * let them send it (suspended, removed, left, or a role change): an
   * invitation must not outlive the inviter's right to grant that role.
   */
  private async cancelInvitationsSentBy(
    tx: Prisma.TransactionClient,
    restaurantId: string,
    userId: string,
  ): Promise<number> {
    const res = await tx.teamInvitation.updateMany({
      where: { restaurantId, invitedByUserId: userId, status: 'pending' },
      data: { status: 'cancelled', cancelledAt: new Date() },
    });
    return res.count;
  }

  /** Drop the target's cached access so the change applies on their next request. */
  /**
   * After any membership change: drop the cached access and tell the
   * member's devices (BE-READ-05 `member:changed`), so their saved copy of
   * this business is wiped now rather than on their next 403.
   */
  private async invalidateMember(
    restaurantId: string,
    userId: string,
    lostAccess = false,
  ): Promise<void> {
    await invalidateMemberAccess(
      this.cacheManager,
      this.prisma,
      userId,
      restaurantId,
    );
    emitMemberChanged(this.events, userId, restaurantId, lostAccess);
  }

  // ==================== READS ====================

  private toMember(m: MemberRow): TeamMember {
    return {
      id: m.id,
      userId: m.userId,
      restaurantId: m.restaurantId,
      role: m.role,
      status: m.status,
      permissions: m.permissions,
      joinedAt: m.joinedAt,
      user: m.user,
    };
  }

  /**
   * A member as `viewer` may see them: STAFF and ACCOUNTANT get name, photo,
   * role and status only, except on their own row (D8, BE-TEAM-29).
   */
  present(member: TeamMember, viewer: TeamViewer): TeamMemberDto {
    const full = seesTeamPii(viewer.role) || viewer.userId === member.userId;
    return {
      id: member.id,
      userId: member.userId,
      role: member.role,
      status: member.status,
      joinedAt: member.joinedAt,
      ...(full ? { permissions: member.permissions } : {}),
      user: {
        id: member.user.id,
        name: member.user.name,
        ...(full ? { email: member.user.email } : {}),
        image: member.user.image,
      },
    };
  }

  /**
   * The team (BE-TEAM-04): optional status and a case-insensitive search on
   * name — and email, for callers who may see emails. Removed members are
   * never listed.
   */
  async findAll(
    restaurantId: string,
    options: {
      status?: TeamMemberStatus;
      q?: string;
      limit?: number;
      offset?: number;
      /** Match `q` on email too: only for callers who may see emails. */
      includeEmailSearch?: boolean;
    } = {},
  ): Promise<{ members: TeamMember[]; total: number }> {
    const q = options.q?.trim();
    const searchEmail = options.includeEmailSearch === true;
    const where: Prisma.BusinessUserWhereInput = {
      restaurantId,
      status: options.status ?? { not: TEAM_MEMBER_REMOVED },
      ...(q
        ? {
            user: {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                ...(searchEmail
                  ? [{ email: { contains: q, mode: 'insensitive' as const } }]
                  : []),
              ],
            },
          }
        : {}),
    };
    const [members, total] = await this.prisma.$transaction([
      this.prisma.businessUser.findMany({
        where,
        include: MEMBER_INCLUDE,
        orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
        ...(options.limit !== undefined && { take: options.limit }),
        ...(options.offset !== undefined && { skip: options.offset }),
      }),
      this.prisma.businessUser.count({ where }),
    ]);

    return { members: members.map((m) => this.toMember(m)), total };
  }

  async findById(restaurantId: string, id: string): Promise<TeamMember | null> {
    const member = await this.prisma.businessUser.findFirst({
      where: { id, restaurantId },
      include: MEMBER_INCLUDE,
    });
    return member ? this.toMember(member) : null;
  }

  /** A member, or 404. Removed members read as not found. */
  async findByIdOrFail(restaurantId: string, id: string): Promise<TeamMember> {
    const member = await this.findById(restaurantId, id);
    if (!member || member.status === TEAM_MEMBER_REMOVED) {
      throw new NotFoundException(`Team member with ID ${id} not found`);
    }
    return member;
  }

  async findByUserId(
    restaurantId: string,
    userId: string,
  ): Promise<TeamMember | null> {
    const member = await this.prisma.businessUser.findFirst({
      where: { restaurantId, userId },
      include: MEMBER_INCLUDE,
    });
    return member ? this.toMember(member) : null;
  }

  /** `GET team/:id`: the member, plus their PIN state for managers and owners. */
  async getMemberView(
    restaurantId: string,
    id: string,
    viewer: TeamViewer,
  ): Promise<TeamMemberDto> {
    const member = await this.findByIdOrFail(restaurantId, id);
    const view = this.present(member, viewer);
    if (seesTeamPii(viewer.role)) {
      const pin = await this.prisma.managerPin.findFirst({
        where: { restaurantId, businessUserId: member.id },
        select: { updatedAt: true, lockedUntil: true },
      });
      view.pin = {
        set: !!pin,
        setAt: pin?.updatedAt ?? null,
        locked: !!pin?.lockedUntil && pin.lockedUntil > new Date(),
      };
    }
    return view;
  }

  // ==================== CHANGES ====================

  /** Before / after of the fields a change touched, for the audit row (BE-TEAM-27). */
  private diff(
    before: TeamMember,
    after: { role: string; status: string; permissions: string[] },
  ) {
    const fields = (['role', 'status', 'permissions'] as const).filter(
      (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
    );
    return {
      before: Object.fromEntries(fields.map((k) => [k, before[k]])),
      after: Object.fromEntries(fields.map((k) => [k, after[k]])),
    };
  }

  /** `PATCH team/:id` — the manager path (staff and accountant rows only). */
  async update(
    restaurantId: string,
    id: string,
    dto: UpdateTeamMemberDto,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<TeamMember> {
    const existing = await this.findByIdOrFail(restaurantId, id);
    for (const change of ['role', 'status', 'permissions'] as const) {
      if (dto[change] !== undefined) {
        await this.assertCanManage(restaurantId, actor, existing, change);
      }
    }

    const updateData: Prisma.BusinessUserUpdateInput = {};
    if (dto.role) {
      if (!ASSIGNABLE_ROLES.includes(dto.role)) {
        throw new BadRequestException(`Invalid role: ${dto.role}`);
      }
      this.assertCanAssignRole(actor, dto.role);
      if (dto.role !== existing.role) {
        await this.assertNotLastActiveOwner(restaurantId, existing, 'demote');
      }
      updateData.role = dto.role;
      // OFF-07: offline replay reads this to judge a manager's approval.
      if (dto.role !== existing.role) {
        updateData.roleChangedAt = new Date();
        updateData.previousRole = existing.role;
      }
      // A new role starts from its defaults unless a set came with it.
      if (!dto.permissions) {
        updateData.permissions = getRolePermissions(dto.role);
      }
    }

    if (dto.status) {
      if (dto.status !== TEAM_MEMBER_STATUSES.ACTIVE) {
        await this.assertNotLastActiveOwner(restaurantId, existing, 'suspend');
      }
      updateData.status = dto.status;
    }

    if (dto.permissions) {
      // [] would mean "role defaults", re-granting what is being removed.
      if (dto.permissions.length === 0) {
        throw new BadRequestException(
          'To remove all access, suspend the member instead.',
        );
      }
      updateData.permissions = dto.permissions;
    }

    const role = (dto.role ?? existing.role) as UserRole;
    if (updateData.permissions !== undefined) {
      const granted = updateData.permissions as string[];
      this.assertCanGrant(
        actor,
        granted.length ? granted : getRolePermissions(role),
      );
    }

    const suspending =
      dto.status !== undefined &&
      dto.status !== TEAM_MEMBER_STATUSES.ACTIVE &&
      existing.status === TEAM_MEMBER_STATUSES.ACTIVE;

    const member = await this.prisma.$transaction(async (tx) => {
      const row = await tx.businessUser.update({
        where: { id },
        data: updateData,
        include: MEMBER_INCLUDE,
      });
      if (suspending || (dto.role && dto.role !== existing.role)) {
        await this.cancelInvitationsSentBy(tx, restaurantId, existing.userId);
      }
      if (suspending) {
        await this.clock.closeOpenFor(
          tx,
          restaurantId,
          existing.userId,
          'suspended',
        );
      }
      return row;
    });

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'UPDATE_MEMBER',
      'team',
      id,
      this.diff(existing, member),
      context,
    );
    await this.invalidateMember(restaurantId, existing.userId, suspending);
    return this.toMember(member);
  }

  /** `PATCH team/:id/role` — owners. The new role starts from its defaults. */
  async updateRole(
    restaurantId: string,
    id: string,
    dto: UpdateMemberRoleDto,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<TeamMember> {
    const existing = await this.findByIdOrFail(restaurantId, id);
    await this.assertCanManage(restaurantId, actor, existing, 'role');

    if (!ASSIGNABLE_ROLES.includes(dto.role)) {
      throw new BadRequestException(`Invalid role: ${dto.role}`);
    }
    this.assertCanAssignRole(actor, dto.role);
    // Every assignable role is below owner, so any change here demotes an owner.
    await this.assertNotLastActiveOwner(restaurantId, existing, 'demote');
    this.assertCanGrant(actor, getRolePermissions(dto.role));

    const member = await this.prisma.$transaction(async (tx) => {
      const row = await tx.businessUser.update({
        where: { id },
        data: {
          role: dto.role,
          permissions: getRolePermissions(dto.role),
          ...(dto.role !== existing.role && {
            roleChangedAt: new Date(),
            previousRole: existing.role,
          }),
        },
        include: MEMBER_INCLUDE,
      });
      if (dto.role !== existing.role) {
        await this.cancelInvitationsSentBy(tx, restaurantId, existing.userId);
      }
      return row;
    });

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'UPDATE_ROLE',
      'team',
      id,
      this.diff(existing, member),
      context,
    );
    await this.invalidateMember(restaurantId, existing.userId);
    return this.toMember(member);
  }

  /** `PATCH team/:id/permissions` — owners. Never `[]`; reset is explicit. */
  async updatePermissions(
    restaurantId: string,
    id: string,
    dto: UpdateMemberPermissionsDto,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<TeamMember> {
    const existing = await this.findByIdOrFail(restaurantId, id);
    await this.assertCanManage(restaurantId, actor, existing, 'permissions');

    // `[]` is the stored form of "role defaults"; it is only ever written by
    // an explicit reset, and the caller must hold those defaults to grant them.
    const reset = dto.resetToRoleDefaults === true;
    const permissions = reset ? [] : (dto.permissions ?? []);
    if (!reset && permissions.length === 0) {
      throw new BadRequestException(
        'To remove all access, suspend the member instead.',
      );
    }
    this.assertCanGrant(
      actor,
      reset ? getRolePermissions(existing.role as UserRole) : permissions,
    );

    const member = await this.prisma.businessUser.update({
      where: { id },
      data: { permissions },
      include: MEMBER_INCLUDE,
    });

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'UPDATE_PERMISSIONS',
      'team',
      id,
      { ...this.diff(existing, member), resetToRoleDefaults: reset },
      context,
    );
    await this.invalidateMember(restaurantId, existing.userId);
    return this.toMember(member);
  }

  /**
   * Suspend: no sign-in to this business, the approval PIN stops working
   * (approvals need an active member), and an open clock shift closes now.
   */
  async suspend(
    restaurantId: string,
    id: string,
    actor: TeamActor,
    reason?: string,
    context?: AuditContext,
  ): Promise<TeamMember> {
    const existing = await this.findByIdOrFail(restaurantId, id);
    await this.assertCanManage(restaurantId, actor, existing, 'status');
    await this.assertNotLastActiveOwner(restaurantId, existing, 'suspend');

    if (existing.status === TEAM_MEMBER_STATUSES.SUSPENDED) {
      throw new BadRequestException('Member is already suspended');
    }

    const { member, closedShiftId } = await this.prisma.$transaction(
      async (tx) => {
        const row = await tx.businessUser.update({
          where: { id },
          // OFF-03a: offline replay accepts their commands captured before now.
          data: {
            status: TEAM_MEMBER_STATUSES.SUSPENDED,
            deactivatedAt: new Date(),
          },
          include: MEMBER_INCLUDE,
        });
        const closed = await this.clock.closeOpenFor(
          tx,
          restaurantId,
          existing.userId,
          'suspended',
        );
        await this.cancelInvitationsSentBy(tx, restaurantId, existing.userId);
        return { member: row, closedShiftId: closed };
      },
    );

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'SUSPEND_MEMBER',
      'team',
      id,
      {
        ...this.diff(existing, member),
        hasReason: !!reason?.trim(),
        closedClockShiftId: closedShiftId,
      },
      context,
    );
    await this.invalidateMember(restaurantId, existing.userId, true);
    return this.toMember(member);
  }

  async reactivate(
    restaurantId: string,
    id: string,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<TeamMember> {
    const existing = await this.findByIdOrFail(restaurantId, id);
    await this.assertCanManage(restaurantId, actor, existing, 'status');

    if (existing.status === TEAM_MEMBER_STATUSES.ACTIVE) {
      throw new BadRequestException('Member is already active');
    }

    const member = await this.prisma.businessUser.update({
      where: { id },
      data: { status: TEAM_MEMBER_STATUSES.ACTIVE, deactivatedAt: null },
      include: MEMBER_INCLUDE,
    });

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'REACTIVATE_MEMBER',
      'team',
      id,
      this.diff(existing, member),
      context,
    );
    await this.invalidateMember(restaurantId, existing.userId);
    return this.toMember(member);
  }

  /**
   * End a membership, keeping its history (BE-TEAM-11, D11): the row becomes
   * `removed`; its open clock shift closes; its future rostered shifts and
   * pending leave are cancelled; its approval PIN is deleted. Past shifts,
   * leave, clock and commission rows keep their member.
   */
  private async endMembership(
    restaurantId: string,
    existing: TeamMember,
    reason: 'removed',
  ): Promise<{
    cancelledInvitations: number;
    closedClockShiftId: string | null;
    cancelledShifts: number;
    cancelledLeave: number;
  }> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { timezone: true },
    });
    const today = dateOnlyKeyInTz(new Date(), business?.timezone || 'UTC');

    return this.prisma.$transaction(async (tx) => {
      await tx.businessUser.update({
        where: { id: existing.id },
        data: {
          status: TEAM_MEMBER_REMOVED,
          removedAt: new Date(),
          deactivatedAt: new Date(),
        },
      });
      const closedClockShiftId = await this.clock.closeOpenFor(
        tx,
        restaurantId,
        existing.userId,
        reason,
      );
      const shifts = await tx.shift.updateMany({
        where: {
          restaurantId,
          businessUserId: existing.id,
          date: { gte: today },
          status: 'scheduled',
        },
        data: { status: 'cancelled' },
      });
      const leave = await tx.leaveRequest.updateMany({
        where: { restaurantId, businessUserId: existing.id, status: 'pending' },
        data: { status: 'cancelled' },
      });
      await tx.managerPin.deleteMany({
        where: { restaurantId, businessUserId: existing.id },
      });
      // Their alerts from this business stop on every device (pwa-brief
      // §6.4). Independently, the fan-out resolves recipients from live
      // membership and delivery re-checks it per device before sending.
      await tx.pushSubscriptionBusiness.deleteMany({
        where: { restaurantId, subscription: { userId: existing.userId } },
      });
      const cancelledInvitations = await this.cancelInvitationsSentBy(
        tx,
        restaurantId,
        existing.userId,
      );
      return {
        cancelledInvitations,
        closedClockShiftId,
        cancelledShifts: shifts.count,
        cancelledLeave: leave.count,
      };
    });
  }

  /** `DELETE team/:id` — owners. Soft, history kept (BE-TEAM-11). */
  async remove(
    restaurantId: string,
    id: string,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<void> {
    const existing = await this.findByIdOrFail(restaurantId, id);
    await this.assertCanManage(restaurantId, actor, existing, 'remove');
    await this.assertNotLastActiveOwner(restaurantId, existing, 'remove');

    const effects = await this.endMembership(restaurantId, existing, 'removed');

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'REMOVE_MEMBER',
      'team',
      id,
      { userId: existing.userId, role: existing.role, ...effects },
      context,
    );
    this.logger.log(`Member ${id} removed from team`);
    await this.invalidateMember(restaurantId, existing.userId, true);
  }

  /**
   * `POST team/me/leave` (BE-TEAM-10): any member leaves, unless they are the
   * last active owner. Same effects as remove.
   */
  async leave(
    restaurantId: string,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<void> {
    if (!actor.businessUserId) {
      throw new ForbiddenException({
        code: 'TEAM_NO_MEMBERSHIP',
        message:
          'Your access here comes from the franchise, so there is no membership to leave.',
      });
    }
    const existing = await this.findByIdOrFail(
      restaurantId,
      actor.businessUserId,
    );
    await this.assertNotLastActiveOwner(restaurantId, existing, 'remove');

    const effects = await this.endMembership(restaurantId, existing, 'removed');

    await this.auditLogService.create(
      restaurantId,
      actor.userId,
      'LEAVE_BUSINESS',
      'team',
      existing.id,
      { role: existing.role, ...effects },
      context,
    );
    await this.invalidateMember(restaurantId, existing.userId, true);
  }

  /** The team as CSV, dates in the business timezone (BE-TEAM-18). */
  async exportCsv(
    restaurantId: string,
  ): Promise<{ csv: string; filename: string }> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { timezone: true },
    });
    const tz = business?.timezone || 'UTC';
    const { members } = await this.findAll(restaurantId, {
      limit: 10000,
      offset: 0,
    });
    const rows = members.map((m) => [
      m.user?.name || '',
      m.user?.email || '',
      getRoleDisplayName(m.role as UserRole) || m.role,
      m.status,
      formatDateOnlyInTz(new Date(m.joinedAt), tz),
    ]);
    return {
      csv: generateCsv(['Name', 'Email', 'Role', 'Status', 'Joined'], rows),
      filename: `team-${formatDateOnlyInTz(new Date(), tz)}.csv`,
    };
  }

  // ==================== REFERENCE DATA ====================

  getRolesInfo(): { role: string; displayName: string; description: string }[] {
    const roleDescriptions: Record<string, string> = {
      manager:
        'Runs the floor: orders, refunds within limits, the rota and the staff team.',
      staff: 'Takes orders, runs the till and tables, and clocks in and out.',
      accountant:
        'Reads the books: payments, invoices, expenses and reports. Can issue refunds and see revenue.',
    };

    return ASSIGNABLE_ROLES.map((role) => ({
      role,
      displayName: getRoleDisplayName(role as UserRole),
      description: roleDescriptions[role] || '',
    }));
  }

  /** Counts from the database, never from a loaded page (TEAM-FR-03). */
  async getTeamStats(restaurantId: string): Promise<TeamStatsDto> {
    const [groups, pendingInvitations, onDuty] = await Promise.all([
      this.prisma.businessUser.groupBy({
        by: ['status', 'role'],
        where: { restaurantId, status: { not: TEAM_MEMBER_REMOVED } },
        _count: { _all: true },
      }),
      this.prisma.teamInvitation.count({
        where: {
          restaurantId,
          status: 'pending',
          expiresAt: { gt: new Date() },
        },
      }),
      this.clock.countActive(restaurantId),
    ]);

    const stats: TeamStatsDto = {
      total: 0,
      active: 0,
      suspended: 0,
      byRole: {},
      pendingInvitations,
      onDuty,
    };
    for (const g of groups) {
      const n = g._count._all;
      stats.total += n;
      if (g.status === TEAM_MEMBER_STATUSES.ACTIVE) stats.active += n;
      if (g.status === TEAM_MEMBER_STATUSES.SUSPENDED) stats.suspended += n;
      stats.byRole[g.role] = (stats.byRole[g.role] ?? 0) + n;
    }
    return stats;
  }

  /**
   * Get permission tree for the business, organized by category
   */
  async getPermissionTree(restaurantId: string): Promise<{
    categories: {
      category: string;
      label: string;
      businessLabel?: string;
      permissions: { key: string; label: string; description?: string }[];
    }[];
    roleDefaults: Record<string, string[]>;
    roles: { role: string; displayName: string }[];
  }> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { type: true },
    });

    // Plain string on purpose: this used to be cast to a `BusinessType` union
    // that was missing bar/retail/other, so the cast asserted something untrue
    // and those verticals silently fell through to raw resource names.
    const businessType = business?.type || 'restaurant';

    const categoryMeta: Record<
      string,
      {
        label: string;
        genericResource?: string;
        descriptions?: Record<string, string>;
      }
    > = {
      OPERATIONS: {
        label: 'Operations',
        genericResource: 'operations',
        descriptions: {
          CREATE: 'Create new operations',
          READ: 'View operations',
          UPDATE: 'Edit existing operations',
          CANCEL: 'Cancel operations',
          COMPLETE: 'Mark operations as complete',
          VIEW_ALL: 'View all operations across staff',
        },
      },
      BILLING: {
        label: 'Billing & Payments',
        genericResource: 'billing',
        descriptions: {
          CREATE_INVOICE: 'Create invoices',
          READ_INVOICE: 'View invoices',
          PROCESS_PAYMENT: 'Process payments',
          REFUND: 'Issue refunds',
          VIEW_REPORTS: 'View financial reports',
          MANAGE_SUBSCRIPTIONS: 'Manage subscriptions',
        },
      },
      CATALOG: {
        label: 'Catalog / Menu',
        genericResource: 'catalog',
        descriptions: {
          CREATE: 'Add new catalog items',
          READ: 'View catalog items',
          UPDATE: 'Edit catalog items',
          DELETE: 'Remove catalog items',
          PUBLISH: 'Publish catalog changes',
        },
      },
      CUSTOMERS: {
        label: 'Customers',
        descriptions: {
          READ: 'Look up customers and open their profiles',
          WRITE: 'Add and edit customers',
          EXPORT: 'Export, merge, erase and delete customers',
          CONSENT: 'Record and withdraw marketing consent',
        },
      },
      LOYALTY: {
        label: 'Loyalty',
        descriptions: {
          REDEEM: 'Redeem points on a bill',
          MANAGE: 'Manage the programme, tiers, promotions and adjustments',
        },
      },
      COUPONS: {
        label: 'Coupons',
        descriptions: { MANAGE: 'Create, edit and delete coupons' },
      },
      CAMPAIGNS: {
        label: 'Campaigns',
        descriptions: { MANAGE: 'Build segments and send campaigns' },
      },
      INVENTORY: {
        label: 'Inventory',
        genericResource: 'inventory',
        descriptions: {
          CREATE: 'Add inventory items',
          READ: 'View inventory',
          UPDATE: 'Edit inventory items',
          DELETE: 'Remove inventory items',
          MANAGE_STOCK: 'Manage stock levels',
        },
      },
      SCHEDULING: {
        label: 'Scheduling',
        genericResource: 'scheduling',
        descriptions: {
          CREATE: 'Create schedule entries',
          READ: 'View schedules',
          UPDATE: 'Edit schedule entries',
          DELETE: 'Remove schedule entries',
          RESERVE: 'Make reservations',
          MANAGE: 'Manage all schedules',
        },
      },
      EXPENSE: {
        label: 'Expenses',
        genericResource: 'expense',
        descriptions: {
          CREATE: 'Create expenses',
          READ: 'View expenses',
          UPDATE: 'Edit expenses',
          DELETE: 'Remove expenses',
          APPROVE: 'Approve expenses',
          REJECT: 'Reject expenses',
        },
      },
      ANALYTICS: {
        label: 'Analytics & Reporting',
        genericResource: 'analytics',
        descriptions: {
          VIEW: 'View analytics',
          EXPORT: 'Export analytics data',
          SHARE: 'Share analytics reports',
          ADVANCED_REPORTING: 'Access advanced reporting',
        },
      },
      STAFF: {
        label: 'Staff Management',
        genericResource: 'staff',
        descriptions: {
          MANAGE: 'Manage staff members',
          VIEW_ATTENDANCE: 'View attendance records',
          MANAGE_SHIFTS: 'Manage shift schedules',
          ASSIGN_TO_OPERATION: 'Assign staff to operations',
        },
      },
      BUSINESS: {
        label: 'Business Settings',
        genericResource: 'business',
        descriptions: {
          CREATE: 'Create businesses',
          READ: 'View business info',
          UPDATE: 'Edit business settings',
          DELETE: 'Delete businesses',
          MANAGE_SETTINGS: 'Manage business settings',
          VIEW_ANALYTICS: 'View business analytics',
          MANAGE_STAFF: 'Manage business staff',
          MANAGE_INVENTORY: 'Manage business inventory',
        },
      },
    };

    const skipCategories = [
      'PLATFORM',
      'FRANCHISE',
      'USER',
      'RESTAURANT',
      'SALON',
      'GYM',
    ];

    const categories = Object.entries(PERMISSIONS)
      .filter(([key]) => !skipCategories.includes(key))
      .map(([categoryKey, perms]) => {
        const meta = categoryMeta[categoryKey];
        const label =
          meta?.label ||
          categoryKey.charAt(0) + categoryKey.slice(1).toLowerCase();
        const genericResource = meta?.genericResource;

        const businessLabel = genericResource
          ? getResourceLabel(businessType, genericResource)
          : undefined;

        const permissions = Object.entries(perms).map(
          ([permName, permKey]) => ({
            key: permKey as string,
            label: permName
              .split('_')
              .map((w) => w.charAt(0) + w.slice(1).toLowerCase())
              .join(' '),
            description: meta?.descriptions?.[permName],
          }),
        );

        return {
          category: categoryKey,
          label,
          businessLabel:
            businessLabel && businessLabel !== genericResource
              ? businessLabel
              : undefined,
          permissions,
        };
      });

    const roleDefaults: Record<string, string[]> = {};
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      roleDefaults[role] = perms;
    }

    const roles = ASSIGNABLE_ROLES.map((role) => ({
      role,
      displayName: getRoleDisplayName(role as UserRole),
    }));

    return { categories, roleDefaults, roles };
  }
}

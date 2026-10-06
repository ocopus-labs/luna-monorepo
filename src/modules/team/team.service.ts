import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { EmailQueueService } from 'src/lib/queues';
import {
  InviteTeamMemberDto,
  AddExistingUserDto,
  UpdateTeamMemberDto,
  UpdateMemberRoleDto,
  UpdateMemberPermissionsDto,
} from './dto';
import {
  TeamMember,
  TeamMemberStatus,
  TEAM_MEMBER_STATUSES,
  AssignableRole,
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
import {
  AuditLogService,
  franchiseRoleForBusiness,
  invalidateMemberAccess,
} from 'src/lib/common';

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
}

/** Which aspects of a membership a change touches. */
interface MemberChange {
  role?: boolean;
  status?: boolean;
  permissions?: boolean;
  remove?: boolean;
}

const MANAGER_RANK = getRoleRank(USER_ROLES.MANAGER);

@Injectable()
export class TeamService {
  private readonly logger = new Logger(TeamService.name);

  constructor(
    private prisma: PrismaService,
    private usageTrackingService: UsageTrackingService,
    private emailQueue: EmailQueueService,
    private readonly auditLogService: AuditLogService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  // ==================== AUTHORIZATION RULES (IDT-02) ====================

  /**
   * May `actor` change `target`'s membership in the way `change` describes?
   *
   *  - Nobody edits their own role, status or permissions. (Removing yourself
   *    is allowed; the last-owner rule still applies.)
   *  - Nobody acts on a member senior to themselves.
   *  - Only owners (restaurant owner, franchise owner, super admin) act on a
   *    MANAGER or above — a manager can no longer suspend or re-role another
   *    manager through `PATCH /team/:id`.
   *
   * The target is ranked by the higher of their direct role and the role
   * their franchise membership gives them here (H2). Otherwise a manager could
   * add the franchise owner as `staff` and then suspend that row.
   */
  private async assertCanManage(
    restaurantId: string,
    actor: TeamActor,
    target: TeamMember,
    change: MemberChange,
  ): Promise<void> {
    if (
      target.userId === actor.userId &&
      (change.role || change.status || change.permissions)
    ) {
      throw new ForbiddenException({
        code: 'TEAM_SELF_EDIT',
        message: 'You cannot change your own role, status or permissions.',
      });
    }

    const franchiseRole = await franchiseRoleForBusiness(
      this.prisma,
      target.userId,
      restaurantId,
    );
    const targetRank = Math.max(
      getRoleRank(target.role),
      franchiseRole ? getRoleRank(franchiseRole) : 0,
    );
    if (targetRank > getRoleRank(actor.role)) {
      throw new ForbiddenException({
        code: 'TEAM_TARGET_SENIOR',
        message: 'You cannot modify a member with a more senior role.',
      });
    }

    if (targetRank >= MANAGER_RANK && !isOwnerRole(actor.role)) {
      throw new ForbiddenException({
        code: 'TEAM_OWNER_REQUIRED',
        message: 'Only a business owner can change a manager or another owner.',
      });
    }
  }

  /**
   * Refuses to add someone whose franchise access here already outranks the
   * role being assigned (H2). The direct row would otherwise shadow their
   * franchise role for every check that reads the row, and give a manager a
   * row they can suspend.
   */
  private async assertFranchiseDoesNotOutrank(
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
        message: `This user already has ${franchiseRole} access to this business through the franchise.`,
      });
    }
  }

  /**
   * Owners may hand out any assignable role. Everyone else may only hand out
   * roles strictly below their own, so a manager can create staff but not
   * another manager they would then be unable to manage.
   */
  private assertCanAssignRole(actor: TeamActor, role: string): void {
    const actorRank = getRoleRank(actor.role);
    const roleRank = getRoleRank(role);
    const allowed = isOwnerRole(actor.role)
      ? roleRank <= actorRank
      : roleRank < actorRank;
    if (!allowed) {
      throw new ForbiddenException({
        code: 'TEAM_ROLE_ESCALATION',
        message: `You cannot assign the ${role} role.`,
      });
    }
  }

  /**
   * A caller can only grant permissions they hold themselves — measured by
   * their effective permissions (role defaults minus anything revoked from
   * them), not by their role's defaults.
   */
  private assertCanGrant(
    actor: TeamActor,
    permissions: readonly string[],
  ): void {
    const held = new Set(
      getEffectivePermissions(actor.role, actor.permissions),
    );
    const exceeding = [...new Set(permissions)].filter((p) => !held.has(p));
    if (exceeding.length > 0) {
      throw new ForbiddenException({
        code: 'TEAM_PERMISSION_ESCALATION',
        message: `You cannot grant permissions you do not hold: ${exceeding.join(', ')}`,
        permissions: exceeding,
      });
    }
  }

  /**
   * The last *active* owner can't be demoted, suspended or removed. The old
   * checks counted owners regardless of status, so a suspended co-owner made
   * the only working owner removable.
   */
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
        message: `Cannot ${action} the only active business owner. Transfer ownership first.`,
      });
    }
  }

  /** Drop the target's cached access so the change applies on their next request. */
  private async invalidateMember(
    restaurantId: string,
    userId: string,
  ): Promise<void> {
    await invalidateMemberAccess(
      this.cacheManager,
      this.prisma,
      userId,
      restaurantId,
    );
  }

  /**
   * Get all team members for a business
   */
  async findAll(
    restaurantId: string,
    limit?: number,
    offset?: number,
  ): Promise<{ members: TeamMember[]; total: number }> {
    const where = { restaurantId };
    const [members, total] = await this.prisma.$transaction([
      this.prisma.businessUser.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
            },
          },
        },
        orderBy: { joinedAt: 'asc' },
        ...(limit !== undefined && { take: limit }),
        ...(offset !== undefined && { skip: offset }),
      }),
      this.prisma.businessUser.count({ where }),
    ]);

    return {
      members: members.map((m) => ({
        id: m.id,
        userId: m.userId,
        restaurantId: m.restaurantId,
        role: m.role,
        status: m.status,
        permissions: m.permissions,
        joinedAt: m.joinedAt,
        user: m.user,
      })),
      total,
    };
  }

  /**
   * Get team members by status
   */
  async findByStatus(
    restaurantId: string,
    status: TeamMemberStatus,
    limit?: number,
    offset?: number,
  ): Promise<{ members: TeamMember[]; total: number }> {
    const where = { restaurantId, status };
    const [members, total] = await this.prisma.$transaction([
      this.prisma.businessUser.findMany({
        where,
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              image: true,
            },
          },
        },
        orderBy: { joinedAt: 'asc' },
        ...(limit !== undefined && { take: limit }),
        ...(offset !== undefined && { skip: offset }),
      }),
      this.prisma.businessUser.count({ where }),
    ]);

    return {
      members: members.map((m) => ({
        id: m.id,
        userId: m.userId,
        restaurantId: m.restaurantId,
        role: m.role,
        status: m.status,
        permissions: m.permissions,
        joinedAt: m.joinedAt,
        user: m.user,
      })),
      total,
    };
  }

  /**
   * Get a team member by ID
   */
  async findById(restaurantId: string, id: string): Promise<TeamMember | null> {
    const member = await this.prisma.businessUser.findFirst({
      where: { id, restaurantId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    if (!member) return null;

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Get a team member by ID or throw
   */
  async findByIdOrFail(restaurantId: string, id: string): Promise<TeamMember> {
    const member = await this.findById(restaurantId, id);
    if (!member) {
      throw new NotFoundException(`Team member with ID ${id} not found`);
    }
    return member;
  }

  /**
   * Get a team member by user ID
   */
  async findByUserId(
    restaurantId: string,
    userId: string,
  ): Promise<TeamMember | null> {
    const member = await this.prisma.businessUser.findFirst({
      where: { restaurantId, userId },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    if (!member) return null;

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Add an existing user to the team
   */
  async addExistingUser(
    restaurantId: string,
    dto: AddExistingUserDto,
    actor: TeamActor,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<TeamMember> {
    const inviterId = actor.userId;
    // Check if user exists
    const user = await this.prisma.user.findUnique({
      where: { id: dto.userId },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    // Check if already a member
    const existing = await this.prisma.businessUser.findFirst({
      where: { restaurantId, userId: dto.userId },
    });

    if (existing) {
      throw new ConflictException('User is already a team member');
    }

    // Check team member limit
    const limitCheck =
      await this.usageTrackingService.checkTeamMemberLimit(restaurantId);
    if (!limitCheck.allowed) {
      throw new ForbiddenException(
        limitCheck.message ||
          `Team member limit reached (${limitCheck.current}/${limitCheck.limit}). Please upgrade your subscription.`,
      );
    }

    // Get permissions for role
    const permissions = dto.customPermissions?.length
      ? dto.customPermissions
      : getRolePermissions(dto.role as UserRole);
    this.assertCanAssignRole(actor, dto.role);
    this.assertCanGrant(actor, permissions);
    await this.assertFranchiseDoesNotOutrank(
      restaurantId,
      dto.userId,
      dto.role,
    );

    const member = await this.prisma.businessUser.create({
      data: {
        restaurantId,
        userId: dto.userId,
        role: dto.role,
        status: TEAM_MEMBER_STATUSES.ACTIVE,
        permissions,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      inviterId,
      'ADD_MEMBER',
      'team',
      member.id,
      {
        userId: dto.userId,
        role: dto.role,
        email: user.email,
      },
      context,
    );

    this.logger.log(`User ${user.email} added to team as ${dto.role}`);
    await this.invalidateMember(restaurantId, dto.userId);

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Invite a new user by email
   */
  async inviteByEmail(
    restaurantId: string,
    dto: InviteTeamMemberDto,
    actor: TeamActor,
    context?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ invitation: { email: string; role: string; status: string } }> {
    const inviterId = actor.userId;
    // Refused before anything is sent: an invitation email for a role the
    // inviter cannot grant would promise access that is then never given.
    this.assertCanAssignRole(actor, dto.role);
    this.assertCanGrant(
      actor,
      dto.customPermissions?.length
        ? dto.customPermissions
        : getRolePermissions(dto.role),
    );

    // Check team member limit before processing invite
    const limitCheck =
      await this.usageTrackingService.checkTeamMemberLimit(restaurantId);
    if (!limitCheck.allowed) {
      throw new ForbiddenException(
        limitCheck.message ||
          `Team member limit reached (${limitCheck.current}/${limitCheck.limit}). Please upgrade your subscription.`,
      );
    }

    // Fetch business name and inviter info for emails
    const [business, inviter] = await Promise.all([
      this.prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { name: true },
      }),
      this.prisma.user.findUnique({
        where: { id: inviterId },
        select: { name: true },
      }),
    ]);
    const businessName = business?.name || 'the business';
    const inviterName = inviter?.name || 'A team administrator';
    const roleName = getRoleDisplayName(dto.role as UserRole) || dto.role;

    // Check if user with email already exists
    const existingUser = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (existingUser) {
      // Check if already a member
      const existingMember = await this.prisma.businessUser.findFirst({
        where: { restaurantId, userId: existingUser.id },
      });

      if (existingMember) {
        throw new ConflictException('User is already a team member');
      }

      // Add existing user directly
      await this.addExistingUser(
        restaurantId,
        {
          userId: existingUser.id,
          role: dto.role,
          customPermissions: dto.customPermissions,
        },
        actor,
        context,
      );

      // Send notification email to existing user
      try {
        await this.emailQueue.sendNotification(dto.email, {
          userName: existingUser.name || dto.email,
          title: `You've been added to ${businessName}`,
          message: `${inviterName} has added you as a ${roleName} to ${businessName}. You can now access the business dashboard.${dto.message ? `\n\nMessage: "${dto.message}"` : ''}`,
          actionUrl: '/dashboard/businesses',
          actionText: 'Go to Dashboard',
          type: 'success',
        });
      } catch (emailError) {
        this.logger.warn(
          `Failed to send team addition email to ${dto.email}: ${emailError}`,
        );
      }

      return {
        invitation: {
          email: dto.email,
          role: dto.role,
          status: 'added',
        },
      };
    }

    // For new users: send invitation email to sign up
    await this.auditLogService.create(
      restaurantId,
      inviterId,
      'INVITE_MEMBER',
      'team',
      null,
      {
        email: dto.email,
        role: dto.role,
      },
      context,
    );

    try {
      await this.emailQueue.sendNotification(dto.email, {
        userName: dto.email,
        title: `You're invited to join ${businessName}`,
        message: `${inviterName} has invited you to join ${businessName} as a ${roleName}. Create an account with this email address to get started.${dto.message ? `\n\nMessage: "${dto.message}"` : ''}`,
        actionUrl: `/register?email=${encodeURIComponent(dto.email)}`,
        actionText: 'Create Account',
        type: 'info',
      });
    } catch (emailError) {
      this.logger.warn(
        `Failed to send invitation email to ${dto.email}: ${emailError}`,
      );
    }

    this.logger.log(`Invitation sent to ${dto.email} for role ${dto.role}`);

    return {
      invitation: {
        email: dto.email,
        role: dto.role,
        status: 'pending',
      },
    };
  }

  /**
   * Update a team member
   */
  async update(
    restaurantId: string,
    id: string,
    dto: UpdateTeamMemberDto,
    actor: TeamActor,
  ): Promise<TeamMember> {
    const updaterId = actor.userId;
    const existing = await this.findByIdOrFail(restaurantId, id);

    // Prevent updating owner
    if (existing.role === USER_ROLES.RESTAURANT_OWNER) {
      throw new ForbiddenException('Cannot modify the business owner');
    }

    await this.assertCanManage(restaurantId, actor, existing, {
      role: !!dto.role,
      status: !!dto.status,
      permissions: !!dto.permissions,
    });

    const updateData: Record<string, unknown> = {};

    if (dto.role) {
      if (!ASSIGNABLE_ROLES.includes(dto.role)) {
        throw new BadRequestException(`Invalid role: ${dto.role}`);
      }
      this.assertCanAssignRole(actor, dto.role);
      updateData.role = dto.role;
      // Update permissions based on new role unless custom ones provided
      if (!dto.permissions) {
        updateData.permissions = getRolePermissions(dto.role as UserRole);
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

    if (updateData.permissions) {
      this.assertCanGrant(actor, updateData.permissions as string[]);
    }

    const member = await this.prisma.businessUser.update({
      where: { id },
      data: updateData,
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      updaterId,
      'UPDATE_MEMBER',
      'team',
      id,
      {
        updatedFields: Object.keys(dto),
      },
    );
    await this.invalidateMember(restaurantId, existing.userId);

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Update member role
   */
  async updateRole(
    restaurantId: string,
    id: string,
    dto: UpdateMemberRoleDto,
    actor: TeamActor,
  ): Promise<TeamMember> {
    const updaterId = actor.userId;
    const existing = await this.findByIdOrFail(restaurantId, id);

    await this.assertCanManage(restaurantId, actor, existing, { role: true });

    if (!ASSIGNABLE_ROLES.includes(dto.role)) {
      throw new BadRequestException(`Invalid role: ${dto.role}`);
    }
    this.assertCanAssignRole(actor, dto.role);

    // Every assignable role is below owner, so any change here demotes an owner.
    await this.assertNotLastActiveOwner(restaurantId, existing, 'demote');

    const permissions = getRolePermissions(dto.role as UserRole);
    this.assertCanGrant(actor, permissions);

    const member = await this.prisma.businessUser.update({
      where: { id },
      data: { role: dto.role, permissions },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      updaterId,
      'UPDATE_ROLE',
      'team',
      id,
      {
        previousRole: existing.role,
        newRole: dto.role,
      },
    );

    this.logger.log(
      `Member ${id} role changed from ${existing.role} to ${dto.role}`,
    );
    await this.invalidateMember(restaurantId, existing.userId);

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Update member permissions
   */
  async updatePermissions(
    restaurantId: string,
    id: string,
    dto: UpdateMemberPermissionsDto,
    actor: TeamActor,
  ): Promise<TeamMember> {
    const updaterId = actor.userId;
    const existing = await this.findByIdOrFail(restaurantId, id);

    if (existing.role === USER_ROLES.RESTAURANT_OWNER) {
      throw new ForbiddenException(
        'Cannot modify the business owner permissions',
      );
    }

    await this.assertCanManage(restaurantId, actor, existing, {
      permissions: true,
    });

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
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      updaterId,
      'UPDATE_PERMISSIONS',
      'team',
      id,
      {
        permissions,
        resetToRoleDefaults: reset,
      },
    );
    await this.invalidateMember(restaurantId, existing.userId);

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Suspend a team member
   */
  async suspend(
    restaurantId: string,
    id: string,
    actor: TeamActor,
    reason?: string,
  ): Promise<TeamMember> {
    const updaterId = actor.userId;
    const existing = await this.findByIdOrFail(restaurantId, id);

    if (existing.role === USER_ROLES.RESTAURANT_OWNER) {
      throw new ForbiddenException('Cannot suspend the business owner');
    }

    await this.assertCanManage(restaurantId, actor, existing, { status: true });
    await this.assertNotLastActiveOwner(restaurantId, existing, 'suspend');

    if (existing.status === TEAM_MEMBER_STATUSES.SUSPENDED) {
      throw new BadRequestException('Member is already suspended');
    }

    const member = await this.prisma.businessUser.update({
      where: { id },
      data: { status: TEAM_MEMBER_STATUSES.SUSPENDED },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      updaterId,
      'SUSPEND_MEMBER',
      'team',
      id,
      {
        reason,
      },
    );

    this.logger.log(`Member ${id} suspended`);
    await this.invalidateMember(restaurantId, existing.userId);

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Reactivate a team member
   */
  async reactivate(
    restaurantId: string,
    id: string,
    actor: TeamActor,
  ): Promise<TeamMember> {
    const updaterId = actor.userId;
    const existing = await this.findByIdOrFail(restaurantId, id);

    await this.assertCanManage(restaurantId, actor, existing, { status: true });

    if (existing.status === TEAM_MEMBER_STATUSES.ACTIVE) {
      throw new BadRequestException('Member is already active');
    }

    const member = await this.prisma.businessUser.update({
      where: { id },
      data: { status: TEAM_MEMBER_STATUSES.ACTIVE },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
          },
        },
      },
    });

    await this.auditLogService.create(
      restaurantId,
      updaterId,
      'REACTIVATE_MEMBER',
      'team',
      id,
      {},
    );

    this.logger.log(`Member ${id} reactivated`);
    await this.invalidateMember(restaurantId, existing.userId);

    return {
      id: member.id,
      userId: member.userId,
      restaurantId: member.restaurantId,
      role: member.role,
      status: member.status,
      permissions: member.permissions,
      joinedAt: member.joinedAt,
      user: member.user,
    };
  }

  /**
   * Remove a team member
   */
  async remove(
    restaurantId: string,
    id: string,
    actor: TeamActor,
  ): Promise<void> {
    const removerId = actor.userId;
    const existing = await this.findByIdOrFail(restaurantId, id);

    await this.assertCanManage(restaurantId, actor, existing, { remove: true });
    await this.assertNotLastActiveOwner(restaurantId, existing, 'remove');

    await this.prisma.businessUser.delete({
      where: { id },
    });

    await this.auditLogService.create(
      restaurantId,
      removerId,
      'REMOVE_MEMBER',
      'team',
      id,
      {
        userId: existing.userId,
        role: existing.role,
      },
    );

    this.logger.log(`Member ${id} removed from team`);
    await this.invalidateMember(restaurantId, existing.userId);
  }

  /**
   * Get available roles with info
   */
  getRolesInfo(): {
    role: string;
    displayName: string;
    description: string;
  }[] {
    const roleDescriptions: Record<string, string> = {
      manager:
        'Day-to-day operations, staff management (limited), order & payment processing',
      staff:
        'Basic operational access - create orders, view menu, manage tables',
      viewer: 'Read-only access to business data and analytics',
      accountant:
        'Financial operations - invoices, payments, expenses, reports',
    };

    return ASSIGNABLE_ROLES.map((role) => ({
      role,
      displayName: getRoleDisplayName(role as UserRole),
      description: roleDescriptions[role] || '',
    }));
  }

  /**
   * Get team statistics
   */
  async getTeamStats(restaurantId: string): Promise<{
    total: number;
    active: number;
    suspended: number;
    byRole: Record<string, number>;
  }> {
    const { members } = await this.findAll(restaurantId);

    const stats = {
      total: members.length,
      active: 0,
      suspended: 0,
      byRole: {} as Record<string, number>,
    };

    for (const member of members) {
      if (member.status === TEAM_MEMBER_STATUSES.ACTIVE) {
        stats.active++;
      } else if (member.status === TEAM_MEMBER_STATUSES.SUSPENDED) {
        stats.suspended++;
      }

      if (!stats.byRole[member.role]) {
        stats.byRole[member.role] = 0;
      }
      stats.byRole[member.role]++;
    }

    return stats;
  }

  // ==================== SHIFT METHODS ====================

  /**
   * Clock in — create an active shift for the user.
   * Throws if an active shift already exists.
   */
  async clockIn(restaurantId: string, userId: string): Promise<object> {
    const existing = await this.prisma.staffShift.findFirst({
      where: { restaurantId, userId, status: 'active' },
    });

    if (existing) {
      throw new BadRequestException(
        'You already have an active shift. Clock out first.',
      );
    }

    const shift = await this.prisma.staffShift.create({
      data: { restaurantId, userId, status: 'active' },
    });

    this.logger.log(`User ${userId} clocked in for business ${restaurantId}`);
    return shift;
  }

  /**
   * Clock out — close the active shift and calculate duration.
   */
  async clockOut(
    restaurantId: string,
    userId: string,
    notes?: string,
  ): Promise<object> {
    const shift = await this.prisma.staffShift.findFirst({
      where: { restaurantId, userId, status: 'active' },
    });

    if (!shift) {
      throw new NotFoundException('No active shift found. Clock in first.');
    }

    const clockOutAt = new Date();
    const durationMins = Math.round(
      (clockOutAt.getTime() - shift.clockInAt.getTime()) / 60000,
    );

    const updated = await this.prisma.staffShift.update({
      where: { id: shift.id },
      data: { status: 'completed', clockOutAt, durationMins, notes },
    });

    this.logger.log(`User ${userId} clocked out after ${durationMins} mins`);
    return updated;
  }

  /**
   * Get the current active shift for the requesting user.
   */
  async getCurrentShift(
    restaurantId: string,
    userId: string,
  ): Promise<object | null> {
    const shift = await this.prisma.staffShift.findFirst({
      where: { restaurantId, userId, status: 'active' },
    });
    return shift;
  }

  /**
   * Get shift history for the business (optionally filtered by userId).
   */
  async getShiftHistory(
    restaurantId: string,
    userId?: string,
    limit = 50,
    offset = 0,
  ): Promise<{ shifts: object[]; total: number }> {
    const where = {
      restaurantId,
      ...(userId ? { userId } : {}),
    };

    const [shifts, total] = await this.prisma.$transaction([
      this.prisma.staffShift.findMany({
        where,
        include: {
          user: {
            select: { id: true, name: true, email: true, image: true },
          },
        },
        orderBy: { clockInAt: 'desc' },
        take: limit,
        skip: offset,
      }),
      this.prisma.staffShift.count({ where }),
    ]);

    return { shifts, total };
  }

  /**
   * Count staff currently on duty (active shift) for a business.
   */
  async getOnDutyCount(restaurantId: string): Promise<number> {
    return this.prisma.staffShift.count({
      where: { restaurantId, status: 'active' },
    });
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
    // Get business type
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { type: true },
    });

    // Plain string on purpose: this used to be cast to a `BusinessType` union
    // that was missing bar/retail/other, so the cast asserted something untrue
    // and those verticals silently fell through to raw resource names.
    const businessType = business?.type || 'restaurant';

    // Category metadata for human-readable labels and descriptions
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

    // Build categories from PERMISSIONS, skipping platform/franchise/user/business-type-specific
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

    // Build role defaults
    const roleDefaults: Record<string, string[]> = {};
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      roleDefaults[role] = perms;
    }

    // Build roles list (assignable roles only)
    const roles = ASSIGNABLE_ROLES.map((role) => ({
      role,
      displayName: getRoleDisplayName(role as UserRole),
    }));

    return { categories, roleDefaults, roles };
  }
}

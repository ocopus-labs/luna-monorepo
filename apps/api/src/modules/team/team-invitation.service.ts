import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { createHash, randomBytes } from 'crypto';
import { Prisma, type TeamInvitation } from '@prisma/client';
import {
  INVITATION_TTL_DAYS,
  isOwnerRole,
  TEAM_MEMBER_REMOVED,
  type TeamInvitationStatus,
} from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { UsageTrackingService } from 'src/modules/subscription/usage-tracking.service';
import { EmailQueueService } from 'src/lib/queues';
import {
  getRoleDisplayName,
  getRolePermissions,
  UserRole,
} from 'src/lib/auth/roles.constants';
import { AuditLogService } from 'src/lib/common/services/audit-log.service';
import type { AuditContext } from 'src/lib/common/services/audit-log.service';
import { invalidateMemberAccess } from 'src/lib/common/utils/access-cache.util';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import { EMAIL_COPY } from 'src/lib/i18n/email-copy';
import { billingNoticeTemplate } from 'src/modules/mail/templates/billing-notice.template';
import { pick, staffLocale } from 'src/lib/i18n/locale';
import type {
  InvitationAcceptResponseDto,
  InvitationPreviewDto,
  InviteTeamMemberDto,
  MyInvitationDto,
  TeamInvitationDto,
} from './dto';
import { TeamService, type TeamActor } from './team.service';

const DAY_MS = 24 * 60 * 60 * 1000;

const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

const INVITATION_LINK_INCLUDE = {
  business: {
    select: {
      id: true,
      name: true,
      logo: true,
      slug: true,
      type: true,
      status: true,
    },
  },
  invitedBy: { select: { id: true, name: true } },
} satisfies Prisma.TeamInvitationInclude;

type InvitationLinkRow = Prisma.TeamInvitationGetPayload<{
  include: typeof INVITATION_LINK_INCLUDE;
}>;

const invitationNotFound = () =>
  new NotFoundException({
    code: 'INVITATION_NOT_FOUND',
    message:
      'This invitation link is not valid. It may have been replaced by a newer one.',
  });

type InvitationRow = TeamInvitation & {
  invitedBy?: { id: string; name: string | null } | null;
};

/**
 * Team invitations (BE-TEAM-06, -07; D3, D4).
 *
 *  - New and existing accounts get the same emailed link; nobody is added
 *    without accepting, and the response never says whether an email has an
 *    account (the old `added` vs `pending` oracle and `POST team/add` are gone).
 *  - Only the token's SHA-256 is stored. A resend issues a new token and a new
 *    7-day expiry, so the old link stops working; cancel kills it.
 *  - Accept needs the signed-in account whose **verified** email is the
 *    invited one. The seat is counted at accept (`PLAN_LIMIT_REACHED`).
 *  - Managers see and act on staff invitations only (they can only invite
 *    staff, BE-TEAM-05); owners see all.
 */
@Injectable()
export class TeamInvitationService {
  private readonly logger = new Logger(TeamInvitationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly team: TeamService,
    private readonly usageTrackingService: UsageTrackingService,
    private readonly emailQueue: EmailQueueService,
    private readonly auditLogService: AuditLogService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  /** `expired` once past `expiresAt`, whatever the stored status says. */
  static statusOf(
    row: Pick<TeamInvitation, 'status' | 'expiresAt'>,
  ): TeamInvitationStatus {
    if (row.status === 'pending' && row.expiresAt.getTime() <= Date.now()) {
      return 'expired';
    }
    return row.status as TeamInvitationStatus;
  }

  private present(row: InvitationRow): TeamInvitationDto {
    return {
      id: row.id,
      email: row.email,
      role: row.role,
      status: TeamInvitationService.statusOf(row),
      permissions: row.permissions,
      invitedBy: row.invitedBy
        ? { id: row.invitedBy.id, name: row.invitedBy.name }
        : null,
      sentAt: row.sentAt,
      expiresAt: row.expiresAt,
      acceptedAt: row.acceptedAt,
      createdAt: row.createdAt,
    };
  }

  private async assertSeatFree(businessId: string): Promise<void> {
    const limit =
      await this.usageTrackingService.checkTeamMemberLimit(businessId);
    if (!limit.allowed) {
      throw new ForbiddenException({
        code: 'PLAN_LIMIT_REACHED',
        message: `Team member limit reached (${limit.current}/${limit.limit}).`,
        details: {
          metric: 'teamMembers',
          current: limit.current,
          used: limit.current,
          limit: limit.limit,
          businessId,
        },
      });
    }
  }

  private newToken(): { token: string; tokenHash: string; expiresAt: Date } {
    const token = randomBytes(32).toString('base64url');
    return {
      token,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + INVITATION_TTL_DAYS * DAY_MS),
    };
  }

  /** A manager may only see or act on staff invitations. */
  private scopeFor(actor: TeamActor): Prisma.TeamInvitationWhereInput {
    return isOwnerRole(actor.role) ? {} : { role: 'staff' };
  }

  private async sendEmail(
    businessId: string,
    row: Pick<TeamInvitation, 'email' | 'role' | 'message' | 'expiresAt'>,
    token: string,
    inviterId: string,
  ): Promise<void> {
    const [business, inviter, invitee] = await Promise.all([
      this.prisma.business.findUnique({
        where: { id: businessId },
        select: { name: true, settings: true },
      }),
      this.prisma.user.findUnique({
        where: { id: inviterId },
        select: { name: true },
      }),
      // An invitee who already has an account reads it in their language;
      // a new one in the business's default staff language (i18n PR 5).
      this.prisma.user.findUnique({
        where: { email: row.email },
        select: { preferences: true },
      }),
    ]);
    const lang = staffLocale(invitee?.preferences, business?.settings ?? null);
    const t = pick(EMAIL_COPY, lang);
    try {
      // The template escapes every field; the subject is a header.
      const notice = billingNoticeTemplate({
        ...t.invite({
          business: business?.name || t.aBusiness,
          inviter: inviter?.name || t.aTeamAdmin,
          role:
            t.roles[row.role] ??
            (getRoleDisplayName(row.role as UserRole) || row.role),
          days: INVITATION_TTL_DAYS,
          note: row.message || null,
          url: `${primaryFrontendUrl()}/invite/${token}`,
        }),
        lang,
      });
      await this.emailQueue.send({
        to: row.email,
        subject: notice.subject,
        html: notice.html,
        text: notice.text,
      });
    } catch (error) {
      this.logger.warn(
        `Invitation email could not be queued: ${String(error)}`,
      );
    }
  }

  // ── Business side ────────────────────────────────────────────────────

  async create(
    businessId: string,
    dto: InviteTeamMemberDto,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<TeamInvitationDto> {
    const email = dto.email.trim().toLowerCase();
    this.team.assertCanAssignRole(actor, dto.role);
    const defaults = getRolePermissions(dto.role);
    const custom = dto.customPermissions?.length
      ? [...new Set(dto.customPermissions)]
      : null;
    this.team.assertCanGrant(actor, custom ?? defaults);
    // A custom set equal to the defaults is stored as "defaults".
    const sameAsDefaults =
      !!custom &&
      custom.length === defaults.length &&
      custom.every((p) => defaults.includes(p));
    const permissions = custom && !sameAsDefaults ? custom : [];

    await this.assertSeatFree(businessId);

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });
    if (existingUser) {
      const member = await this.prisma.businessUser.findFirst({
        where: {
          businessId,
          userId: existingUser.id,
          status: { not: TEAM_MEMBER_REMOVED },
        },
        select: { id: true },
      });
      if (member) {
        throw new ConflictException({
          code: 'TEAM_ALREADY_MEMBER',
          message: 'Already on the team.',
        });
      }
      await this.team.assertFranchiseDoesNotOutrank(
        businessId,
        existingUser.id,
        dto.role,
      );
    }

    const pending = await this.prisma.teamInvitation.findFirst({
      where: { businessId, email, status: 'pending' },
    });
    if (pending) {
      if (TeamInvitationService.statusOf(pending) === 'expired') {
        await this.prisma.teamInvitation.updateMany({
          where: { id: pending.id, businessId, status: 'pending' },
          data: { status: 'expired' },
        });
      } else {
        throw this.alreadyInvited(pending.id);
      }
    }

    const { token, tokenHash, expiresAt } = this.newToken();
    let row: InvitationRow;
    try {
      row = await this.prisma.teamInvitation.create({
        data: {
          businessId,
          email,
          role: dto.role,
          permissions,
          message: dto.message?.trim() || null,
          tokenHash,
          invitedByUserId: actor.userId,
          expiresAt,
        },
        include: { invitedBy: { select: { id: true, name: true } } },
      });
    } catch (error) {
      // Two invites for one email at once: the partial unique index wins.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const other = await this.prisma.teamInvitation.findFirst({
          where: { businessId, email, status: 'pending' },
          select: { id: true },
        });
        throw this.alreadyInvited(other?.id ?? null);
      }
      throw error;
    }

    await this.sendEmail(businessId, row, token, actor.userId);
    await this.auditLogService.create(
      businessId,
      actor.userId,
      'INVITE_MEMBER',
      'team_invitation',
      row.id,
      { role: row.role, customPermissions: permissions.length > 0 },
      context,
    );
    return this.present(row);
  }

  private alreadyInvited(invitationId: string | null): ConflictException {
    return new ConflictException({
      code: 'TEAM_INVITATION_EXISTS',
      message: 'Already invited. Resend the invitation from Pending invites.',
      details: { invitationId },
    });
  }

  async list(
    businessId: string,
    actor: TeamActor,
    status: TeamInvitationStatus | 'all' = 'pending',
  ): Promise<{ invitations: TeamInvitationDto[]; total: number }> {
    const now = new Date();
    const byStatus: Prisma.TeamInvitationWhereInput =
      status === 'all'
        ? {}
        : status === 'pending'
          ? // Pending includes the expired-but-unswept, flagged `expired`, so
            // the inviter can resend them from the same list.
            { status: { in: ['pending', 'expired'] } }
          : status === 'expired'
            ? {
                OR: [
                  { status: 'expired' },
                  { status: 'pending', expiresAt: { lte: now } },
                ],
              }
            : { status };
    const where: Prisma.TeamInvitationWhereInput = {
      businessId,
      ...this.scopeFor(actor),
      ...byStatus,
    };
    const [rows, total] = await Promise.all([
      this.prisma.teamInvitation.findMany({
        where,
        include: { invitedBy: { select: { id: true, name: true } } },
        orderBy: { sentAt: 'desc' },
        take: 200,
      }),
      this.prisma.teamInvitation.count({ where }),
    ]);
    return { invitations: rows.map((r) => this.present(r)), total };
  }

  private async findForActor(
    businessId: string,
    id: string,
    actor: TeamActor,
  ): Promise<InvitationRow> {
    const row = await this.prisma.teamInvitation.findFirst({
      where: { id, businessId, ...this.scopeFor(actor) },
    });
    if (!row) {
      throw new NotFoundException({
        code: 'INVITATION_NOT_FOUND',
        message: 'Invitation not found.',
      });
    }
    return row;
  }

  /** New link, new 7 days; the old link stops working (D4). */
  async resend(
    businessId: string,
    id: string,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<TeamInvitationDto> {
    const row = await this.findForActor(businessId, id, actor);
    const status = TeamInvitationService.statusOf(row);
    if (status !== 'pending' && status !== 'expired') {
      throw new ConflictException({
        code: 'INVITATION_NOT_PENDING',
        message: `This invitation was ${status}.`,
      });
    }
    // An expired row that was swept to `expired` may no longer be the only
    // invitation for this email.
    if (row.status === 'expired') {
      const other = await this.prisma.teamInvitation.findFirst({
        where: {
          businessId,
          email: row.email,
          status: 'pending',
          NOT: { id },
        },
        select: { id: true },
      });
      if (other) throw this.alreadyInvited(other.id);
    }
    await this.assertSeatFree(businessId);

    const { token, tokenHash, expiresAt } = this.newToken();
    const updated = await this.prisma.teamInvitation.update({
      where: { id: row.id },
      data: { tokenHash, expiresAt, sentAt: new Date(), status: 'pending' },
      include: { invitedBy: { select: { id: true, name: true } } },
    });
    await this.sendEmail(businessId, updated, token, actor.userId);
    await this.auditLogService.create(
      businessId,
      actor.userId,
      'RESEND_INVITATION',
      'team_invitation',
      row.id,
      {},
      context,
    );
    return this.present(updated);
  }

  async cancel(
    businessId: string,
    id: string,
    actor: TeamActor,
    context?: AuditContext,
  ): Promise<TeamInvitationDto> {
    const row = await this.findForActor(businessId, id, actor);
    const result = await this.prisma.teamInvitation.updateMany({
      where: {
        id: row.id,
        businessId,
        status: { in: ['pending', 'expired'] },
      },
      data: { status: 'cancelled', cancelledAt: new Date() },
    });
    if (result.count === 0) {
      throw new ConflictException({
        code: 'INVITATION_NOT_PENDING',
        message: `This invitation was ${TeamInvitationService.statusOf(row)}.`,
      });
    }
    await this.auditLogService.create(
      businessId,
      actor.userId,
      'CANCEL_INVITATION',
      'team_invitation',
      row.id,
      {},
      context,
    );
    const updated = await this.prisma.teamInvitation.findFirstOrThrow({
      where: { id: row.id, businessId },
      include: { invitedBy: { select: { id: true, name: true } } },
    });
    return this.present(updated);
  }

  // ── Link holder side ─────────────────────────────────────────────────

  private async findByToken(token: string): Promise<InvitationLinkRow> {
    const row = await this.prisma.teamInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: INVITATION_LINK_INCLUDE,
    });
    if (!row || row.business.status === 'deleted') throw invitationNotFound();
    return row;
  }

  /** `GET invitations/:token`: what the accept page shows the link holder. */
  async preview(token: string): Promise<InvitationPreviewDto> {
    const row = await this.findByToken(token);
    const status = TeamInvitationService.statusOf(row);
    return {
      status,
      // Only while it can still be accepted: an old link (forwarded mail,
      // history) shows the outcome, not who was invited.
      ...(status === 'pending' ? { email: row.email } : {}),
      role: row.role,
      roleLabel: getRoleDisplayName(row.role as UserRole) || row.role,
      business: {
        name: row.business.name,
        type: row.business.type,
        logo: row.business.logo ?? null,
      },
      inviterName: status === 'pending' ? (row.invitedBy?.name ?? null) : null,
      expiresAt: row.expiresAt,
    };
  }

  /**
   * CQ-22 (V-25): `GET invitations/mine`, the invitations still open for the
   * signed-in account's own email, so an invitee who verified and left finds
   * them on the account home instead of "Create your first business". Only
   * for a verified email (the invitation goes to whoever proved they own the
   * address, as at accept), and only what the link's own preview shows.
   */
  async listMine(userId: string): Promise<MyInvitationDto[]> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerified: true },
    });
    if (!user?.emailVerified) return [];
    const rows = await this.prisma.teamInvitation.findMany({
      where: {
        email: user.email.trim().toLowerCase(),
        status: 'pending',
        expiresAt: { gt: new Date() },
        business: { status: 'active' },
      },
      include: {
        business: { select: { name: true, logo: true, type: true } },
        invitedBy: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    return rows.map((row) => ({
      id: row.id,
      role: row.role,
      roleLabel: getRoleDisplayName(row.role as UserRole) || row.role,
      business: {
        name: row.business.name,
        type: row.business.type,
        logo: row.business.logo ?? null,
      },
      inviterName: row.invitedBy?.name ?? null,
      expiresAt: row.expiresAt,
    }));
  }

  /**
   * CQ-22 (V-25): `POST invitations/mine/:id/accept`, the link's accept for
   * an invitation addressed to this account's email. Any other id is a 404,
   * so ids of invitations meant for someone else can't be probed.
   */
  async acceptMine(
    invitationId: string,
    userId: string,
    context?: AuditContext,
  ): Promise<InvitationAcceptResponseDto> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    const row = user
      ? await this.prisma.teamInvitation.findFirst({
          where: { id: invitationId, email: user.email.trim().toLowerCase() },
          include: INVITATION_LINK_INCLUDE,
        })
      : null;
    if (!row || row.business.status === 'deleted') throw invitationNotFound();
    return this.acceptRow(row, userId, context);
  }

  /** `POST invitations/:token/accept` for the signed-in invitee. */
  async accept(
    token: string,
    userId: string,
    context?: AuditContext,
  ): Promise<InvitationAcceptResponseDto> {
    return this.acceptRow(await this.findByToken(token), userId, context);
  }

  private async acceptRow(
    row: InvitationLinkRow,
    userId: string,
    context?: AuditContext,
  ): Promise<InvitationAcceptResponseDto> {
    const business = {
      id: row.business.id,
      name: row.business.name,
      slug: row.business.slug,
      type: row.business.type,
    };

    const status = TeamInvitationService.statusOf(row);
    if (status === 'accepted') {
      // The same person opening the link again lands in the business.
      if (row.acceptedByUserId === userId) {
        const member = await this.team.findByUserId(row.businessId, userId);
        if (member && member.status !== TEAM_MEMBER_REMOVED) {
          return {
            business,
            member: this.team.present(member, { userId, role: member.role }),
          };
        }
      }
      throw new ConflictException({
        code: 'INVITATION_ACCEPTED',
        message: 'This invitation was already accepted.',
      });
    }
    if (status === 'cancelled') {
      throw new GoneException({
        code: 'INVITATION_CANCELLED',
        message: 'This invitation was cancelled. Ask for a new one.',
      });
    }
    if (status === 'expired') {
      throw new GoneException({
        code: 'INVITATION_EXPIRED',
        message: 'This invitation has expired. Ask for a new one.',
      });
    }

    if (row.business.status !== 'active') {
      throw new ForbiddenException({
        code: 'BUSINESS_SUSPENDED',
        message: `${row.business.name} isn't taking new team members right now.`,
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, emailVerified: true },
    });
    if (!user || user.email.trim().toLowerCase() !== row.email) {
      throw new ForbiddenException({
        code: 'INVITATION_EMAIL_MISMATCH',
        message: `This invitation is for ${row.email}. Sign in with that email to accept it.`,
      });
    }
    if (!user.emailVerified) {
      throw new ForbiddenException({
        code: 'INVITATION_EMAIL_UNVERIFIED',
        message: 'Verify your email address, then accept the invitation.',
      });
    }

    const existing = await this.prisma.businessUser.findFirst({
      where: { businessId: row.businessId, userId },
      select: { id: true, status: true },
    });
    if (existing && existing.status !== TEAM_MEMBER_REMOVED) {
      throw new ConflictException({
        code: 'TEAM_ALREADY_MEMBER',
        message: `You're already on the team at ${row.business.name}.`,
      });
    }
    await this.team.assertFranchiseDoesNotOutrank(
      row.businessId,
      userId,
      row.role,
    );
    const seat = await this.usageTrackingService.checkTeamMemberLimit(
      row.businessId,
    );

    const permissions = row.permissions.length
      ? row.permissions
      : getRolePermissions(row.role as UserRole);

    const memberId = await this.prisma.$transaction(async (tx) => {
      // Seats are counted at accept (BE-TEAM-01), under a per-business lock so
      // two invitees accepting at once can't both take the last seat.
      if (seat.limit !== -1) {
        const lockKey = `team-seats:${row.businessId}`;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const used = await tx.businessUser.count({
          where: {
            businessId: row.businessId,
            status: { not: TEAM_MEMBER_REMOVED },
          },
        });
        if (used >= seat.limit) {
          throw new ForbiddenException({
            code: 'PLAN_LIMIT_REACHED',
            message: `Team member limit reached (${used}/${seat.limit}).`,
            details: {
              metric: 'teamMembers',
              current: used,
              used,
              limit: seat.limit,
              businessId: row.businessId,
            },
          });
        }
      }
      // Conditional: a second accept (two tabs) finds nothing pending.
      const claimed = await tx.teamInvitation.updateMany({
        where: {
          id: row.id,
          businessId: row.businessId,
          status: 'pending',
        },
        data: {
          status: 'accepted',
          acceptedAt: new Date(),
          acceptedByUserId: userId,
        },
      });
      if (claimed.count === 0) {
        throw new ConflictException({
          code: 'INVITATION_ACCEPTED',
          message: 'This invitation was already accepted.',
        });
      }
      // A removed member coming back reuses their row (history stays theirs).
      if (existing) {
        await tx.businessUser.update({
          where: { id: existing.id },
          data: {
            role: row.role,
            permissions,
            status: 'active',
            removedAt: null,
            deactivatedAt: null,
            joinedAt: new Date(),
          },
        });
        return existing.id;
      }
      const created = await tx.businessUser.create({
        data: {
          businessId: row.businessId,
          userId,
          role: row.role,
          status: 'active',
          permissions,
        },
        select: { id: true },
      });
      return created.id;
    });

    await this.auditLogService.create(
      row.businessId,
      userId,
      'ACCEPT_INVITATION',
      'team_invitation',
      row.id,
      { businessUserId: memberId, role: row.role, rejoined: !!existing },
      context,
    );
    await invalidateMemberAccess(
      this.cacheManager,
      this.prisma,
      userId,
      row.businessId,
    );

    const member = await this.team.findByIdOrFail(row.businessId, memberId);
    return {
      business,
      member: this.team.present(member, { userId, role: member.role }),
    };
  }
}

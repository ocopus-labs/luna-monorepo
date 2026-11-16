import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { invalidateFranchiseAccess } from 'src/lib/common/utils';
import { maskEmail } from 'src/lib/common/utils/pii-mask';
import {
  FRANCHISE_ROLES,
  JOIN_CODE_MAX_ATTEMPTS,
  JOIN_CODE_TTL_MS,
  formatJoinCode,
  generateJoinCode,
  hashJoinCode,
  hqScope,
  normalizeJoinCode,
  readFranchiseRole,
  recordFranchiseAudit,
} from 'src/lib/franchise';
import { AuditChainService } from 'src/modules/audit-integrity';
import { PrismaService } from 'src/modules/prisma';
import type {
  CreateMemberInviteDto,
  HqActivityEntryDto,
  HqActivityFactsDto,
  HqActivityResponseDto,
  HqActivityVerifyDto,
  MemberInviteAcceptedDto,
  MemberInviteConsentDto,
  MemberInviteCreatedDto,
  MemberInviteRowDto,
} from './dto/hq-team.dto';
import { FranchiseService } from './franchise.service';
import { loadRoster, visibleRoster } from './hq-members';

/** Open member invites one brand may hold at once. */
export const MAX_OPEN_MEMBER_INVITES = 50;

const INVITE_INVALID = () =>
  new BadRequestException({
    code: 'FRANCHISE_INVITE_INVALID',
    message:
      "That invite code doesn't work for this account. Ask the brand for a new one.",
  });

/**
 * The `franchise_audit_logs.details` keys HQ's activity view may show, and
 * only when the value is a short enum-shaped string. Ids, lists, counts and
 * anything else stay in the table (franchise-plan §4: an allowlist renderer,
 * no emails or raw details).
 */
const FACT_KEYS = [
  'role',
  'previousRole',
  'kind',
  'status',
  'hqAccess',
  'relation',
  'reason',
] as const satisfies ReadonlyArray<keyof HqActivityFactsDto>;
const ENUM_VALUE = /^[a-z][a-z0-9_]{0,39}$/;

/** Who may verify the hash chain from HQ: the brand's owners. */
const VERIFY_ROLES = FRANCHISE_ROLES.OWNER;

/**
 * RX-42 HQ Team and Activity (franchise-plan §2.7, §4, §5).
 *
 * - **Member invites** (owners): an address and a role (owner: founder only;
 *   area manager with its outlets; viewer). Only the keyed hash of an
 *   8-character code is stored; the code is shown once, and only the
 *   account with that (verified) address can accept it. Nobody is added
 *   without accepting, and creating one never says whether the address
 *   has an account. Addresses are shown masked.
 * - **Activity**: the brand's own `franchise_audit_logs`, through an
 *   allowlist (ids and enums only, names resolved only where the caller may
 *   see them); an area manager sees only rows about its outlets. Owners can
 *   run the hash-chain check.
 */
@Injectable()
export class HqTeamService {
  private readonly logger = new Logger(HqTeamService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly franchises: FranchiseService,
    @Optional() private readonly chain?: AuditChainService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  // ==================== HQ: member invites ====================

  async createInvite(
    franchiseId: string,
    userId: string,
    dto: CreateMemberInviteDto,
    now = new Date(),
  ): Promise<MemberInviteCreatedDto> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    const role = dto.role;
    if (
      role !== USER_ROLES.FRANCHISE_OWNER &&
      role !== 'area_manager' &&
      role !== 'viewer'
    ) {
      throw new BadRequestException(
        'Franchise members are franchise owners, area managers or viewers.',
      );
    }
    // RX-36: a new member is an HQ write (needs an outlet on Enterprise).
    await this.franchises.assertHqWritable(franchiseId, userId, { now });
    // B1: a franchise owner is FRANCHISE_OWNER at every company outlet.
    if (role === USER_ROLES.FRANCHISE_OWNER) {
      await this.franchises.assertFoundingOwner(
        franchiseId,
        userId,
        'invite another franchise owner',
      );
    }
    const email = dto.email.trim().toLowerCase();

    const open = await this.prisma.franchiseInvite.findMany({
      where: {
        franchiseId,
        kind: 'member',
        status: 'pending',
        expiresAt: { gt: now },
      },
      select: { email: true },
    });
    if (open.some((r) => r.email === email)) {
      throw new ConflictException({
        code: 'FRANCHISE_INVITE_EXISTS',
        message:
          'That address already has an open invite. Revoke it to send a new one.',
      });
    }
    if (open.length >= MAX_OPEN_MEMBER_INVITES) {
      throw new ConflictException({
        code: 'FRANCHISE_JOIN_CODES_LIMIT',
        message: 'This brand has too many open invites. Revoke one first.',
        details: { limit: MAX_OPEN_MEMBER_INVITES },
      });
    }

    const expiresAt = new Date(now.getTime() + JOIN_CODE_TTL_MS);
    for (let attempt = 0; ; attempt++) {
      const code = generateJoinCode();
      try {
        const invite = await this.prisma.$transaction(async (tx) => {
          // An area manager's outlets are checked (and share-locked against
          // a concurrent leave) here, and again when the invite is accepted.
          const businessIds =
            role === 'area_manager'
              ? await this.franchises.lockOutletsInFranchise(
                  tx,
                  franchiseId,
                  dto.businessIds,
                )
              : [];
          const row = await tx.franchiseInvite.create({
            data: {
              franchiseId,
              kind: 'member',
              codeHash: hashJoinCode(code, 'member'),
              email,
              role,
              businessIds,
              invitedByUserId: userId,
              expiresAt,
            },
            select: { id: true },
          });
          // The address stays on the invite only (erased with the person).
          await recordFranchiseAudit(tx, {
            franchiseId,
            actorUserId: userId,
            action: 'franchise.invite_created',
            targetType: 'invite',
            targetId: row.id,
            details: { kind: 'member', role, outlets: businessIds },
          });
          return row;
        });
        return {
          id: invite.id,
          code: formatJoinCode(code),
          email: maskEmail(email),
          role,
          expiresAt,
        };
      } catch (e) {
        const unique =
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002';
        if (!unique || attempt >= 2) throw e;
      }
    }
  }

  async listInvites(
    franchiseId: string,
    userId: string,
    now = new Date(),
  ): Promise<MemberInviteRowDto[]> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    const [rows, outlets] = await Promise.all([
      this.prisma.franchiseInvite.findMany({
        where: { franchiseId, kind: 'member' },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          id: true,
          email: true,
          role: true,
          status: true,
          businessIds: true,
          expiresAt: true,
          createdAt: true,
          acceptedAt: true,
        },
      }),
      this.prisma.business.findMany({
        where: { franchiseId, status: { not: 'deleted' } },
        select: { id: true, name: true },
      }),
    ]);
    const names = new Map(outlets.map((b) => [b.id, b.name]));
    return rows.map((r) => ({
      id: r.id,
      email: maskEmail(r.email),
      role: readFranchiseRole(r.role ?? 'viewer'),
      status:
        r.status === 'pending' && r.expiresAt <= now ? 'expired' : r.status,
      outlets: r.businessIds
        .filter((id) => names.has(id))
        .map((id) => ({ businessId: id, name: names.get(id) ?? '' })),
      expiresAt: r.expiresAt,
      createdAt: r.createdAt,
      acceptedAt: r.acceptedAt,
    }));
  }

  async revokeInvite(
    franchiseId: string,
    inviteId: string,
    userId: string,
  ): Promise<void> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      FRANCHISE_ROLES.OWNER,
    );
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.franchiseInvite.updateMany({
        where: { id: inviteId, franchiseId, kind: 'member', status: 'pending' },
        data: { status: 'revoked' },
      });
      if (res.count !== 1) {
        throw new NotFoundException('No open invite with that id');
      }
      await recordFranchiseAudit(tx, {
        franchiseId,
        actorUserId: userId,
        action: 'franchise.invite_revoked',
        targetType: 'invite',
        targetId: inviteId,
        details: { kind: 'member' },
      });
    });
  }

  // ==================== Invitee: preview / accept ====================

  /**
   * A live member invite for the caller: pending, unexpired, under the look
   * cap, issued to the caller's own address, its brand active and finished.
   * Anything else is the one `FRANCHISE_INVITE_INVALID` answer.
   */
  private async lookUpInvite(userId: string, rawCode: string, now: Date) {
    const code = normalizeJoinCode(rawCode);
    if (!code) throw INVITE_INVALID();
    const [invite, user] = await Promise.all([
      this.prisma.franchiseInvite.findUnique({
        where: { codeHash: hashJoinCode(code, 'member') },
        select: {
          id: true,
          kind: true,
          status: true,
          attempts: true,
          expiresAt: true,
          email: true,
          role: true,
          businessIds: true,
          franchiseId: true,
          invitedByUserId: true,
          franchise: {
            select: {
              name: true,
              logo: true,
              slug: true,
              status: true,
              incomplete: true,
            },
          },
        },
      }),
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, emailVerified: true },
      }),
    ]);
    if (
      !invite ||
      !user ||
      invite.kind !== 'member' ||
      invite.status !== 'pending' ||
      invite.expiresAt <= now ||
      invite.attempts >= JOIN_CODE_MAX_ATTEMPTS ||
      !invite.role ||
      (invite.email ?? '') !== user.email.trim().toLowerCase() ||
      invite.franchise.status !== 'active' ||
      invite.franchise.incomplete
    ) {
      throw INVITE_INVALID();
    }
    const counted = await this.prisma.franchiseInvite.updateMany({
      where: {
        id: invite.id,
        status: 'pending',
        attempts: { lt: JOIN_CODE_MAX_ATTEMPTS },
      },
      data: { attempts: { increment: 1 } },
    });
    if (counted.count !== 1) throw INVITE_INVALID();
    if (!user.emailVerified) {
      throw new ForbiddenException({
        code: 'INVITATION_EMAIL_UNVERIFIED',
        message: 'Verify your email address, then accept the invite.',
      });
    }
    return { ...invite, role: invite.role };
  }

  async previewInvite(
    userId: string,
    rawCode: string,
    now = new Date(),
  ): Promise<MemberInviteConsentDto> {
    const invite = await this.lookUpInvite(userId, rawCode, now);
    const outlets = invite.businessIds.length
      ? await this.prisma.business.findMany({
          where: {
            id: { in: invite.businessIds },
            franchiseId: invite.franchiseId,
            status: { not: 'deleted' },
          },
          select: { name: true },
          orderBy: { name: 'asc' },
        })
      : [];
    return {
      brand: { name: invite.franchise.name, logo: invite.franchise.logo },
      role: readFranchiseRole(invite.role),
      outlets: outlets.map((o) => o.name),
      expiresAt: invite.expiresAt,
    };
  }

  async acceptInvite(
    userId: string,
    rawCode: string,
    now = new Date(),
  ): Promise<MemberInviteAcceptedDto> {
    const invite = await this.lookUpInvite(userId, rawCode, now);
    const franchiseId = invite.franchiseId;
    const role = invite.role;
    const existing = await this.prisma.franchiseUser.findUnique({
      where: { franchiseId_userId: { franchiseId, userId } },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException({
        code: 'FRANCHISE_ALREADY_MEMBER',
        message: "You're already in this brand's HQ.",
      });
    }

    const alreadyMember = () =>
      new ConflictException({
        code: 'FRANCHISE_ALREADY_MEMBER',
        message: "You're already in this brand's HQ.",
      });
    await this.prisma
      .$transaction(async (tx) => {
        const used = await tx.franchiseInvite.updateMany({
          where: { id: invite.id, status: 'pending', expiresAt: { gt: now } },
          data: {
            status: 'accepted',
            acceptedAt: now,
            acceptedByUserId: userId,
          },
        });
        if (used.count !== 1) throw INVITE_INVALID();
        // An invite is only as good as the owner who sent it: they must
        // still be an active owner of the brand (share-locked against a
        // concurrent removal), and an owner invite still the founder's.
        const sender = invite.invitedByUserId
          ? await tx.$queryRaw<Array<{ role: string }>>`
            SELECT role FROM franchise_users
             WHERE franchise_id = ${franchiseId}
               AND user_id = ${invite.invitedByUserId}
               AND status = 'active'
             FOR SHARE`
          : [];
        if (sender[0]?.role !== USER_ROLES.FRANCHISE_OWNER)
          throw INVITE_INVALID();
        if (role === USER_ROLES.FRANCHISE_OWNER) {
          const f = await tx.franchise.findUnique({
            where: { id: franchiseId },
            select: { ownerId: true },
          });
          if (!f || f.ownerId !== invite.invitedByUserId)
            throw INVITE_INVALID();
        }
        // Outlets that left since the invite are dropped, not refused; the
        // rest are share-locked against a concurrent leave.
        let scope: string[] = [];
        if (role === 'area_manager' && invite.businessIds.length) {
          const live = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM businesses
           WHERE id = ANY(${invite.businessIds}::text[])
             AND franchise_id = ${franchiseId}
             AND status <> 'deleted'
           FOR SHARE`;
          scope = live.map((r) => r.id).sort();
        }
        const fu = await tx.franchiseUser.create({
          data: {
            franchiseId,
            userId,
            role,
            status: 'active',
            permissions: [],
          },
          select: { id: true },
        });
        if (scope.length) {
          await tx.franchiseUserOutlet.createMany({
            data: scope.map((businessId) => ({
              franchiseId,
              franchiseUserId: fu.id,
              businessId,
            })),
            skipDuplicates: true,
          });
        }
        await recordFranchiseAudit(tx, {
          franchiseId,
          actorUserId: userId,
          action: 'franchise.member_added',
          targetType: 'member',
          targetId: userId,
          details: { role, outlets: scope, inviteId: invite.id, via: 'invite' },
        });
      })
      .catch((e: unknown) => {
        // Two invites for the same person accepted at once: one wins.
        if (
          e instanceof Prisma.PrismaClientKnownRequestError &&
          e.code === 'P2002'
        ) {
          throw alreadyMember();
        }
        throw e;
      });

    await invalidateFranchiseAccess(this.cache, this.prisma, franchiseId, {
      userIds: [userId],
    });
    this.logger.log(
      `User ${userId} joined franchise ${franchiseId} as ${role} (invite ${invite.id})`,
    );
    return {
      franchiseId,
      slug: invite.franchise.slug,
      role: readFranchiseRole(role),
    };
  }

  // ==================== Activity ====================

  /**
   * The brand's HQ changes (`franchise_audit_logs`), newest first, paged.
   * Owners and viewers see every row; an area manager only rows about its
   * outlets, from each outlet's join on. Names come from what the caller
   * may see; details only through `FACT_KEYS`.
   */
  async activity(
    franchiseId: string,
    userId: string,
    opts: { limit?: number; offset?: number } = {},
  ): Promise<HqActivityResponseDto> {
    const scope = await hqScope(this.prisma, franchiseId, userId);
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 100);
    const offset = Math.min(Math.max(Math.trunc(opts.offset ?? 0), 0), 10_000);
    const area = readFranchiseRole(scope.role) === 'area_manager';
    if (area && !scope.outlets.length) {
      return { logs: [], total: 0, limit, offset };
    }

    const where: Prisma.FranchiseAuditLogWhereInput = area
      ? {
          franchiseId,
          OR: scope.outlets.map((o) => ({
            businessId: o.businessId,
            createdAt: { gte: o.visibleFrom },
          })),
        }
      : { franchiseId };

    const [rows, total, roster, franchise] = await Promise.all([
      this.prisma.franchiseAuditLog.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit,
        skip: offset,
        select: {
          id: true,
          createdAt: true,
          actorUserId: true,
          action: true,
          targetType: true,
          targetId: true,
          businessId: true,
          details: true,
        },
      }),
      this.prisma.franchiseAuditLog.count({ where }),
      loadRoster(this.prisma, franchiseId),
      this.prisma.franchise.findUnique({
        where: { id: franchiseId },
        select: { name: true, ownerId: true },
      }),
    ]);

    // Names the caller may see: members on its roster, outlets in its scope.
    const visible = visibleRoster(
      roster.rows,
      userId,
      franchise?.ownerId ?? null,
      roster.outletNames,
    );
    const people = new Map(visible.map((m) => [m.userId, m.name]));
    const outlets = new Map(scope.outlets.map((o) => [o.businessId, o.name]));

    const logs: HqActivityEntryDto[] = rows.map((r) => {
      const actorName = r.actorUserId ? people.get(r.actorUserId) : undefined;
      const targetName =
        r.targetType === 'member' && r.targetId
          ? (people.get(r.targetId) ?? null)
          : r.targetType === 'outlet' && r.targetId
            ? (outlets.get(r.targetId) ?? null)
            : r.targetType === 'franchise'
              ? (franchise?.name ?? null)
              : null;
      return {
        id: r.id,
        createdAt: r.createdAt,
        action: r.action,
        actor:
          r.actorUserId && actorName !== undefined
            ? { userId: r.actorUserId, name: actorName }
            : null,
        target: { type: r.targetType, name: targetName },
        outletName: (() => {
          const id = r.businessId ?? publishedOutletOf(r.action, r.details);
          return id ? (outlets.get(id) ?? null) : null;
        })(),
        facts: factsOf(r.details),
      };
    });
    return { logs, total, limit, offset };
  }

  /** Seal what's pending for the brand and walk its hash chain (owners). */
  async verifyActivity(
    franchiseId: string,
    userId: string,
  ): Promise<HqActivityVerifyDto> {
    await this.franchises.validateFranchiseAccess(
      userId,
      franchiseId,
      VERIFY_ROLES,
    );
    if (!this.chain) throw new Error('Audit chain service unavailable');
    const report = await this.chain.verifyFranchise(franchiseId);
    return {
      ok: report.ok,
      checked: report.checked,
      unsealed: report.unsealed,
      verifiedAt: report.verifiedAt,
    };
  }
}

/**
 * A brand publish row written before it carried `businessId` (QA HQ-4):
 * the one outlet it published to, from `details.published`, so the row
 * still reads with its outlet's name. The caller resolves the id against
 * the outlets in its own scope, never trusting the id alone.
 */
export function publishedOutletOf(
  action: string,
  details: unknown,
): string | null {
  if (action !== 'franchise.brand_published') return null;
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    return null;
  }
  const published = (details as Record<string, unknown>).published;
  return Array.isArray(published) &&
    published.length === 1 &&
    typeof published[0] === 'string'
    ? published[0]
    : null;
}

/** The allowlisted, enum-shaped facts of an audit row's `details`. */
export function factsOf(details: unknown): HqActivityFactsDto {
  const out: HqActivityFactsDto = {};
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    return out;
  }
  const d = details as Record<string, unknown>;
  for (const key of FACT_KEYS) {
    const v = d[key];
    if (typeof v === 'string' && ENUM_VALUE.test(v)) out[key] = v;
  }
  return out;
}

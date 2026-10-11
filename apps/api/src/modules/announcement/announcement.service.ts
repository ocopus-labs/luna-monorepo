import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { LIVE_STATUSES, writePlatformAudit } from 'src/lib/billing';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { CreateAnnouncementDto } from './dto/create-announcement.dto';
import { UpdateAnnouncementDto } from './dto/update-announcement.dto';
import type {
  AdminAnnouncementListQueryDto,
  AnnouncementState,
} from './dto/announcement-list-query.dto';
import {
  column,
  istDateRange,
  nullsLast,
  offsetPage,
  offsetResult,
  searchText,
  snapshotAt,
  sortOrderBy,
} from 'src/lib/admin-list';

/** Business roles that own a business (announcement target `business_owners`). */
const OWNER_MEMBERSHIP_ROLES: readonly string[] = [
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.FRANCHISE_OWNER,
];
/** Business roles that work in one (target `staff`). */
const STAFF_MEMBERSHIP_ROLES: readonly string[] = [
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
  USER_ROLES.ACCOUNTANT,
];
/** A business with no live subscription row is on Free. */
const DEFAULT_PLAN_SLUG = 'free';

/** Who a person is, for targeting: their memberships, not their platform role. */
export interface AnnouncementAudience {
  /** The global platform role (`super_admin` sees every target). */
  platformRole?: string | null;
  /** Roles held in active business memberships. */
  roles: ReadonlySet<string>;
  /** Live plan slugs of the businesses they belong to. */
  planSlugs: ReadonlySet<string>;
}

export interface Targeted {
  target: string;
  targetMeta: Prisma.JsonValue | null;
}

/** Plan slugs an announcement targets (`planSlugs`, or the legacy `planSlug`). */
export function targetPlanSlugs(meta: Prisma.JsonValue | null): string[] {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return [];
  const m = meta as Record<string, unknown>;
  const list: unknown[] = Array.isArray(m.planSlugs)
    ? (m.planSlugs as unknown[])
    : [];
  const one = typeof m.planSlug === 'string' ? [m.planSlug] : [];
  return [...list, ...one].filter((s): s is string => typeof s === 'string');
}

/**
 * BE-PA-33: targeting reads business memberships and each business's live
 * plan. An unknown target is shown to nobody (fail closed), never everyone.
 */
export function announcementMatches(
  a: Targeted,
  who: AnnouncementAudience,
): boolean {
  if (who.platformRole === USER_ROLES.SUPER_ADMIN) return true;
  switch (a.target) {
    case 'all':
      return true;
    case 'business_owners':
      return OWNER_MEMBERSHIP_ROLES.some((r) => who.roles.has(r));
    case 'staff':
      return STAFF_MEMBERSHIP_ROLES.some((r) => who.roles.has(r));
    case 'specific_plan':
      return targetPlanSlugs(a.targetMeta).some((s) => who.planSlugs.has(s));
    default:
      return false;
  }
}

export interface AnnouncementActor {
  adminId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const CREATOR = { select: { id: true, name: true } } as const;

@Injectable()
export class AnnouncementService {
  private readonly logger = new Logger(AnnouncementService.name);

  constructor(private prisma: PrismaService) {}

  /**
   * pa16: every announcement (incl. off and expired), newest first by
   * default, filtered by type, audience, state, IST creation days and title.
   */
  async getAll(q: AdminAnnouncementListQueryDto = {}) {
    const p = offsetPage(q.page, q.limit);
    const asOf = snapshotAt(q.asOf);
    const now = new Date();
    const created = istDateRange(q.from, q.to);
    const search = searchText(q.search);
    const where: Prisma.AnnouncementWhereInput = {
      AND: [
        { createdAt: { lte: asOf } },
        ...(created ? [{ createdAt: created }] : []),
        ...(q.type ? [{ type: q.type }] : []),
        ...(q.target ? [{ target: q.target }] : []),
        ...(search
          ? [{ title: { contains: search, mode: 'insensitive' as const } }]
          : []),
        ...(q.state ? [AnnouncementService.stateWhere(q.state, now)] : []),
      ],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      {
        createdAt: column('createdAt'),
        publishAt: nullsLast('publishAt'),
        expiresAt: nullsLast('expiresAt'),
      },
      'createdAt',
    ) as Prisma.AnnouncementOrderByWithRelationInput[];

    const [rows, total] = await Promise.all([
      this.prisma.announcement.findMany({
        where,
        skip: p.skip,
        take: p.limit,
        orderBy,
        include: {
          creator: CREATOR,
          _count: { select: { dismissals: true } },
        },
      }),
      this.prisma.announcement.count({ where }),
    ]);

    return offsetResult(
      rows.map(({ _count, ...a }) => ({
        ...a,
        dismissals: _count.dismissals,
      })),
      total,
      p,
      asOf,
    );
  }

  /** `live` = on, published, not expired; `scheduled` = on, publishes later. */
  static stateWhere(
    state: AnnouncementState,
    now: Date,
  ): Prisma.AnnouncementWhereInput {
    const notExpired: Prisma.AnnouncementWhereInput = {
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    };
    switch (state) {
      case 'live':
        return {
          isActive: true,
          AND: [
            { OR: [{ publishAt: null }, { publishAt: { lte: now } }] },
            notExpired,
          ],
        };
      case 'scheduled':
        return { isActive: true, publishAt: { gt: now }, AND: [notExpired] };
      case 'expired':
        return { expiresAt: { lte: now } };
      case 'off':
        return { isActive: false };
    }
  }

  /** The audience facts for one person: active memberships and their businesses' live plans. */
  async audienceOf(
    userId: string,
    platformRole?: string | null,
  ): Promise<AnnouncementAudience> {
    const memberships = await this.prisma.businessUser.findMany({
      where: { userId, status: 'active' },
      select: { role: true, restaurantId: true },
    });
    const ids = [...new Set(memberships.map((m) => m.restaurantId))];
    const live = ids.length
      ? await this.prisma.subscription.findMany({
          where: {
            restaurantId: { in: ids },
            status: { in: [...LIVE_STATUSES] },
          },
          select: { restaurantId: true, plan: { select: { slug: true } } },
        })
      : [];
    const planOf = new Map(live.map((s) => [s.restaurantId, s.plan.slug]));
    return {
      platformRole: platformRole ?? null,
      roles: new Set(memberships.map((m) => m.role)),
      planSlugs: new Set(ids.map((id) => planOf.get(id) ?? DEFAULT_PLAN_SLUG)),
    };
  }

  /**
   * Active announcements for a user: published, not expired, not dismissed,
   * and targeted at them by their business roles or plans (BE-PA-33).
   */
  async getActiveForUser(userId: string, platformRole?: string | null) {
    const now = new Date();
    const [announcements, audience] = await Promise.all([
      this.prisma.announcement.findMany({
        where: {
          isActive: true,
          OR: [{ publishAt: null }, { publishAt: { lte: now } }],
          AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
          NOT: { dismissals: { some: { userId } } },
        },
        orderBy: [{ isPinned: 'desc' }, { createdAt: 'desc' }],
      }),
      this.audienceOf(userId, platformRole),
    ]);
    return announcements.filter((a) => announcementMatches(a, audience));
  }

  /** Target + meta, validated together: plans only for `specific_plan`, and they must exist. */
  private async targeting(
    target: string,
    meta: { planSlugs?: string[] } | null | undefined,
  ): Promise<{
    target: string;
    targetMeta: Prisma.InputJsonValue | typeof Prisma.DbNull;
  }> {
    if (target !== 'specific_plan')
      return { target, targetMeta: Prisma.DbNull };
    const slugs = [...new Set(meta?.planSlugs ?? [])];
    if (!slugs.length) {
      throw new BadRequestException({
        code: 'ANNOUNCEMENT_TARGET_INVALID',
        message: 'Choose at least one plan.',
      });
    }
    const found = await this.prisma.subscriptionPlan.findMany({
      where: { slug: { in: slugs } },
      select: { slug: true },
    });
    if (found.length !== slugs.length) {
      throw new BadRequestException({
        code: 'ANNOUNCEMENT_TARGET_INVALID',
        message: 'One of those plans doesn’t exist.',
      });
    }
    return { target, targetMeta: { planSlugs: slugs.sort() } };
  }

  private window(publishAt: Date | null, expiresAt: Date | null) {
    if (publishAt && expiresAt && expiresAt <= publishAt) {
      throw new BadRequestException('The end must be after the start.');
    }
  }

  private auditCtx(actor: AnnouncementActor) {
    return {
      actorUserId: actor.adminId,
      targetType: 'announcement' as const,
      ip: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    };
  }

  async create(dto: CreateAnnouncementDto, actor: AnnouncementActor) {
    const t = await this.targeting(dto.target ?? 'all', dto.targetMeta);
    const publishAt = dto.publishAt ? new Date(dto.publishAt) : null;
    const expiresAt = dto.expiresAt ? new Date(dto.expiresAt) : null;
    this.window(publishAt, expiresAt);
    const announcement = await this.prisma.$transaction(async (tx) => {
      const a = await tx.announcement.create({
        data: {
          title: dto.title,
          content: dto.content,
          type: dto.type ?? 'info',
          target: t.target,
          targetMeta: t.targetMeta,
          isPinned: dto.isPinned ?? false,
          publishAt,
          expiresAt,
          createdBy: actor.adminId,
        },
        include: { creator: CREATOR },
      });
      await writePlatformAudit(tx, {
        ...this.auditCtx(actor),
        action: 'admin.announcement.create',
        targetId: a.id,
        after: { type: a.type, target: a.target, isActive: a.isActive },
      });
      return a;
    });
    this.logger.log(
      `Announcement created: ${announcement.id} by ${actor.adminId}`,
    );
    return announcement;
  }

  async update(
    id: string,
    dto: UpdateAnnouncementDto,
    actor: AnnouncementActor,
  ) {
    const existing = await this.prisma.announcement.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Announcement with ID ${id} not found`);
    }

    const data: Prisma.AnnouncementUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title;
    if (dto.content !== undefined) data.content = dto.content;
    if (dto.type !== undefined) data.type = dto.type;
    if (dto.target !== undefined || dto.targetMeta !== undefined) {
      const t = await this.targeting(
        dto.target ?? existing.target,
        dto.targetMeta !== undefined
          ? dto.targetMeta
          : { planSlugs: targetPlanSlugs(existing.targetMeta) },
      );
      data.target = t.target;
      data.targetMeta = t.targetMeta;
    }
    if (dto.isPinned !== undefined) data.isPinned = dto.isPinned;
    const publishAt =
      dto.publishAt !== undefined
        ? dto.publishAt
          ? new Date(dto.publishAt)
          : null
        : existing.publishAt;
    const expiresAt =
      dto.expiresAt !== undefined
        ? dto.expiresAt
          ? new Date(dto.expiresAt)
          : null
        : existing.expiresAt;
    this.window(publishAt, expiresAt);
    if (dto.publishAt !== undefined) data.publishAt = publishAt;
    if (dto.expiresAt !== undefined) data.expiresAt = expiresAt;

    const announcement = await this.prisma.$transaction(async (tx) => {
      const a = await tx.announcement.update({
        where: { id },
        data,
        include: {
          creator: CREATOR,
          _count: { select: { dismissals: true } },
        },
      });
      await writePlatformAudit(tx, {
        ...this.auditCtx(actor),
        action: 'admin.announcement.update',
        targetId: id,
        before: { type: existing.type, target: existing.target },
        after: { type: a.type, target: a.target, fields: Object.keys(data) },
      });
      return a;
    });
    const { _count, ...rest } = announcement;
    return { ...rest, dismissals: _count.dismissals };
  }

  async remove(id: string, actor: AnnouncementActor) {
    const existing = await this.prisma.announcement.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Announcement with ID ${id} not found`);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.announcement.delete({ where: { id } });
      await writePlatformAudit(tx, {
        ...this.auditCtx(actor),
        action: 'admin.announcement.delete',
        targetId: id,
        before: {
          type: existing.type,
          target: existing.target,
          isActive: existing.isActive,
        },
      });
    });
    this.logger.log(`Announcement deleted: ${id}`);
    return { message: 'Announcement deleted successfully' };
  }

  async togglePublish(id: string, actor: AnnouncementActor) {
    const existing = await this.prisma.announcement.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new NotFoundException(`Announcement with ID ${id} not found`);
    }
    const announcement = await this.prisma.$transaction(async (tx) => {
      const a = await tx.announcement.update({
        where: { id },
        data: { isActive: !existing.isActive },
        include: {
          creator: CREATOR,
          _count: { select: { dismissals: true } },
        },
      });
      await writePlatformAudit(tx, {
        ...this.auditCtx(actor),
        action: a.isActive
          ? 'admin.announcement.publish'
          : 'admin.announcement.unpublish',
        targetId: id,
        before: { isActive: existing.isActive },
        after: { isActive: a.isActive },
      });
      return a;
    });
    const { _count, ...rest } = announcement;
    return { ...rest, dismissals: _count.dismissals };
  }

  /**
   * Dismiss an announcement for a user (upsert to handle duplicates)
   */
  async dismiss(announcementId: string, userId: string) {
    const announcement = await this.prisma.announcement.findUnique({
      where: { id: announcementId },
    });
    if (!announcement) {
      throw new NotFoundException(
        `Announcement with ID ${announcementId} not found`,
      );
    }

    await this.prisma.announcementDismissal.upsert({
      where: { announcementId_userId: { announcementId, userId } },
      update: {},
      create: { announcementId, userId },
    });

    return { message: 'Announcement dismissed' };
  }
}

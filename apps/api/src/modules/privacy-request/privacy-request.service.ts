import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { assertStepUp } from 'src/lib/auth/step-up';
import { Cron } from '@nestjs/schedule';
import { Prisma, type DataSubjectRequest } from '@prisma/client';
import {
  DSR_CLOSED_STATUSES,
  DSR_KIND_LABELS,
  DSR_OPEN_STATUSES,
  OWNER_ROLES,
  PRIVACY_INTAKE_CLOSED_DAYS,
  PRIVACY_INTAKE_UNVERIFIED_HOURS,
  dsrClock,
  dsrDueAt,
  type DsrKind,
} from '@ocopus/domain';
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
import { writePlatformAudit } from 'src/lib/billing';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import { openText } from 'src/lib/crypto';
import { CronLock } from 'src/lib/locks';
import { openDsr } from 'src/lib/privacy';
import { TenantContext } from 'src/lib/tenant';
import { MailService } from 'src/modules/mail';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type {
  BusinessPrivacyRequestListQueryDto,
  CreateLoggedPrivacyRequestDto,
  LegalHoldResponseDto,
  PrivacyRequestDetailDto,
  PrivacyRequestListDto,
  PrivacyRequestListQueryDto,
  PrivacyRequestRowDto,
  SetLegalHoldDto,
  UpdatePrivacyRequestDto,
} from './dto/privacy-request.dto';
import { grievanceOfficerEmail, privacyAdminEmail } from './privacy-config';

export interface PrivacyActor {
  userId: string;
  /** The admin's session, for actions that need a recent step-up. */
  sessionId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** Owners see their own business's requests; null scope is Luna's admin. */
export type PrivacyScope = { restaurantId: string } | null;

const SORT = {
  createdAt: column('createdAt'),
  receivedAt: nullsLast('receivedAt'),
  dueAt: nullsLast('dueAt'),
} as const;

const DAY = 86_400_000;
const MAX_HOLD_YEARS = 10;

/**
 * The request ledger's staff side (compliance PR-4): the admin queue of every
 * request with its days remaining, the owners' queue of their guests'
 * requests, status changes, the 75 % deadline alert, and the super admin's
 * legal hold on a business (which stops the retention purge and offboarding).
 */
@Injectable()
export class PrivacyRequestService {
  private readonly logger = new Logger(PrivacyRequestService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  // ── Read ────────────────────────────────────────────────────────────

  async list(
    q: PrivacyRequestListQueryDto | BusinessPrivacyRequestListQueryDto = {},
    scope: PrivacyScope = null,
    now: Date = new Date(),
  ): Promise<PrivacyRequestListDto> {
    const p = offsetPage(q.page, q.limit, 25);
    const asOf = snapshotAt(q.asOf, now);
    const created = istDateRange(q.from, q.to);
    const search = searchText(q.search);
    const restaurantId =
      scope?.restaurantId ?? ('businessId' in q ? q.businessId : undefined);
    const clockWhere = this.clockWhere(q.clock, now);
    const where: Prisma.DataSubjectRequestWhereInput = {
      AND: [
        {
          ...(restaurantId ? { restaurantId } : {}),
          ...(q.status ? { status: q.status } : {}),
          ...(q.state === 'active'
            ? { status: { in: [...DSR_OPEN_STATUSES] } }
            : q.state === 'closed'
              ? { status: { in: [...DSR_CLOSED_STATUSES] } }
              : {}),
          ...(q.kind ? { kind: q.kind } : {}),
          ...(q.subjectKind ? { subjectKind: q.subjectKind } : {}),
          ...(q.channel ? { channel: q.channel } : {}),
          ...(q.regime ? { regime: q.regime } : {}),
          ...(created ? { createdAt: created } : {}),
          ...(search
            ? {
                OR: [
                  { reference: { equals: search, mode: 'insensitive' } },
                  { id: search },
                  { subjectId: search },
                ],
              }
            : {}),
        },
        ...(clockWhere ? [clockWhere] : []),
        // Owners never see a public request still waiting for its email check.
        ...(scope ? [{ status: { not: 'pending_verification' } }] : []),
        { createdAt: { lte: asOf } },
      ],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      SORT,
      'createdAt',
    ) as Prisma.DataSubjectRequestOrderByWithRelationInput[];
    const base: Prisma.DataSubjectRequestWhereInput = scope
      ? { restaurantId: scope.restaurantId }
      : {};

    const [rows, total, openCount, overdueCount] = await Promise.all([
      this.prisma.dataSubjectRequest.findMany({
        where,
        orderBy,
        skip: p.skip,
        take: p.limit,
        include: { restaurant: { select: { name: true } } },
      }),
      this.prisma.dataSubjectRequest.count({ where }),
      this.prisma.dataSubjectRequest.count({
        where: { ...base, status: { in: [...DSR_OPEN_STATUSES] } },
      }),
      this.prisma.dataSubjectRequest.count({
        where: {
          ...base,
          status: { in: [...DSR_OPEN_STATUSES] },
          dueAt: { lt: now },
        },
      }),
    ]);
    return {
      ...offsetResult(
        rows.map((r) => this.row(r, r.restaurant?.name ?? null, now)),
        total,
        p,
        asOf,
      ),
      openCount,
      overdueCount,
    };
  }

  /**
   * One request. The public form's contact details are opened for whoever
   * handles it (to reply), and that reading is audited.
   */
  async get(
    id: string,
    scope: PrivacyScope,
    actor: PrivacyActor,
    now: Date = new Date(),
  ): Promise<PrivacyRequestDetailDto> {
    const r = await this.load(id, scope);
    if (r.intake) {
      await this.auditRead(r, scope, actor);
    }
    return {
      ...this.row(r, r.restaurant?.name ?? null, now),
      auditRef: r.auditRef,
      contact: r.intake
        ? {
            email: openText(r.intake.emailEnc),
            name: openText(r.intake.nameEnc),
            message: openText(r.intake.messageEnc),
            restaurantHint: openText(r.intake.restaurantHintEnc),
            verifiedAt: r.intake.verifiedAt,
          }
        : null,
    };
  }

  // ── Write ───────────────────────────────────────────────────────────

  /** Admin: log a request that arrived outside the app (email, phone, post). */
  async logRequest(
    dto: CreateLoggedPrivacyRequestDto,
    actor: PrivacyActor,
    now: Date = new Date(),
  ): Promise<PrivacyRequestDetailDto> {
    if (dto.businessId) {
      const exists = await this.prisma.restaurant.findUnique({
        where: { id: dto.businessId },
        select: { id: true },
      });
      if (!exists) {
        throw new BadRequestException({
          code: 'PRIVACY_REQUEST_INVALID',
          message: 'No business with that id',
        });
      }
    }
    const receivedAt = dto.receivedAt ? new Date(dto.receivedAt) : now;
    if (receivedAt.getTime() > now.getTime() + 60_000) {
      throw new BadRequestException({
        code: 'PRIVACY_REQUEST_INVALID',
        message: 'A request cannot be received in the future',
      });
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await openDsr(
        tx,
        {
          subjectKind: dto.subjectKind,
          subjectId: dto.subjectId ?? null,
          restaurantId: dto.businessId ?? null,
          kind: dto.kind,
          channel: dto.channel as never,
          regime: dto.regime ?? 'dpdp',
          status: 'open',
          receivedAt,
          handledBy: actor.userId,
        },
        now,
      );
      await writePlatformAudit(tx, {
        actorUserId: actor.userId,
        action: 'privacy_request.logged',
        targetType: 'privacy_request',
        targetId: created.id,
        restaurantId: dto.businessId ?? null,
        after: {
          reference: created.reference,
          kind: dto.kind,
          channel: dto.channel,
          regime: created.regime,
        },
        ip: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
      });
      return created;
    });
    return this.get(row.id, null, actor, now);
  }

  /** Move a request along (start, close with a resolution, assign, switch regime). */
  async update(
    id: string,
    dto: UpdatePrivacyRequestDto,
    scope: PrivacyScope,
    actor: PrivacyActor,
    now: Date = new Date(),
  ): Promise<PrivacyRequestDetailDto> {
    const r = await this.load(id, scope);
    const isOpen = (DSR_OPEN_STATUSES as readonly string[]).includes(r.status);
    const invalid = (message: string) =>
      new BadRequestException({ code: 'PRIVACY_REQUEST_INVALID', message });
    if (!isOpen) throw invalid('This request is closed; it cannot change');
    const closing =
      dto.status &&
      (DSR_CLOSED_STATUSES as readonly string[]).includes(dto.status);
    if (closing && !dto.resolution) {
      throw invalid('Say how the request was resolved to close it');
    }
    if (dto.resolution && !closing) {
      throw invalid('A resolution is given only when closing');
    }
    // An owner can't switch a request out of the regime the person invoked.
    if (dto.regime && scope) throw invalid('Only Luna can change the regime');

    const data: Prisma.DataSubjectRequestUpdateInput = {};
    if (dto.status) data.status = dto.status;
    if (closing) {
      data.closedAt = now;
      data.resolution = dto.resolution;
    }
    if (dto.assignToMe || closing || dto.status === 'in_progress') {
      data.handledBy = actor.userId;
    }
    if (dto.regime && dto.regime !== r.regime && r.receivedAt) {
      data.regime = dto.regime;
      data.dueAt = dsrDueAt(r.receivedAt, dto.regime);
      data.alertSentAt = null;
    }

    await this.prisma.$transaction(async (tx) => {
      const res = await tx.dataSubjectRequest.updateMany({
        where: {
          id: r.id,
          status: { in: [...DSR_OPEN_STATUSES] },
          ...(scope ? { restaurantId: scope.restaurantId } : {}),
        },
        data: data as Prisma.DataSubjectRequestUpdateManyMutationInput,
      });
      if (res.count === 0) throw invalid('This request changed; reload it');
      const changes = {
        reference: r.reference,
        status: dto.status ?? null,
        resolution: dto.resolution ?? null,
        regime: dto.regime ?? null,
      };
      if (scope) {
        await tx.auditLog.create({
          data: {
            restaurantId: scope.restaurantId,
            userId: actor.userId,
            action: 'privacy_request.updated',
            resource: 'privacy_request',
            resourceId: r.id,
            details: changes as object,
            ipAddress: actor.ipAddress ?? undefined,
            userAgent: actor.userAgent ?? undefined,
          },
        });
      } else {
        await writePlatformAudit(tx, {
          actorUserId: actor.userId,
          action: 'privacy_request.updated',
          targetType: 'privacy_request',
          targetId: r.id,
          restaurantId: r.restaurantId,
          before: { status: r.status, regime: r.regime },
          after: changes,
          ip: actor.ipAddress ?? null,
          userAgent: actor.userAgent ?? null,
        });
      }
    });
    return this.get(r.id, scope, actor, now);
  }

  // ── Legal hold ──────────────────────────────────────────────────────

  /**
   * Set or clear `restaurants.legal_hold_until` (compliance PR-3 reads it:
   * no audit purge, no offboarding while it is in the future). Super admin
   * only (the controller); a platform audit row records the before and after
   * and the reason code.
   */
  async setLegalHold(
    businessId: string,
    dto: SetLegalHoldDto,
    actor: PrivacyActor,
    now: Date = new Date(),
  ): Promise<LegalHoldResponseDto> {
    // Setting or lifting a hold changes what retention may erase: a fresh
    // 2FA code on this session, like the other sensitive admin actions.
    await assertStepUp(
      this.prisma,
      actor.sessionId,
      'business.legal_hold',
      now,
    );
    const business = await this.prisma.restaurant.findUnique({
      where: { id: businessId },
      select: { id: true, legalHoldUntil: true },
    });
    if (!business) throw new NotFoundException('Business not found');
    let until: Date | null = null;
    if (dto.until !== null) {
      until = new Date(dto.until);
      const max = now.getTime() + MAX_HOLD_YEARS * 365 * DAY;
      if (until.getTime() <= now.getTime() || until.getTime() > max) {
        throw new BadRequestException({
          code: 'LEGAL_HOLD_INVALID',
          message: `A legal hold must end in the future and within ${MAX_HOLD_YEARS} years`,
        });
      }
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.restaurant.update({
        where: { id: businessId },
        data: { legalHoldUntil: until },
      });
      await writePlatformAudit(tx, {
        actorUserId: actor.userId,
        action: until
          ? 'business.legal_hold_set'
          : 'business.legal_hold_cleared',
        targetType: 'business',
        targetId: businessId,
        restaurantId: businessId,
        reason: dto.reason,
        before: {
          legalHoldUntil: business.legalHoldUntil?.toISOString() ?? null,
        },
        after: {
          legalHoldUntil: until?.toISOString() ?? null,
          reason: dto.reason,
        },
        ip: actor.ipAddress ?? null,
        userAgent: actor.userAgent ?? null,
      });
    });
    return { businessId, legalHoldUntil: until };
  }

  // ── The 75 % alert ──────────────────────────────────────────────────

  /**
   * Email the handler (or, for a guest's request, the restaurant's owners)
   * and Luna's privacy admin once 75 % of a request's window has gone. Once
   * per request (`alert_sent_at`); a regime change re-arms it. With
   * `MAIL_DELIVERY=off` the mail service suppresses the send and the alert
   * still counts as fired.
   */
  @Cron('20 * * * *')
  @CronLock('privacy-requests:alerts', { ttlMs: 50 * 60_000 })
  async scheduledAlerts(): Promise<number> {
    return TenantContext.runCrossTenant(() => this.sendDueAlerts(new Date()));
  }

  async sendDueAlerts(now: Date = new Date()): Promise<number> {
    const candidates = await this.prisma.dataSubjectRequest.findMany({
      where: {
        status: { in: [...DSR_OPEN_STATUSES] },
        alertSentAt: null,
        receivedAt: { not: null },
        dueAt: { not: null },
      },
      orderBy: { dueAt: 'asc' },
      take: 200,
      include: { restaurant: { select: { name: true } } },
    });
    let sent = 0;
    for (const r of candidates) {
      const clock = dsrClock(r, now);
      if (clock.state !== 'alert' && clock.state !== 'overdue') continue;
      try {
        await this.alert(
          r,
          r.restaurant?.name ?? null,
          clock.daysRemaining ?? 0,
        );
        await this.prisma.dataSubjectRequest.updateMany({
          where: { id: r.id, alertSentAt: null },
          data: { alertSentAt: now },
        });
        sent++;
      } catch (err) {
        this.logger.warn(
          `Privacy request ${r.reference}: alert not sent (${(err as Error).name})`,
        );
      }
    }
    if (sent) this.logger.log(`Privacy request alerts: ${sent} sent`);
    return sent;
  }

  private async alert(
    r: DataSubjectRequest,
    businessName: string | null,
    daysRemaining: number,
  ): Promise<void> {
    const due = r.dueAt ? r.dueAt.toISOString().slice(0, 10) : 'unknown';
    const kind = DSR_KIND_LABELS[r.kind as DsrKind] ?? r.kind;
    const late = daysRemaining < 0;
    const when = late
      ? `It was due on ${due} and is ${-daysRemaining} day(s) late.`
      : `It is due on ${due}, in ${daysRemaining} day(s).`;
    const handlerEmails = new Set<string>();
    let url = `${primaryFrontendUrl()}/admin/privacy-requests?q=${encodeURIComponent(r.reference)}`;
    if (r.restaurantId) {
      for (const e of await this.ownerEmails(r.restaurantId))
        handlerEmails.add(e);
      url = await this.ownerUrl(r.restaurantId, r.reference);
    } else if (r.handledBy) {
      const u = await this.prisma.user.findUnique({
        where: { id: r.handledBy },
        select: { email: true, anonymizedAt: true },
      });
      if (u?.email && !u.anonymizedAt) handlerEmails.add(u.email);
    }
    const notice = (audience: string) => ({
      subject: `${late ? 'Overdue' : 'Due soon'}: privacy request ${r.reference}`,
      preheader: when,
      heading: `Privacy request ${r.reference}`,
      paragraphs: [
        `A ${kind.toLowerCase()} request${businessName ? ` for ${businessName}` : ''} has used 75 % of the time the law allows to answer it. ${when}`,
        audience,
        'Answer it, or close it with the reason, from the requests list.',
      ],
      actions: [{ label: 'Open the request', url }],
    });
    for (const email of handlerEmails) {
      await this.mail.sendBillingNotice(
        email,
        notice(
          r.restaurantId
            ? 'Your business is the data fiduciary for its guests: you decide and reply.'
            : 'You are handling this request.',
        ),
      );
    }
    const admin = privacyAdminEmail(this.config);
    if (!handlerEmails.has(admin)) {
      await this.mail.sendBillingNotice(
        admin,
        notice('Sent to Luna’s privacy admin for every request at 75 %.'),
      );
    }
  }

  // ── What the public form kept ───────────────────────────────────────

  /**
   * Retention of the public form's sealed details (compliance PR-4): a
   * request never verified goes entirely after
   * {@link PRIVACY_INTAKE_UNVERIFIED_HOURS}; a closed one keeps the
   * requester's details {@link PRIVACY_INTAKE_CLOSED_DAYS} as proof of the
   * answer, then loses the name, message, restaurant hint and address (the
   * ledger row and the per-address index stay). Counts only in the log.
   */
  @Cron('40 3 * * *')
  @CronLock('privacy-requests:intake-retention', { ttlMs: 30 * 60_000 })
  async scheduledIntakeRetention(): Promise<{
    unverified: number;
    redacted: number;
  }> {
    return TenantContext.runCrossTenant(() => this.purgeIntakes(new Date()));
  }

  async purgeIntakes(
    now: Date = new Date(),
  ): Promise<{ unverified: number; redacted: number }> {
    const unverified = await this.prisma.dataSubjectRequest.deleteMany({
      where: {
        status: 'pending_verification',
        createdAt: {
          lt: new Date(
            now.getTime() - PRIVACY_INTAKE_UNVERIFIED_HOURS * 3_600_000,
          ),
        },
      },
    });
    const redacted = await this.prisma.privacyRequestIntake.updateMany({
      where: {
        emailEnc: { not: 'REDACTED' },
        request: {
          status: { in: [...DSR_CLOSED_STATUSES] },
          closedAt: {
            lt: new Date(now.getTime() - PRIVACY_INTAKE_CLOSED_DAYS * DAY),
          },
        },
      },
      data: {
        emailEnc: 'REDACTED',
        nameEnc: null,
        messageEnc: null,
        restaurantHintEnc: null,
      },
    });
    if (unverified.count || redacted.count) {
      this.logger.log(
        `Privacy intake retention: ${unverified.count} unverified deleted, ${redacted.count} closed redacted`,
      );
    }
    return { unverified: unverified.count, redacted: redacted.count };
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  private async load(id: string, scope: PrivacyScope) {
    const r = await this.prisma.dataSubjectRequest.findFirst({
      where: {
        id,
        ...(scope
          ? {
              restaurantId: scope.restaurantId,
              status: { not: 'pending_verification' },
            }
          : {}),
      },
      include: { intake: true, restaurant: { select: { name: true } } },
    });
    if (!r) {
      throw new NotFoundException({
        code: 'PRIVACY_REQUEST_NOT_FOUND',
        message: 'No such privacy request',
      });
    }
    return r;
  }

  private row(
    r: DataSubjectRequest,
    businessName: string | null,
    now: Date,
  ): PrivacyRequestRowDto {
    return {
      id: r.id,
      reference: r.reference,
      subjectKind: r.subjectKind,
      subjectId: r.subjectId,
      restaurantId: r.restaurantId,
      businessName,
      kind: r.kind,
      channel: r.channel,
      regime: r.regime,
      status: r.status,
      receivedAt: r.receivedAt,
      dueAt: r.dueAt,
      closedAt: r.closedAt,
      resolution: r.resolution,
      handledBy: r.handledBy,
      alertSentAt: r.alertSentAt,
      createdAt: r.createdAt,
      clock: dsrClock(r, now),
    };
  }

  /**
   * The `clock` filter as SQL over open rows: overdue = past due; alert =
   * at or past 75 % of the window but not due; on_track = before 75 %.
   * The 75 % point is `received_at + 0.75 * (due_at - received_at)`.
   */
  private clockWhere(
    clock: string | undefined,
    now: Date,
  ): Prisma.DataSubjectRequestWhereInput | null {
    if (!clock) return null;
    const open = { status: { in: [...DSR_OPEN_STATUSES] } };
    if (clock === 'overdue') return { ...open, dueAt: { lt: now } };
    // Both windows are whole days, so the alert point is due − 25 % of the
    // window: 7.5 days for GDPR, 22.5 days for DPDP.
    const alertFrom = (days: number) =>
      new Date(now.getTime() + days * 0.25 * DAY);
    const regimes = [
      { regime: 'gdpr', days: 30 },
      { regime: 'dpdp', days: 90 },
    ];
    if (clock === 'alert') {
      return {
        ...open,
        OR: regimes.map((g) => ({
          regime: g.regime,
          dueAt: { gte: now, lte: alertFrom(g.days) },
        })),
      };
    }
    return {
      ...open,
      OR: regimes.map((g) => ({
        regime: g.regime,
        dueAt: { gt: alertFrom(g.days) },
      })),
    };
  }

  /** Emails of a business's owners (record owner plus active owner members). */
  async ownerEmails(restaurantId: string): Promise<string[]> {
    const business = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { ownerId: true },
    });
    const members = await this.prisma.businessUser.findMany({
      where: {
        restaurantId,
        status: 'active',
        role: { in: [...OWNER_ROLES] },
      },
      select: { userId: true },
    });
    const ids = [
      ...new Set([business?.ownerId, ...members.map((m) => m.userId)]),
    ].filter((v): v is string => !!v);
    if (ids.length === 0) return [];
    const users = await this.prisma.user.findMany({
      where: {
        id: { in: ids },
        anonymizedAt: null,
        NOT: [
          { email: { endsWith: '@redacted.local' } },
          { email: { endsWith: '@deleted.invalid' } },
        ],
      },
      select: { email: true },
    });
    return users.map((u) => u.email);
  }

  /** The owner’s requests screen, Settings › Privacy requests. */
  async ownerUrl(restaurantId: string, reference: string): Promise<string> {
    const b = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: { slug: true, type: true },
    });
    const base = primaryFrontendUrl();
    if (!b) return base;
    return `${base}/${b.type}/${b.slug}/settings/privacy-requests?q=${encodeURIComponent(reference)}`;
  }

  private async auditRead(
    r: DataSubjectRequest,
    scope: PrivacyScope,
    actor: PrivacyActor,
  ): Promise<void> {
    if (scope) {
      await this.prisma.auditLog.create({
        data: {
          restaurantId: scope.restaurantId,
          userId: actor.userId,
          action: 'privacy_request.contact_viewed',
          resource: 'privacy_request',
          resourceId: r.id,
          details: { reference: r.reference } as object,
          ipAddress: actor.ipAddress ?? undefined,
          userAgent: actor.userAgent ?? undefined,
        },
      });
      return;
    }
    await writePlatformAudit(this.prisma, {
      actorUserId: actor.userId,
      action: 'privacy_request.contact_viewed',
      targetType: 'privacy_request',
      targetId: r.id,
      restaurantId: r.restaurantId,
      after: { reference: r.reference },
      ip: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    });
  }

  /** For the intake routing: where Luna's own requests go. */
  grievanceEmail(): string {
    return grievanceOfficerEmail(this.config);
  }
}

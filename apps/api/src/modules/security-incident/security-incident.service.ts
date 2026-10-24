import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type SecurityIncident } from '@prisma/client';
import {
  INCIDENT_CATEGORIES,
  INCIDENT_DATA_CATEGORIES,
  OWNER_ROLES,
  incidentClocks,
  incidentReference,
  type IncidentCategory,
  type IncidentClock,
  type IncidentDataCategory,
} from '@ocopus/domain';
import { randomUUID } from 'crypto';
import {
  column,
  istDateRange,
  offsetPage,
  offsetResult,
  searchText,
  snapshotAt,
  sortOrderBy,
} from 'src/lib/admin-list';
import { writePlatformAudit, type AuditRecord } from 'src/lib/billing';
import { scrubContactDetails } from 'src/lib/common/utils/audit-redaction.util';
import { MailConfigService, MailService } from 'src/modules/mail';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import type {
  CreateSecurityIncidentDto,
  SecurityIncidentDetailDto,
  SecurityIncidentListDto,
  SecurityIncidentListQueryDto,
  SecurityIncidentRowDto,
  TenantNoticeDto,
  TenantNoticePreviewDto,
  TenantNoticeResultDto,
  UpdateSecurityIncidentDto,
} from './dto/security-incident.dto';

export interface IncidentActor {
  adminId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

const SORT = {
  createdAt: column('createdAt'),
  awareAt: column('awareAt'),
  detectedAt: column('detectedAt'),
  severity: column('severity'),
} as const;

/** Timestamps the console may set or clear (null) on an incident. */
const TIMESTAMP_FIELDS = [
  'occurredAt',
  'detectedAt',
  'awareAt',
  'containedAt',
  'certInReportedAt',
  'boardIntimatedAt',
  'boardReportAt',
  'tenantsNotifiedAt',
  'usersNotifiedAt',
] as const;

type IncidentRow = SecurityIncident;

const date = (v: string) => new Date(v);
/** Register free text: no emails or phone numbers (runbook §5.1). */
const clean = (v: string) => scrubContactDetails(v, 4000);
const cleanOrNull = (v: string | null | undefined) =>
  v == null ? null : clean(v);
const isoOrNull = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Plain rendering of an instant for the notice (IST, as owners read it). */
function ist(d: Date | null | undefined): string {
  if (!d) return 'not yet known';
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d)} IST`;
}

/**
 * The breach register (compliance PR-6, docs/compliance/incident-runbook.md):
 * incidents with their legal clocks, and the tool that tells every owner of
 * an affected business. Super admin only (the controller); every change is a
 * platform audit row with field names and timestamps, never free text.
 */
@Injectable()
export class SecurityIncidentService {
  private readonly logger = new Logger(SecurityIncidentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly mailConfig: MailConfigService,
    private readonly config: ConfigService,
  ) {}

  // ── Read ────────────────────────────────────────────────────────────

  async list(
    q: SecurityIncidentListQueryDto = {},
    now: Date = new Date(),
  ): Promise<SecurityIncidentListDto> {
    const p = offsetPage(q.page, q.limit, 25);
    const asOf = snapshotAt(q.asOf, now);
    const created = istDateRange(q.from, q.to);
    const search = searchText(q.search);
    const where: Prisma.SecurityIncidentWhereInput = {
      AND: [
        {
          ...(q.status ? { status: q.status } : {}),
          ...(q.severity ? { severity: q.severity } : {}),
          ...(q.drill ? { drill: q.drill === 'true' } : {}),
          ...(q.businessId
            ? { affectedBusinessIds: { has: q.businessId } }
            : {}),
          ...(created ? { createdAt: created } : {}),
          ...(search
            ? {
                OR: [
                  { reference: { equals: search, mode: 'insensitive' } },
                  { id: search },
                  { title: { contains: search, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        { createdAt: { lte: asOf } },
      ],
    };
    const orderBy = sortOrderBy(
      q.sortBy,
      q.sortOrder,
      SORT,
      'createdAt',
    ) as Prisma.SecurityIncidentOrderByWithRelationInput[];

    const [rows, total, openCount] = await Promise.all([
      this.prisma.securityIncident.findMany({
        where,
        orderBy,
        skip: p.skip,
        take: p.limit,
      }),
      this.prisma.securityIncident.count({ where }),
      this.prisma.securityIncident.count({
        where: { status: { not: 'closed' }, drill: false },
      }),
    ]);

    return {
      ...offsetResult(
        rows.map((r) => this.row(r, now)),
        total,
        p,
        asOf,
      ),
      openCount,
    };
  }

  async get(
    id: string,
    now: Date = new Date(),
  ): Promise<SecurityIncidentDetailDto> {
    const incident = await this.prisma.securityIncident.findUnique({
      where: { id },
      include: { notices: { orderBy: { createdAt: 'desc' }, take: 500 } },
    });
    if (!incident) throw new NotFoundException('Incident not found');
    const names = await this.businessNames([
      ...incident.affectedBusinessIds,
      ...incident.notices.map((n) => n.businessId),
    ]);
    return {
      ...this.fields(incident),
      affectedBusinesses: incident.affectedBusinessIds.map((bid) => ({
        id: bid,
        name: names.get(bid) ?? null,
      })),
      clocks: this.clocks(incident, now),
      notices: incident.notices.map((n) => ({
        id: n.id,
        businessId: n.businessId,
        // deprecated wire name until FND-3
        restaurantId: n.businessId,
        businessName: names.get(n.businessId) ?? null,
        userId: n.userId,
        status: n.status,
        error: n.error,
        createdAt: n.createdAt,
      })),
    };
  }

  // ── Write ───────────────────────────────────────────────────────────

  async create(
    dto: CreateSecurityIncidentDto,
    actor: IncidentActor,
  ): Promise<SecurityIncidentDetailDto> {
    const detectedAt = date(dto.detectedAt);
    const awareAt = date(dto.awareAt);
    this.assertOrder(detectedAt, awareAt);
    const affected = await this.knownBusinesses(dto.affectedBusinessIds ?? []);
    const id = randomUUID();

    await this.prisma.$transaction(async (tx) => {
      await tx.securityIncident.create({
        data: {
          id,
          reference: incidentReference(awareAt, id),
          title: clean(dto.title),
          severity: dto.severity,
          category: dto.category,
          lunaRole: dto.lunaRole,
          personalData: dto.personalData ?? dto.lunaRole !== 'none',
          summary: cleanOrNull(dto.summary),
          occurredAt: dto.occurredAt ? date(dto.occurredAt) : null,
          detectedAt,
          awareAt,
          affectedBusinessIds: affected,
          affectedUserCount: dto.affectedUserCount ?? null,
          affectedGuestCount: dto.affectedGuestCount ?? null,
          dataCategories: dto.dataCategories ?? [],
          drill: dto.drill ?? false,
          createdBy: actor.adminId,
        },
      });
      await this.audit(tx, actor, 'security_incident.created', id, null, {
        severity: dto.severity,
        category: dto.category,
        lunaRole: dto.lunaRole,
        drill: dto.drill ?? false,
        affectedBusinesses: affected.length,
      });
    });
    return this.get(id);
  }

  async update(
    id: string,
    dto: UpdateSecurityIncidentDto,
    actor: IncidentActor,
  ): Promise<SecurityIncidentDetailDto> {
    const current = await this.prisma.securityIncident.findUnique({
      where: { id },
    });
    if (!current) throw new NotFoundException('Incident not found');

    const data: Prisma.SecurityIncidentUpdateInput = {};
    const changed: string[] = [];
    const set = <K extends keyof Prisma.SecurityIncidentUpdateInput>(
      key: K,
      value: Prisma.SecurityIncidentUpdateInput[K],
    ) => {
      data[key] = value;
      changed.push(key);
    };

    if (dto.title !== undefined) set('title', clean(dto.title));
    if (dto.severity !== undefined) set('severity', dto.severity);
    if (dto.category !== undefined) set('category', dto.category);
    if (dto.lunaRole !== undefined) set('lunaRole', dto.lunaRole);
    if (dto.personalData !== undefined) set('personalData', dto.personalData);
    if (dto.summary !== undefined) set('summary', cleanOrNull(dto.summary));
    if (dto.certInReference !== undefined)
      set('certInReference', dto.certInReference);
    if (dto.affectedUserCount !== undefined)
      set('affectedUserCount', dto.affectedUserCount);
    if (dto.affectedGuestCount !== undefined)
      set('affectedGuestCount', dto.affectedGuestCount);
    if (dto.dataCategories !== undefined)
      set('dataCategories', dto.dataCategories);
    if (dto.affectedBusinessIds !== undefined)
      set(
        'affectedBusinessIds',
        await this.knownBusinesses(dto.affectedBusinessIds),
      );
    for (const f of TIMESTAMP_FIELDS) {
      const v = dto[f];
      if (v === undefined) continue;
      if (v === null && (f === 'detectedAt' || f === 'awareAt')) {
        throw new BadRequestException({
          code: 'INCIDENT_INVALID',
          message: `${f} can't be cleared`,
        });
      }
      set(f, v === null ? null : date(v));
    }
    this.assertOrder(
      dto.detectedAt ? date(dto.detectedAt) : current.detectedAt,
      dto.awareAt ? date(dto.awareAt) : current.awareAt,
    );

    if (dto.status !== undefined && dto.status !== current.status) {
      set('status', dto.status);
      const notes =
        dto.closureNotes !== undefined
          ? dto.closureNotes
          : current.closureNotes;
      if (dto.status === 'closed') {
        if (!notes) {
          throw new BadRequestException({
            code: 'INCIDENT_INVALID',
            message:
              'Add closure notes (root cause and follow-ups) to close an incident',
          });
        }
        set('closedAt', new Date());
      } else if (current.status === 'closed') {
        set('closedAt', null);
      }
      if (
        dto.status === 'contained' &&
        !current.containedAt &&
        dto.containedAt === undefined
      ) {
        set('containedAt', new Date());
      }
    }
    if (dto.closureNotes !== undefined)
      set('closureNotes', cleanOrNull(dto.closureNotes));

    if (changed.length === 0) return this.get(id);

    await this.prisma.$transaction(async (tx) => {
      await tx.securityIncident.update({ where: { id }, data });
      const after: AuditRecord = { fields: changed };
      if (dto.status) after.status = dto.status;
      for (const f of TIMESTAMP_FIELDS) {
        if (dto[f] !== undefined) after[f] = dto[f] ?? null;
      }
      await this.audit(
        tx,
        actor,
        'security_incident.updated',
        id,
        { status: current.status },
        after,
      );
    });
    return this.get(id);
  }

  // ── Tenant notice ───────────────────────────────────────────────────

  /** The owners' email as it would go out, and who it would reach. */
  async previewTenantNotice(
    id: string,
    dto: TenantNoticeDto,
  ): Promise<TenantNoticePreviewDto> {
    const incident = await this.load(id);
    const plan = await this.recipients(incident);
    const sample = plan[0];
    const notice = this.tenantNotice(
      incident,
      dto,
      sample?.businessName ?? '{business}',
    );
    return {
      subject: notice.subject,
      text: [notice.heading, '', ...notice.paragraphs].join('\n\n'),
      businesses: new Set(plan.map((r) => r.businessId)).size,
      recipients: plan.filter((r) => r.userId && !r.alreadySent).length,
      alreadySent: plan.filter((r) => r.alreadySent).length,
    };
  }

  /**
   * Email every owner of every affected business the processor notice
   * (runbook §6.3). One `security_incident_notices` row per owner (user id
   * and status, no address); an owner already sent this incident's notice is
   * skipped, so a retry after a partial failure only reaches the rest. A
   * drill, or MAIL_DELIVERY=off, records `suppressed` and sends nothing.
   */
  async sendTenantNotice(
    id: string,
    dto: TenantNoticeDto,
    actor: IncidentActor,
  ): Promise<TenantNoticeResultDto> {
    const incident = await this.load(id);
    if (incident.affectedBusinessIds.length === 0) {
      throw new BadRequestException({
        code: 'INCIDENT_INVALID',
        message: 'Add the affected businesses before notifying their owners',
      });
    }
    const plan = await this.recipients(incident);
    const counts = {
      sent: 0,
      suppressed: 0,
      failed: 0,
      skipped: 0,
      noRecipient: 0,
    };
    const rows: Prisma.SecurityIncidentNoticeCreateManyInput[] = [];

    for (const r of plan) {
      if (r.alreadySent) {
        counts.skipped++;
        continue;
      }
      const base = {
        incidentId: incident.id,
        businessId: r.businessId,
        userId: r.userId,
        sentBy: actor.adminId,
      };
      if (!r.userId || !r.email) {
        counts.noRecipient++;
        rows.push({ ...base, status: 'no_recipient' });
        continue;
      }
      if (incident.drill) {
        counts.suppressed++;
        rows.push({ ...base, status: 'suppressed', error: 'DRILL' });
        continue;
      }
      try {
        const res = await this.mail.sendSecurityNotice(
          r.email,
          this.tenantNotice(incident, dto, r.businessName ?? 'your business'),
        );
        if (res.suppressed) {
          counts.suppressed++;
          rows.push({
            ...base,
            status: 'suppressed',
            error: 'MAIL_DELIVERY_OFF',
          });
        } else {
          counts.sent++;
          rows.push({ ...base, status: 'sent' });
        }
      } catch (err) {
        counts.failed++;
        const code =
          err instanceof Error && err.name === 'MailQuotaPausedError'
            ? 'MAIL_QUOTA_PAUSED'
            : 'MAIL_SEND_FAILED';
        rows.push({ ...base, status: 'failed', error: code });
        this.logger.warn(
          `Incident ${incident.reference}: notice to an owner of ${r.businessId} failed (${code})`,
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      if (rows.length) {
        await tx.securityIncidentNotice.createMany({ data: rows });
      }
      if (
        (counts.sent > 0 || counts.suppressed > 0) &&
        !incident.tenantsNotifiedAt
      ) {
        await tx.securityIncident.update({
          where: { id: incident.id },
          data: { tenantsNotifiedAt: new Date() },
        });
      }
      await this.audit(
        tx,
        actor,
        'security_incident.tenants_notified',
        incident.id,
        null,
        {
          ...counts,
          drill: incident.drill,
        },
      );
    });

    return { ...counts, incident: await this.get(incident.id) };
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  private async load(id: string): Promise<IncidentRow> {
    const incident = await this.prisma.securityIncident.findUnique({
      where: { id },
    });
    if (!incident) throw new NotFoundException('Incident not found');
    return incident;
  }

  /**
   * Every owner of every affected business: the business's `ownerId` plus
   * active owner-role memberships, minus anonymised accounts. A business
   * with no reachable owner still gets a `no_recipient` row so the gap shows.
   */
  private async recipients(incident: IncidentRow) {
    const businesses = await this.prisma.business.findMany({
      where: { id: { in: incident.affectedBusinessIds } },
      select: { id: true, name: true, ownerId: true },
    });
    const members = await this.prisma.businessUser.findMany({
      where: {
        businessId: { in: incident.affectedBusinessIds },
        status: 'active',
        role: { in: [...OWNER_ROLES] },
      },
      select: { businessId: true, userId: true },
    });
    const sent = await this.prisma.securityIncidentNotice.findMany({
      where: { incidentId: incident.id, status: 'sent' },
      select: { businessId: true, userId: true },
    });
    const sentKeys = new Set(sent.map((s) => `${s.businessId}:${s.userId}`));

    const ownerIds = new Map<string, Set<string>>();
    for (const b of businesses) ownerIds.set(b.id, new Set([b.ownerId]));
    for (const m of members) ownerIds.get(m.businessId)?.add(m.userId);

    const userIds = [...new Set([...ownerIds.values()].flatMap((s) => [...s]))];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: {
            id: { in: userIds },
            anonymizedAt: null,
            // Erased (PR-1 tombstone) or admin-deleted accounts keep a
            // placeholder address: they are nobody to tell.
            NOT: [
              { email: { endsWith: '@redacted.local' } },
              { email: { endsWith: '@deleted.invalid' } },
            ],
          },
          select: { id: true, email: true },
        })
      : [];
    const emailOf = new Map(users.map((u) => [u.id, u.email] as const));

    const plan: Array<{
      businessId: string;
      businessName: string | null;
      userId: string | null;
      email: string | null;
      alreadySent: boolean;
    }> = [];
    for (const b of businesses) {
      const reachable = [...(ownerIds.get(b.id) ?? [])].filter((u) =>
        emailOf.get(u),
      );
      if (reachable.length === 0) {
        plan.push({
          businessId: b.id,
          businessName: b.name,
          userId: null,
          email: null,
          alreadySent: false,
        });
        continue;
      }
      for (const userId of reachable) {
        plan.push({
          businessId: b.id,
          businessName: b.name,
          userId,
          email: emailOf.get(userId) ?? null,
          alreadySent: sentKeys.has(`${b.id}:${userId}`),
        });
      }
    }
    return plan;
  }

  /**
   * The processor notice to a restaurant owner (runbook §6.3). Luna is the
   * restaurant's processor for guest data, so this gives the owner — the
   * fiduciary — what they need for their own Rule 7 notices: what happened,
   * when, which data, what we did, what they can do, who to ask.
   */
  private tenantNotice(
    incident: IncidentRow,
    dto: TenantNoticeDto,
    businessName: string,
  ) {
    const categories = incident.dataCategories.length
      ? incident.dataCategories
          .map((c) => INCIDENT_DATA_CATEGORIES[c as IncidentDataCategory] ?? c)
          .join('; ')
      : 'still being established';
    const kind =
      INCIDENT_CATEGORIES[incident.category as IncidentCategory] ??
      incident.category;
    const contact =
      this.config.get<string>('SECURITY_CONTACT_EMAIL') ||
      this.mailConfig.supportEmail;
    const appName = this.mailConfig.appName;
    const paragraphs = [
      `We are writing to tell you about a security incident at ${appName} that affects data we hold for ${businessName}. Our reference is ${incident.reference}; please quote it in any reply.`,
      `What happened: ${kind}.${incident.summary ? ` ${incident.summary}` : ''}`,
      `When: it began ${ist(incident.occurredAt)}, we detected it ${ist(incident.detectedAt)} and confirmed it ${ist(incident.awareAt)}.`,
      `Data involved: ${categories}.${incident.affectedGuestCount != null ? ` About ${incident.affectedGuestCount} guest records across the affected businesses.` : ''}`,
      `What we have done: ${clean(dto.measures)}`,
      ...(dto.recommendedSteps
        ? [`What you and your guests can do: ${clean(dto.recommendedSteps)}`]
        : []),
      `For your guests' data, ${businessName} is the data fiduciary and ${appName} is your data processor. Depending on what was affected, you may need to tell your guests and, once the DPDP Rules apply, the Data Protection Board. We will give you whatever facts you need for that and will keep you updated as we learn more.`,
      `Questions: reply to this email or write to ${contact}.`,
    ];
    return {
      subject: `Security notice for ${businessName} (${incident.reference})`,
      preheader: `A security incident affecting data we hold for ${businessName}`,
      heading: `Security notice: ${incident.reference}`,
      paragraphs,
      actions: [],
    };
  }

  private row(r: IncidentRow, now: Date): SecurityIncidentRowDto {
    const clocks = this.clocks(r, now);
    const running = clocks
      .filter((c) => c.state === 'due' || c.state === 'overdue')
      .sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''));
    return {
      id: r.id,
      reference: r.reference,
      title: r.title,
      severity: r.severity,
      status: r.status,
      category: r.category,
      lunaRole: r.lunaRole,
      personalData: r.personalData,
      drill: r.drill,
      detectedAt: r.detectedAt,
      awareAt: r.awareAt,
      affectedBusinessCount: r.affectedBusinessIds.length,
      createdAt: r.createdAt,
      nextClock: r.status === 'closed' ? null : (running[0] ?? null),
      overdueClocks:
        r.status === 'closed'
          ? 0
          : clocks.filter((c) => c.state === 'overdue').length,
    };
  }

  private fields(r: IncidentRow) {
    return {
      id: r.id,
      reference: r.reference,
      title: r.title,
      severity: r.severity,
      status: r.status,
      category: r.category,
      lunaRole: r.lunaRole,
      personalData: r.personalData,
      drill: r.drill,
      summary: r.summary,
      occurredAt: r.occurredAt,
      detectedAt: r.detectedAt,
      awareAt: r.awareAt,
      containedAt: r.containedAt,
      certInReportedAt: r.certInReportedAt,
      certInReference: r.certInReference,
      boardIntimatedAt: r.boardIntimatedAt,
      boardReportAt: r.boardReportAt,
      tenantsNotifiedAt: r.tenantsNotifiedAt,
      usersNotifiedAt: r.usersNotifiedAt,
      affectedUserCount: r.affectedUserCount,
      affectedGuestCount: r.affectedGuestCount,
      dataCategories: r.dataCategories,
      closedAt: r.closedAt,
      closureNotes: r.closureNotes,
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  private clocks(r: IncidentRow, now: Date): IncidentClock[] {
    return incidentClocks(
      {
        detectedAt: r.detectedAt,
        awareAt: r.awareAt,
        lunaRole: r.lunaRole,
        personalData: r.personalData,
        certInReportedAt: isoOrNull(r.certInReportedAt),
        tenantsNotifiedAt: isoOrNull(r.tenantsNotifiedAt),
        boardIntimatedAt: isoOrNull(r.boardIntimatedAt),
        boardReportAt: isoOrNull(r.boardReportAt),
        usersNotifiedAt: isoOrNull(r.usersNotifiedAt),
      },
      now,
    );
  }

  private assertOrder(detectedAt: Date, awareAt: Date) {
    if (awareAt.getTime() < detectedAt.getTime()) {
      throw new BadRequestException({
        code: 'INCIDENT_INVALID',
        message: 'Confirmed can’t be before detected',
      });
    }
  }

  /** Only ids that are real businesses; unknown ids are refused, not kept. */
  private async knownBusinesses(ids: string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const found = await this.prisma.business.findMany({
      where: { id: { in: unique } },
      select: { id: true },
    });
    if (found.length !== unique.length) {
      const known = new Set(found.map((f) => f.id));
      throw new BadRequestException({
        code: 'INCIDENT_INVALID',
        message: `Unknown business ids: ${unique.filter((i) => !known.has(i)).join(', ')}`,
      });
    }
    return unique;
  }

  private async businessNames(ids: string[]) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map<string, string>();
    const rows = await this.prisma.business.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name] as const));
  }

  private audit(
    tx: Prisma.TransactionClient,
    actor: IncidentActor,
    action: string,
    id: string,
    before: AuditRecord | null,
    after: AuditRecord,
  ) {
    return writePlatformAudit(tx, {
      actorUserId: actor.adminId,
      action,
      targetType: 'security_incident',
      targetId: id,
      before,
      after,
      ip: actor.ipAddress ?? null,
      userAgent: actor.userAgent ?? null,
    });
  }
}

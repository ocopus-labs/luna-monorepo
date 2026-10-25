import { withLegacyBusinessId } from 'src/lib/common/utils/legacy-business-id.util';
import { EMAIL_COPY } from 'src/lib/i18n/email-copy';
import { dateLocaleOf, pick } from 'src/lib/i18n/locale';
import {
  loadAccountLocale,
  type AccountLocaleReader,
} from 'src/lib/i18n/recipients';
import {
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { DataExportJob } from '@prisma/client';
import {
  DATA_EXPORT_LINK_HOURS,
  RETENTION,
  SUBPROCESSORS,
} from '@ocopus/domain';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { openBillingField, writePlatformAudit } from 'src/lib/billing';
import { generateCsv } from 'src/lib/common/utils/csv.util';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import { decryptField, encryptField } from 'src/lib/crypto';
import { CronLock } from 'src/lib/locks';
import {
  auditRef,
  buildZip,
  closeDsr,
  openDsr,
  truncateIp,
  type ZipEntry,
} from 'src/lib/privacy';
import { TenantContext } from 'src/lib/tenant';
import { MailService } from 'src/modules/mail';
import { PrismaService } from 'src/modules/prisma';

const HOUR = 3_600_000;
/** A queued job no worker picked up in this long is retried (restart). */
const STALE_QUEUED_MS = 5 * 60_000;
/** Cap per section, so one export can't hold the pool for minutes. */
const MAX_ROWS = 10_000;

export interface DataExportJobView {
  id: string;
  status: string;
  createdAt: Date;
  completedAt: Date | null;
  expiresAt: Date | null;
  downloadedAt: Date | null;
  sizeBytes: number | null;
  error: string | null;
}

export interface ExportRequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

function view(j: DataExportJob): DataExportJobView {
  return {
    id: j.id,
    status: j.status,
    createdAt: j.createdAt,
    completedAt: j.completedAt,
    expiresAt: j.expiresAt,
    downloadedAt: j.downloadedAt,
    sizeBytes: j.sizeBytes,
    error: j.error,
  };
}

/** Rows of a section → CSV, one column per key (nested values as JSON). */
function sectionCsv(rows: readonly Record<string, unknown>[]): string {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return generateCsv(
    headers,
    rows.map((r) => headers.map((h) => r[h])),
  );
}

/**
 * The staff data export (GDPR Art. 15 and 20, DPDP s.11; compliance PR-4,
 * export v2). Asking starts a background job that builds a ZIP of one JSON
 * document plus a CSV per list, stores it encrypted, and emails a link that
 * works for {@link DATA_EXPORT_LINK_HOURS} hours, only for the signed-in
 * owner of the export and only with the link's token. Every step is in the
 * ledger (`data_subject_requests`) and the platform audit log.
 *
 * What it never contains: session tokens, password hashes, TOTP secrets,
 * API key hashes or prefixes (names and scopes only), push endpoints or keys
 * (device labels only), device public keys, and full IP addresses (the
 * network only, `truncateIp`).
 */
@Injectable()
export class DataExportService implements OnModuleDestroy {
  private readonly logger = new Logger(DataExportService.name);
  private readonly running = new Set<string>();
  private destroyed = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {}

  onModuleDestroy(): void {
    this.destroyed = true;
  }

  // ── Requests ────────────────────────────────────────────────────────

  /**
   * Start an export, or return the one already being prepared. The ZIP is
   * built after the response (`setImmediate`); a restart in between is
   * picked up by {@link maintain}.
   */
  async requestExport(
    userId: string,
    ctx: ExportRequestContext = {},
  ): Promise<{ job: DataExportJobView; reused: boolean }> {
    const pending = await this.prisma.dataExportJob.findFirst({
      where: { userId, status: { in: ['queued', 'running'] } },
      orderBy: { createdAt: 'desc' },
    });
    if (pending) return { job: view(pending), reused: true };

    const job = await this.prisma.$transaction(async (tx) => {
      const request = await openDsr(tx, {
        subjectKind: 'staff',
        subjectId: userId,
        kind: 'access',
        channel: 'self_service',
        status: 'in_progress',
      });
      const created = await tx.dataExportJob.create({
        data: { userId, requestId: request.id, status: 'queued' },
      });
      await tx.dataSubjectRequest.update({
        where: { id: request.id },
        data: { auditRef: auditRef('data_export_jobs', created.id) },
      });
      await writePlatformAudit(tx, {
        actorUserId: userId,
        action: 'account.data_export_requested',
        targetType: 'user',
        targetId: userId,
        after: { jobId: created.id, request: request.reference },
        ip: truncateIp(ctx.ipAddress ?? null),
        userAgent: ctx.userAgent ?? null,
      });
      return created;
    });
    setImmediate(() => {
      void this.run(job.id).catch(() => undefined);
    });
    return { job: view(job), reused: false };
  }

  /** The user's newest export, for the privacy screen. */
  async latest(userId: string): Promise<DataExportJobView | null> {
    const job = await this.prisma.dataExportJob.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    });
    return job ? view(job) : null;
  }

  /**
   * The ZIP, for its owner holding the emailed token. Wrong user, wrong id
   * and wrong token are one 404; an expired link is 410 and a job still
   * being built 409.
   */
  async download(
    userId: string,
    jobId: string,
    token: string,
    ctx: ExportRequestContext = {},
    now: Date = new Date(),
  ): Promise<{ filename: string; data: Buffer }> {
    const job = await this.prisma.dataExportJob.findFirst({
      where: { id: jobId, userId },
    });
    const notFound = () =>
      new NotFoundException({
        code: 'DATA_EXPORT_NOT_FOUND',
        message: 'No such export for this account',
      });
    if (!job || !job.tokenHash || !token) throw notFound();
    const given = Buffer.from(sha256(token), 'hex');
    const stored = Buffer.from(job.tokenHash, 'hex');
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) {
      throw notFound();
    }
    if (
      job.status === 'expired' ||
      !job.expiresAt ||
      job.expiresAt.getTime() <= now.getTime()
    ) {
      throw new GoneException({
        code: 'DATA_EXPORT_EXPIRED',
        message: 'This link has expired. Ask for a new export.',
      });
    }
    if (job.status !== 'ready' || !job.contentEnc) {
      throw new ConflictException({
        code: 'DATA_EXPORT_NOT_READY',
        message: 'This export is not ready',
        details: { status: job.status },
      });
    }
    const data = Buffer.from(decryptField(job.contentEnc), 'base64');
    await this.prisma.$transaction(async (tx) => {
      await tx.dataExportJob.update({
        where: { id: job.id },
        data: { downloadedAt: now },
      });
      await writePlatformAudit(tx, {
        actorUserId: userId,
        action: 'account.data_export_downloaded',
        targetType: 'user',
        targetId: userId,
        after: { jobId: job.id },
        ip: truncateIp(ctx.ipAddress ?? null),
        userAgent: ctx.userAgent ?? null,
      });
    });
    const day = job.createdAt.toISOString().slice(0, 10);
    return { filename: `luna-account-data-${day}.zip`, data };
  }

  // ── The job ─────────────────────────────────────────────────────────

  /**
   * Build one export: claim it (queued → running), write the ZIP, mint the
   * link token, store the encrypted file, email the link, close the ledger
   * row. A failure marks the job `failed` with a code and leaves the ledger
   * request open, so the admin view shows it with its clock.
   */
  async run(jobId: string, now: Date = new Date()): Promise<void> {
    if (this.running.has(jobId) || this.destroyed) return;
    this.running.add(jobId);
    try {
      const claimed = await this.prisma.dataExportJob.updateMany({
        where: { id: jobId, status: 'queued' },
        data: { status: 'running' },
      });
      if (claimed.count === 0) return;
      const job = await this.prisma.dataExportJob.findUniqueOrThrow({
        where: { id: jobId },
      });
      try {
        const doc = await this.generateExport(job.userId);
        const zip = buildZip(this.entries(doc), now);
        const token = randomBytes(32).toString('base64url');
        const expiresAt = new Date(
          now.getTime() + DATA_EXPORT_LINK_HOURS * HOUR,
        );
        await this.prisma.dataExportJob.update({
          where: { id: jobId },
          data: {
            status: 'ready',
            tokenHash: sha256(token),
            contentEnc: encryptField(zip.toString('base64')),
            sizeBytes: zip.length,
            completedAt: now,
            expiresAt,
          },
        });
        await this.emailLink(job.userId, jobId, token, expiresAt);
        if (job.requestId) {
          await closeDsr(this.prisma, job.requestId, {
            status: 'completed',
            resolution: 'fulfilled',
            handledBy: null,
            auditRef: auditRef('data_export_jobs', jobId),
          });
        }
      } catch (err) {
        const code =
          err instanceof Error && err.name === 'MailQuotaPausedError'
            ? 'MAIL_QUOTA_PAUSED'
            : 'EXPORT_BUILD_FAILED';
        await this.prisma.dataExportJob.update({
          where: { id: jobId },
          data: { status: 'failed', error: code },
        });
        this.logger.error(
          `Data export ${jobId} failed (${code}): ${(err as Error).name}`,
        );
      }
    } finally {
      this.running.delete(jobId);
    }
  }

  private async emailLink(
    userId: string,
    jobId: string,
    token: string,
    expiresAt: Date,
  ): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, name: true },
    });
    if (!user?.email) return;
    // The token rides in the fragment, which browsers never send to a
    // server: the public hop page moves it into this tab and the download is
    // a POST with the token in the body (no token in any request URL).
    const url = `${primaryFrontendUrl()}/export-link/${jobId}#token=${encodeURIComponent(token)}`;
    // In the person's language (i18n PR 5); the expiry in UTC either way.
    const lang = await loadAccountLocale(
      this.prisma as unknown as AccountLocaleReader,
      { id: userId },
    ).catch(() => 'en' as const);
    const until =
      lang === 'en'
        ? expiresAt.toUTCString()
        : `${new Intl.DateTimeFormat(dateLocaleOf(lang), {
            timeZone: 'UTC',
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(expiresAt)} UTC`;
    await this.mail.sendBillingNotice(user.email, {
      ...pick(EMAIL_COPY, lang).exportReady({
        name: user.name,
        hours: DATA_EXPORT_LINK_HOURS,
        until,
        url,
      }),
      lang,
    });
  }

  /** Expire old links (file deleted) and pick up jobs a restart dropped. */
  @Cron('*/10 * * * *')
  @CronLock('data-export:maintain', { ttlMs: 9 * 60_000 })
  async maintain(
    now: Date = new Date(),
  ): Promise<{ expired: number; retried: number }> {
    const expired = await this.prisma.dataExportJob.updateMany({
      where: {
        OR: [
          { status: 'ready', expiresAt: { lte: now } },
          // A failed build keeps nothing worth holding.
          { status: 'failed', contentEnc: { not: null } },
        ],
      },
      data: { status: 'expired', contentEnc: null, tokenHash: null },
    });
    // Running for too long (the process died mid-build) goes back to queued.
    await this.prisma.dataExportJob.updateMany({
      where: {
        status: 'running',
        updatedAt: { lte: new Date(now.getTime() - 30 * 60_000) },
      },
      data: { status: 'queued' },
    });
    const stale = await this.prisma.dataExportJob.findMany({
      where: {
        status: 'queued',
        createdAt: { lte: new Date(now.getTime() - STALE_QUEUED_MS) },
      },
      select: { id: true },
      take: 20,
    });
    for (const j of stale) await this.run(j.id);
    return { expired: expired.count, retried: stale.length };
  }

  /** The files in the ZIP: the whole document as JSON, plus a CSV per list. */
  entries(doc: Record<string, unknown>): ZipEntry[] {
    const out: ZipEntry[] = [
      { name: 'account-data.json', data: JSON.stringify(doc, null, 2) },
      { name: 'README.txt', data: README },
    ];
    for (const [key, value] of Object.entries(doc)) {
      const rows = Array.isArray(value)
        ? value
        : value &&
            typeof value === 'object' &&
            Array.isArray((value as { records?: unknown }).records)
          ? (value as { records: unknown[] }).records
          : null;
      if (!rows || rows.length === 0) continue;
      if (!rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
        continue;
      }
      out.push({
        name: `csv/${key}.csv`,
        data: sectionCsv(rows as Record<string, unknown>[]),
      });
    }
    return out;
  }

  // ── The document ────────────────────────────────────────────────────

  /**
   * Everything Luna holds about one staff member or owner, as one JSON
   * document. Reads across the businesses they belong to.
   */
  async generateExport(userId: string): Promise<Record<string, unknown>> {
    // Rows keep `restaurantId` beside `businessId` in the file for one export-format
    // version (FND-2, docs/compliance/data-export-format.md); dropped in FND-3.
    return withLegacyBusinessId(
      await TenantContext.runCrossTenant(() => this.collect(userId)),
    );
  }

  private async collect(userId: string): Promise<Record<string, unknown>> {
    const db = this.prisma;
    const user = await db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        emailVerified: true,
        name: true,
        image: true,
        role: true,
        twoFactorEnabled: true,
        preferences: true,
        createdAt: true,
        updatedAt: true,
        deletionRequestedAt: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');

    // One query at a time: this runs in the background, and an export is
    // not worth more than one pool connection.
    const memberships = await db.businessUser.findMany({
      where: { userId },
      select: {
        role: true,
        status: true,
        joinedAt: true,
        business: { select: { id: true, name: true, type: true } },
      },
    });
    const franchiseMemberships = await db.franchiseUser.findMany({
      where: { userId },
      select: {
        role: true,
        status: true,
        createdAt: true,
        franchise: { select: { id: true, name: true } },
      },
    });
    const teamInvitations = await db.teamInvitation.findMany({
      where: {
        OR: [
          { email: user.email.trim().toLowerCase() },
          { acceptedByUserId: userId },
        ],
      },
      select: {
        role: true,
        status: true,
        message: true,
        sentAt: true,
        expiresAt: true,
        acceptedAt: true,
        business: { select: { id: true, name: true } },
      },
      take: 1000,
      orderBy: { sentAt: 'desc' },
    });
    // RX-34: HQ member invites to their address, or that they accepted.
    const franchiseInvites = await db.franchiseInvite.findMany({
      where: {
        OR: [
          { email: user.email.trim().toLowerCase() },
          { acceptedByUserId: userId },
        ],
      },
      select: {
        kind: true,
        role: true,
        status: true,
        expiresAt: true,
        acceptedAt: true,
        createdAt: true,
        // RX-35: the outlet a transfer invite was for.
        businessId: true,
        franchise: { select: { id: true, name: true } },
      },
      take: 1000,
      orderBy: { createdAt: 'desc' },
    });
    const consents = await db.consentRecord.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: {
        consentType: true,
        granted: true,
        version: true,
        createdAt: true,
        revokedAt: true,
        ipAddress: true,
        userAgent: true,
      },
      take: MAX_ROWS,
    });
    const assistantConsents = await db.agentConsent.findMany({
      where: { userId },
      select: {
        businessId: true,
        version: true,
        providers: true,
        acknowledgedAt: true,
      },
    });
    const sessions = await db.session.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        createdAt: true,
        expiresAt: true,
        ipAddress: true,
        userAgent: true,
        deviceId: true,
      },
      take: 500,
    });
    const devices = await db.device.findMany({
      where: { OR: [{ userId }, { registeredBy: userId }] },
      select: {
        id: true,
        name: true,
        kind: true,
        mode: true,
        platform: true,
        appVersion: true,
        businessId: true,
        lastSeenAt: true,
        revokedAt: true,
        createdAt: true,
      },
      take: 500,
    });
    const push = await db.pushSubscription.findMany({
      where: { userId },
      select: {
        channel: true,
        deviceLabel: true,
        platform: true,
        browser: true,
        lastSuccessAt: true,
        disabledAt: true,
        createdAt: true,
      },
      take: 500,
    });
    const recipients = await db.notificationRecipient.findMany({
      where: { userId },
      select: {
        channel: true,
        addressEnc: true,
        status: true,
        verifiedAt: true,
        optInAt: true,
        noticeVersion: true,
        stoppedAt: true,
        stoppedVia: true,
        createdAt: true,
        business: { select: { id: true, name: true } },
        deliveries: {
          select: {
            businessDay: true,
            kind: true,
            channel: true,
            status: true,
            sentAt: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 400,
        },
      },
      take: 100,
    });
    // Only businesses the person still works at: a transcript of one they
    // left is that business's record, not theirs to take.
    const activeBusinesses = memberships
      .filter((m) => m.status === 'active')
      .map((m) => m.business.id);
    const agentSessions = await db.agentSession.findMany({
      where: {
        userId,
        deletedAt: null,
        businessId: { in: activeBusinesses },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        businessId: true,
        title: true,
        createdAt: true,
        lastMessageAt: true,
        messages: {
          where: { supersededAt: null },
          orderBy: { seq: 'asc' },
          select: { role: true, parts: true, createdAt: true },
          take: 2000,
        },
      },
      take: 500,
    });
    const shifts = await db.staffShift.findMany({
      where: { userId },
      orderBy: { clockInAt: 'asc' },
      select: {
        businessId: true,
        status: true,
        clockInAt: true,
        clockOutAt: true,
        durationMins: true,
        notes: true,
        autoClosed: true,
        editedAt: true,
        editReason: true,
      },
      take: MAX_ROWS,
    });
    const rota = await db.shift.findMany({
      where: { businessUser: { userId } },
      orderBy: { date: 'asc' },
      select: {
        businessId: true,
        date: true,
        startTime: true,
        endTime: true,
        breakMinutes: true,
        status: true,
        notes: true,
      },
      take: MAX_ROWS,
    });
    const staffRows = await db.businessUser.findMany({
      where: { userId },
      select: { id: true },
    });
    const memberIds = staffRows.map((m) => m.id);
    const commissions = memberIds.length
      ? await db.staffCommission.findMany({
          where: { businessUserId: { in: memberIds } },
          orderBy: { earnedAt: 'asc' },
          select: {
            businessId: true,
            orderId: true,
            itemName: true,
            basisAmount: true,
            rateType: true,
            rateValue: true,
            amount: true,
            currency: true,
            earnedAt: true,
          },
          take: MAX_ROWS,
        })
      : [];
    const leave = memberIds.length
      ? await db.leaveRequest.findMany({
          where: { businessUserId: { in: memberIds } },
          orderBy: { startDate: 'asc' },
          select: {
            businessId: true,
            type: true,
            startDate: true,
            endDate: true,
            reason: true,
            status: true,
            approvedAt: true,
            createdAt: true,
          },
          take: MAX_ROWS,
        })
      : [];
    const overtime = memberIds.length
      ? await db.overtimeLog.findMany({
          where: { businessUserId: { in: memberIds } },
          orderBy: { createdAt: 'asc' },
          select: {
            businessId: true,
            extraMinutes: true,
            rate: true,
            approved: true,
            createdAt: true,
          },
          take: MAX_ROWS,
        })
      : [];
    const favourites = await db.staffFavorite.findMany({
      where: { userId },
      select: { businessId: true, menuItemId: true, createdAt: true },
      take: 1000,
    });
    const approvals = await db.managerApproval.findMany({
      where: {
        OR: [{ approverUserId: userId }, { requestedByUserId: userId }],
      },
      orderBy: { createdAt: 'asc' },
      select: {
        businessId: true,
        approverUserId: true,
        requestedByUserId: true,
        action: true,
        discountType: true,
        discountValue: true,
        orderId: true,
        usedAt: true,
        createdAt: true,
      },
      take: MAX_ROWS,
    });
    const apiKeys = await db.apiKey.findMany({
      where: { userId },
      select: {
        name: true,
        scopes: true,
        permissions: true,
        businessId: true,
        isActive: true,
        createdAt: true,
        expiresAt: true,
        revokedAt: true,
        lastUsedAt: true,
      },
    });
    const subscriptions = await db.subscription.findMany({
      where: { billingUserId: userId },
      select: {
        businessId: true,
        status: true,
        billingInterval: true,
        currentPeriodStart: true,
        currentPeriodEnd: true,
        taxId: true,
        billingLegalName: true,
        billingAddressLine1: true,
        billingCity: true,
        billingStateCode: true,
        billingPincode: true,
        plan: { select: { name: true } },
      },
    });
    const billedBusinesses = [
      ...new Set(subscriptions.map((s) => s.businessId)),
    ];
    const invoices = billedBusinesses.length
      ? await db.platformInvoice.findMany({
          where: { businessId: { in: billedBusinesses } },
          orderBy: { issuedAt: 'asc' },
          select: {
            businessId: true,
            kind: true,
            number: true,
            issuedAt: true,
            supplyFrom: true,
            supplyTo: true,
            buyer: true,
            taxablePaise: true,
            cgstPaise: true,
            sgstPaise: true,
            igstPaise: true,
            totalPaise: true,
            currency: true,
          },
          take: MAX_ROWS,
        })
      : [];
    // The orders and payments they handled: ids, kinds and statuses. Not the
    // amounts: those are the business's figures (staff never see money
    // totals in the app, and a former employee shouldn't get them here).
    const orders = await db.order.findMany({
      where: { staffId: userId },
      select: {
        id: true,
        businessId: true,
        orderNumber: true,
        orderType: true,
        status: true,
        createdAt: true,
      },
      take: MAX_ROWS,
    });
    const payments = await db.payment.findMany({
      where: { processedBy: userId },
      select: {
        id: true,
        businessId: true,
        method: true,
        status: true,
        createdAt: true,
      },
      take: MAX_ROWS,
    });
    // Luna's own log of what the account did on the platform (no PII by
    // contract: ids, statuses and field names).
    const platformActions = await db.platformAuditLog.findMany({
      where: { actorUserId: userId },
      orderBy: { createdAt: 'desc' },
      select: {
        action: true,
        targetType: true,
        targetId: true,
        businessId: true,
        createdAt: true,
      },
      take: MAX_ROWS,
    });
    // RX-34: what they did in a franchise HQ (ids and enums only).
    const franchiseAudit = await db.franchiseAuditLog.findMany({
      where: { actorUserId: userId },
      select: {
        franchiseId: true,
        action: true,
        targetType: true,
        targetId: true,
        businessId: true,
        createdAt: true,
      },
      take: MAX_ROWS,
      orderBy: { createdAt: 'desc' },
    });
    const auditLogs = await db.auditLog.findMany({
      where: { userId },
      select: {
        businessId: true,
        action: true,
        resource: true,
        resourceId: true,
        createdAt: true,
      },
      take: MAX_ROWS,
      orderBy: { createdAt: 'desc' },
    });

    this.logger.log(`Generated data export for a user`);

    return {
      exportedAt: new Date().toISOString(),
      about:
        'Everything Luna holds about your account. Restaurants hold their own records about their guests; ask a restaurant for those.',
      profile: user,
      businessMemberships: memberships,
      franchiseMemberships,
      teamInvitations,
      franchiseInvites,
      consents: consents.map((c) => ({
        ...c,
        ipAddress: truncateIp(c.ipAddress),
      })),
      assistantConsents,
      sessions: sessions.map((s) => ({
        ...s,
        ipAddress: truncateIp(s.ipAddress),
      })),
      devices,
      pushSubscriptions: push,
      dailySummaryRecipients: recipients.map(({ addressEnc, ...r }) => ({
        ...r,
        address: decryptField(addressEnc),
      })),
      assistantConversations: agentSessions.map((s) => ({
        id: s.id,
        businessId: s.businessId,
        title: s.title,
        createdAt: s.createdAt,
        lastMessageAt: s.lastMessageAt,
        messages: s.messages.map((m) => ({
          role: m.role,
          createdAt: m.createdAt,
          parts: transcriptParts(m.parts),
        })),
      })),
      shifts,
      rota,
      leave,
      overtime,
      commissions,
      favourites,
      approvals,
      apiKeys,
      billing: subscriptions.map((s) => ({
        businessId: s.businessId,
        plan: s.plan?.name ?? null,
        status: s.status,
        billingInterval: s.billingInterval,
        currentPeriodStart: s.currentPeriodStart,
        currentPeriodEnd: s.currentPeriodEnd,
        gstin: openBillingField(s.taxId),
        legalName: openBillingField(s.billingLegalName),
        addressLine1: s.billingAddressLine1,
        city: s.billingCity,
        stateCode: s.billingStateCode,
        pincode: s.billingPincode,
      })),
      invoices: invoices.map((i) => ({
        ...i,
        buyer: openBuyer(i.buyer),
      })),
      orders: { count: orders.length, records: orders },
      payments: { count: payments.length, records: payments },
      auditTrail: { count: auditLogs.length, records: auditLogs },
      franchiseActions: {
        count: franchiseAudit.length,
        records: franchiseAudit,
      },
      platformActions: {
        count: platformActions.length,
        records: platformActions,
      },
      // Product analytics (PostHog plan PR 6). Nothing is fetched from
      // PostHog: this says where it is and under which id, so a request for
      // it can be answered (Account › Privacy controls the consent).
      analytics: analyticsSection(userId),
      // DPDP s.11(1)(b): the processors we share account data with.
      sharedWith: SUBPROCESSORS.filter(
        (p) => p.engagement === 'ours' && p.status !== 'standby',
      ).map((p) => ({
        name: p.name,
        purpose: p.purpose,
        data: p.data.join('; '),
        region: p.region,
        status: p.status,
      })),
    };
  }
}

/**
 * The `analytics` section of a staff export: where usage statistics about
 * this account go and under which id. No PostHog call: the export stays a
 * read of our own database, and PostHog's copy is pseudonymous (the user
 * id, never a name, email or phone).
 */
export function analyticsSection(userId: string) {
  const posthog = SUBPROCESSORS.find((p) => p.id === 'posthog');
  return {
    provider: posthog?.name ?? 'PostHog Inc. (PostHog Cloud EU)',
    region: posthog?.region ?? 'European Union (Frankfurt)',
    pseudonymousId: userId,
    collectedWhen:
      'Only if you agreed to usage statistics (Account › Privacy). Your consent history is in "consents" (kind "analytics").',
    data: posthog?.data ?? [],
    retention: {
      eventsDays: RETENTION.productAnalyticsEventDays,
      recordingsDays: RETENTION.sessionRecordingDays,
    },
    note: 'Statistics are stored at PostHog under the id above, never with your name, email or phone number. Withdrawing consent stops new ones; erasing your account deletes them at PostHog too.',
  };
}

/**
 * An assistant message as the person wrote or read it: text parts as they
 * are, tool calls by name only. Tool inputs and outputs are the business's
 * data (customer lists, sales), sealed at rest for that reason; they stay out
 * of a personal export.
 */
export function transcriptParts(parts: unknown): unknown[] {
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((p): unknown[] => {
    if (!p || typeof p !== 'object') return [];
    const part = p as Record<string, unknown>;
    if (part.type === 'text' || part.type === 'reasoning') {
      return typeof part.text === 'string'
        ? [{ type: part.type, text: part.text }]
        : [];
    }
    const type = typeof part.type === 'string' ? part.type : '';
    if (type.startsWith('tool-') || type === 'dynamic-tool') {
      const tool =
        typeof part.toolName === 'string'
          ? part.toolName
          : type.replace(/^tool-/, '');
      return [{ type: 'tool', tool, note: 'Business data omitted' }];
    }
    return [];
  });
}

/** The buyer block of one of our invoices, with its sealed fields opened. */
function openBuyer(buyer: unknown): Record<string, unknown> | null {
  if (!buyer || typeof buyer !== 'object' || Array.isArray(buyer)) return null;
  const out: Record<string, unknown> = {
    ...(buyer as Record<string, unknown>),
  };
  for (const key of ['legalName', 'gstin', 'addressLine1']) {
    const v = out[key];
    if (typeof v === 'string') out[key] = openBillingField(v);
  }
  return out;
}

const README = `Your Luna account data
======================

account-data.json   Everything in one file.
csv/*.csv           The same lists as spreadsheets (open with Excel, Numbers or Google Sheets).

Left out on purpose: passwords, session tokens, two-step verification secrets,
API key secrets (names and scopes only) and push notification keys (device
labels only). IP addresses show the network only (for example 203.0.113.0/24).

"analytics" says where usage statistics about you are kept (PostHog Cloud EU)
and under which id; "consents" shows when you agreed to or withdrew them.

"sharedWith" lists the service providers we use to run Luna and what each
receives. Restaurants hold their own records about their guests; ask a
restaurant for those.
`;

import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { eraseEstimateDetails } from 'src/lib/estimates/estimate-privacy';
import { PrismaService } from 'src/modules/prisma';
import { MailService } from 'src/modules/mail';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  eraseCustomerPii,
  redactCustomerCopies,
  redactGuestBookings,
  withdrawAndZeroForErase,
} from 'src/lib/crypto';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { RETENTION, TEAM_MEMBER_REMOVED } from '@ocopus/domain';
import { writePlatformAudit } from 'src/lib/billing';
import { closeOpenDsrsFor, openDsr } from 'src/lib/privacy';
import {
  CloudinaryService,
  avatarPublicIdFromUrl,
} from 'src/lib/common/upload';
import { primaryFrontendUrl } from 'src/lib/common/utils/frontend-url.util';
import { TenantContext } from 'src/lib/tenant';
// The constants file, not the queues barrel (which pulls in every processor).
import { ANALYTICS_PERSON_DELETE } from 'src/lib/queues/product-analytics-job';

/** Days between a deletion request and anonymisation (`RETENTION.accountDeletionDays`). */
export const DELETION_GRACE_PERIOD_DAYS = RETENTION.accountDeletionDays;

/** What a staff member's name becomes wherever a copy of it is kept. */
export const DELETED_USER_NAME = 'Deleted User';

/** When a deletion requested at `requestedAt` will be carried out. */
export function deletionScheduledFor(requestedAt: Date): Date {
  return new Date(
    requestedAt.getTime() + DELETION_GRACE_PERIOD_DAYS * 24 * 60 * 60 * 1000,
  );
}

export interface DeletionBlocker {
  id: string;
  name: string;
  slug: string;
}

export interface DeletionBlockers {
  businesses: DeletionBlocker[];
  franchises: DeletionBlocker[];
}

export interface DeletionStatus {
  message: string;
  deletionRequestedAt: Date | null;
  deletionScheduledFor: Date | null;
}

/**
 * An erasure step that failed, with a stable code for `users.deletion_failure`
 * and the platform audit row (never the error message, which can quote data).
 */
export class ErasureError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ErasureError';
  }
}

/** The stable code for a failed erasure: ours, Prisma's, or a generic one. */
export function erasureFailureCode(err: unknown): string {
  if (err instanceof ErasureError) return err.code;
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    return `DB_${err.code}`;
  }
  return 'ERASURE_FAILED';
}

@Injectable()
export class AnonymizationService {
  private readonly logger = new Logger(AnonymizationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cloudinary?: CloudinaryService,
    @Optional() private readonly mail?: MailService,
  ) {}

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
  }

  /**
   * Erase a staff member's personal data across the platform (DPDP s.12(3),
   * GDPR Art. 17), keeping what the law or the business's records need.
   *
   * The `users` row is kept as a **tombstone**: audit rows, orders, payments,
   * expenses, drawer sessions and approvals keep pointing at its id, so the
   * history stays intact (DPDP Rule 8(3): keep logs at least a year), while
   * the row no longer names anyone. Audit rows are never rewritten: the old
   * erasure set `audit_logs.user_id` to `REDACTED-<hash>`, which broke the
   * column's foreign key to `users` and rolled the whole erasure back for
   * anyone with an audit row (compliance PR-1, `staff-erasure.e2e-spec.ts`).
   *
   * Erased: name, email, avatar (the Cloudinary asset too), sign-in methods,
   * sessions, 2FA secret and backup codes, verification tokens, push
   * addresses (web push, FCM/APNs, legacy device tokens), device PIN
   * registrations, personal devices (revoked, unlinked, renamed), API keys
   * (revoked), assistant conversations (tool-call audit facts kept without
   * their payload, as in `AgentRetentionService`), the IP and user agent on
   * consent records, the Dodo customer id, preferences, daily-summary
   * recipients, invitations to their address, and the staff-name copies on
   * orders, purchase receipts, open table sessions and issued offline grants.
   *
   * Memberships end: every business and franchise membership is marked
   * removed (so the tombstone grants nothing, leaves the team lists and new
   * offline grants) and their manager PINs are deleted (an erased manager's
   * PIN must not approve at a till).
   *
   * Kept: tax records (platform invoices and the business's subscription
   * billing identity belong to the business and are kept 8 years under CGST
   * s.36), the consent ledger entries themselves (proof of consent, without
   * the IP), allowance and usage counts, audit rows (pointing at the
   * tombstone, with their IP and user agent: DPDP Rule 8(3) keeps logs a
   * year; the retention engine, compliance PR-3, will prune them), and HR
   * records the business keeps about the member's work (shifts, leave, clock
   * entries and their notes, pointing at the tombstone).
   *
   * The avatar is deleted after the transaction commits (an HTTP call cannot
   * roll back). Until that succeeds the URL stays on the tombstone, the row
   * is flagged `AVATAR_DELETE_FAILED`, and the retention cron retries it.
   */
  async anonymizeUser(userId: string): Promise<void> {
    // Platform-wide by design (a person's account spans businesses): never
    // narrowed by a request's tenant scope, even if called from one.
    const pendingAvatar = await TenantContext.runCrossTenant(() =>
      this.prisma.$transaction(async (tx) => this.eraseInTx(tx, userId)),
    );
    if (pendingAvatar) await this.removeAvatar(userId, pendingAvatar);
  }

  /** The erasure itself; returns the avatar public id still to delete. */
  private async eraseInTx(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<string | null> {
    {
      // 1. Get user record
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) return null;

      // Ownership is re-checked inside the transaction: one gained since the
      // cron's check (a transfer, an admin action) must not get the
      // business's guest data erased with its new owner.
      const blockers = await this.findDeletionBlockers(userId, tx);
      if (blockers.businesses.length || blockers.franchises.length) {
        throw new ErasureError(
          'ACCOUNT_OWNS_BUSINESSES',
          'The account owns a business or franchise',
        );
      }

      const idHash = this.hash(userId);
      const now = new Date();

      // The avatar asset is deleted after commit; anything that is not our
      // own Cloudinary upload (a Google profile photo URL) just goes. Only an
      // asset no other account uses: someone could paste another person's
      // avatar URL as their own.
      let avatarPublicId = user.image
        ? avatarPublicIdFromUrl(user.image, this.cloudinary?.cloudName())
        : null;
      if (avatarPublicId) {
        const shared = await tx.user.count({
          where: { image: user.image, id: { not: userId } },
        });
        if (shared > 0) avatarPublicId = null;
      }

      // 1b. Team invitations to this address (BE-TEAM-06): the email is PII
      // of its own, so it goes before the user's own email is overwritten.
      // A pending one is cancelled, since nobody can accept it any more.
      const invitedEmail = user.email.trim().toLowerCase();
      const redactedEmail = `deleted-${idHash}@redacted.local`;
      await tx.teamInvitation.updateMany({
        where: { email: invitedEmail, status: 'pending' },
        data: { status: 'cancelled', cancelledAt: now },
      });
      await tx.teamInvitation.updateMany({
        where: {
          OR: [{ email: invitedEmail }, { acceptedByUserId: userId }],
        },
        data: { email: redactedEmail, message: null },
      });

      // 1b'. Franchise HQ invites to this address (RX-34): a pending one is
      // revoked (nobody can accept it), and the address goes from all.
      await tx.franchiseInvite.updateMany({
        where: { email: invitedEmail, status: 'pending' },
        data: { status: 'revoked' },
      });
      await tx.franchiseInvite.updateMany({
        where: {
          OR: [{ email: invitedEmail }, { acceptedByUserId: userId }],
        },
        data: { email: redactedEmail },
      });

      // 1c. Verification tokens keyed by the address or the user id
      // (password reset, email change).
      await tx.verification.deleteMany({
        where: {
          OR: [
            { identifier: user.email },
            { identifier: invitedEmail },
            // Better Auth email OTPs: `<type>-otp-<email>`.
            { identifier: { endsWith: `-otp-${invitedEmail}` } },
            { value: userId },
            { value: user.email },
          ],
        },
      });

      // 2. Anonymize the user record (the tombstone).
      await tx.user.update({
        where: { id: userId },
        data: {
          name: DELETED_USER_NAME,
          email: redactedEmail,
          image: avatarPublicId ? user.image : null,
          emailVerified: false,
          twoFactorEnabled: false,
          dodoCustomerId: null,
          preferences: Prisma.DbNull,
          banReason: null,
          anonymizedAt: now,
          deletionFailedAt: avatarPublicId ? now : null,
          deletionFailure: avatarPublicId ? 'AVATAR_DELETE_PENDING' : null,
        },
      });

      // 3. Guests of businesses they owned that are now deleted (a live one
      // blocked the erasure above): their records go with the owner.
      const businesses = await tx.business.findMany({
        where: { ownerId: userId, status: 'deleted' },
        select: { id: true },
      });
      const businessIds = businesses.map((b) => b.id);

      if (businessIds.length > 0) {
        // One statement with a per-row placeholder: the old updateMany wrote
        // the same `REDACTED-<hash>` phone into every row, which violated the
        // (now dropped) phone unique and rolled the whole erasure back once a
        // business had two customers (BE-CUS-13). The order/payment/delivery
        // copies of their contact details go too (BE-CUS-15).
        await redactCustomerCopies(tx, { businessIds });
        // Their reservations and waitlist entries too (compliance PR-2).
        await redactGuestBookings(tx, { businessIds });
        await withdrawAndZeroForErase(tx, { businessIds });
        // RX-70: their estimates' walk-in names, notes and links.
        await eraseEstimateDetails(tx, { businessId: { in: businessIds } });
        await eraseCustomerPii(tx, { businessIds }, null);
      }

      // 3a. Memberships end, and an erased manager's PIN stops approving.
      // `deactivatedAt` keeps offline replay honest: a command they captured
      // before now is still accepted, nothing after.
      await tx.managerPin.deleteMany({ where: { businessUser: { userId } } });
      await tx.businessUser.updateMany({
        where: { userId, status: { not: TEAM_MEMBER_REMOVED } },
        data: {
          status: TEAM_MEMBER_REMOVED,
          removedAt: now,
          deactivatedAt: now,
        },
      });
      await tx.franchiseUser.updateMany({
        where: { userId, status: { not: TEAM_MEMBER_REMOVED } },
        data: { status: TEAM_MEMBER_REMOVED },
      });
      // RX-34: an area manager's outlet scope goes with the membership.
      await tx.franchiseUserOutlet.deleteMany({
        where: { franchiseUser: { userId } },
      });

      // 3b. Daily summary recipients (their phone or email, R7): deleted, so
      // nothing more is sent (deliveries cascade).
      await tx.notificationRecipient.deleteMany({ where: { userId } });

      // 3c. Offline (OFF-02b): their device PIN registrations go, and their
      // display name leaves the issued-grant copies kept for replay checks
      // (the signed copy on a device expires on its own, ≤ 5 days).
      await tx.devicePinUser.deleteMany({ where: { userId } });
      await tx.$executeRaw`
        UPDATE "offline_grants"
        SET "claims" = jsonb_set(
          "claims", '{staff}',
          (SELECT COALESCE(jsonb_agg(
             CASE WHEN s->>'uid' = ${userId}
                  THEN jsonb_set(s, '{name}', '"Deleted User"'::jsonb)
                  ELSE s END), '[]'::jsonb)
           FROM jsonb_array_elements("claims"->'staff') s))
        WHERE "claims"->'staff' @> ${JSON.stringify([{ uid: userId }])}::jsonb
      `;

      // 3d. Personal devices (TAURI-03) are theirs: revoked with a wipe
      // request and renamed (a device name is often a person's). The owner
      // link stays, pointing at the tombstone: `devices_owner_check` requires
      // one on a personal device. Shared devices belong to the business.
      const devices = await tx.device.updateMany({
        where: { userId, kind: 'personal', revokedAt: null },
        data: { revokedAt: now, wipeRequestedAt: now },
      });
      await tx.device.updateMany({
        where: { userId, kind: 'personal' },
        data: { name: 'Personal device', appVersion: null },
      });

      // 3e. Push addresses: web push and native (FCM/APNs) subscriptions and
      // the legacy device tokens.
      const push = await tx.pushSubscription.deleteMany({ where: { userId } });
      const tokens = await tx.deviceToken.deleteMany({ where: { userId } });
      // The legacy push path logged the device token as the recipient.
      await tx.notificationLog.updateMany({
        where: { recipientId: userId, type: 'push' },
        data: { recipient: '[erased]' },
      });

      // 3f. API keys they minted stop working at once.
      const keys = await tx.apiKey.updateMany({
        where: { userId, revokedAt: null },
        data: { isActive: false, revokedAt: now, inactiveReason: 'revoked' },
      });
      await tx.apiKey.updateMany({
        where: { userId },
        data: { isActive: false, lastUsedIp: null },
      });

      // 3g. Assistant conversations (BE-AI-16 pattern): the tool-call rows
      // stay as the audit record without their payload; the conversations,
      // their messages and feedback go; the allowance ledger keeps its counts.
      await tx.agentToolCall.updateMany({
        where: { session: { userId } },
        data: {
          input: Prisma.DbNull,
          output: Prisma.DbNull,
          errorText: null,
        },
      });
      const sessions = await tx.agentSession.deleteMany({ where: { userId } });
      await tx.agentFeedback.deleteMany({ where: { userId } });
      await tx.aiAllowanceLedger.updateMany({
        where: { userId },
        data: { userId: null },
      });

      // 3h. 2FA secret and backup codes.
      await tx.twoFactor.deleteMany({ where: { userId } });

      // 3i. The consent ledger stays as proof of consent, without the
      // address and browser it was given from, for
      // `RETENTION.consentProofYears` (then the retention sweep deletes it).
      await tx.consentRecord.updateMany({
        where: { userId },
        data: { ipAddress: null, userAgent: null },
      });
      // Assistant agreements are per business and only enable a feature the
      // erased account can't use any more (compliance PR-3, a PR-5 gap).
      const agentConsents = await tx.agentConsent.deleteMany({
        where: { userId },
      });

      // 3j. Staff-name copies: orders they took, stock they received, and a
      // table they are serving right now. Invoice numbers, amounts and tax
      // lines are untouched (the GST record stays as issued).
      // Raw SQL so `updated_at` stays: bumping it on years of history would
      // pull old orders back into time-window checks (QR abuse lookback,
      // online-order expiry) and move open orders' change-feed versions.
      const ordersRenamed = await tx.$executeRaw`
        UPDATE "orders" SET "staff_name" = ${DELETED_USER_NAME}
        WHERE "staff_id" = ${userId} AND "staff_name" IS NOT NULL
      `;
      await tx.purchaseReceipt.updateMany({
        where: { receivedBy: userId, receivedByName: { not: null } },
        data: { receivedByName: DELETED_USER_NAME },
      });
      // RX-05: the name on purchase bills they entered.
      await tx.$executeRaw`
        UPDATE "purchase_bills" SET "created_by_name" = ${DELETED_USER_NAME}
        WHERE "created_by" = ${userId} AND "created_by_name" IS NOT NULL
      `;
      // RX-06: the name on purchase returns (debit notes) they entered.
      await tx.$executeRaw`
        UPDATE "purchase_returns" SET "created_by_name" = ${DELETED_USER_NAME}
        WHERE "created_by" = ${userId} AND "created_by_name" IS NOT NULL
      `;
      // RX-07: the name on vendor payments they recorded (and, RX-07b,
      // voided). One statement: each name only where it is theirs.
      await tx.$executeRaw`
        UPDATE "vendor_payments" SET "created_by_name" = CASE
            WHEN "created_by" = ${userId} AND "created_by_name" IS NOT NULL
            THEN ${DELETED_USER_NAME} ELSE "created_by_name" END,
          "voided_by_name" = CASE
            WHEN "voided_by" = ${userId} AND "voided_by_name" IS NOT NULL
            THEN ${DELETED_USER_NAME} ELSE "voided_by_name" END
        WHERE ("created_by" = ${userId} AND "created_by_name" IS NOT NULL)
           OR ("voided_by" = ${userId} AND "voided_by_name" IS NOT NULL)
      `;
      await tx.$executeRaw`
        UPDATE "tables"
        SET "current_session" = jsonb_set(
          "current_session", '{staffName}', '"Deleted User"'::jsonb)
        WHERE "current_session"->>'staffId' = ${userId}
          AND "current_session"->>'staffName' IS NOT NULL
      `;

      // 4. Delete auth artifacts
      await tx.session.deleteMany({ where: { userId } });
      await tx.account.deleteMany({ where: { userId } });

      // 5. Audit rows and synced offline commands keep the user id: it now
      // names the tombstone above, not a person. Rewriting it would break
      // `audit_logs_user_id_fkey` (the bug this replaced) and the action
      // history the business must keep.

      // A prepared data export holds the whole account: gone with it.
      await tx.dataExportJob.deleteMany({ where: { userId } });
      // The ledger (compliance PR-4): the erasure request is answered.
      await closeOpenDsrsFor(
        tx,
        { subjectKind: 'staff', subjectId: userId, kind: 'erasure' },
        { status: 'completed', resolution: 'fulfilled' },
      );

      // 6. Product analytics (PostHog plan PR 6): the staff app identified
      // them by their user id, so PostHog holds a person and events under
      // it. The delete is an HTTP call, so it can't run here: this row, in
      // the same transaction, makes the outbox poller queue it once the
      // erasure commits (`ProductAnalyticsProcessor`), and a rolled-back
      // erasure leaves no row. Written even if they never consented (the
      // job then finds no person): consent may have been given and withdrawn.
      await tx.outboxEvent.create({
        data: {
          type: ANALYTICS_PERSON_DELETE,
          payload: { distinctId: userId },
        },
      });

      // The erasure itself, PII-free (platform-admin brief §8).
      await writePlatformAudit(tx, {
        actorUserId: null,
        action: 'user.anonymized',
        targetType: 'user',
        targetId: userId,
        after: {
          ownedBusinesses: businessIds.length,
          personalDevices: devices.count,
          pushAddresses: push.count + tokens.count,
          apiKeysRevoked: keys.count,
          assistantConversations: sessions.count,
          assistantAgreements: agentConsents.count,
          ordersRenamed,
          avatarPending: !!avatarPublicId,
        },
      });

      this.logger.log(`Anonymized user ${userId} (hash: ${idHash})`);
      return avatarPublicId;
    }
  }

  /**
   * Delete the avatar asset of an anonymised account, then clear the URL and
   * the flag. On failure the row is flagged `AVATAR_DELETE_FAILED` (or
   * `AVATAR_DELETE_UNAVAILABLE` without Cloudinary credentials) and the error
   * is thrown for the cron to count; the URL stays so it can retry.
   */
  async removeAvatar(userId: string, publicId: string): Promise<void> {
    try {
      if (!this.cloudinary?.isAvailable()) {
        throw new ErasureError(
          'AVATAR_DELETE_UNAVAILABLE',
          'Cloudinary is not configured, so the avatar asset cannot be deleted',
        );
      }
      try {
        await this.cloudinary.destroyImage(publicId);
      } catch {
        throw new ErasureError(
          'AVATAR_DELETE_FAILED',
          'Cloudinary refused to delete the avatar asset',
        );
      }
    } catch (err) {
      await this.flagFailure(userId, err);
      throw err;
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { image: null, deletionFailedAt: null, deletionFailure: null },
    });
  }

  /**
   * Retry the avatar delete for anonymised accounts whose asset is still
   * pending. Returns how many were tried and how many are still pending.
   */
  async retryPendingAvatars(): Promise<{ retried: number; pending: number }> {
    const rows = await this.prisma.user.findMany({
      where: { anonymizedAt: { not: null }, image: { not: null } },
      select: { id: true, image: true },
      take: 200,
    });
    let pending = 0;
    for (const row of rows) {
      const publicId = row.image
        ? avatarPublicIdFromUrl(row.image, this.cloudinary?.cloudName())
        : null;
      if (!publicId) {
        await this.prisma.user.update({
          where: { id: row.id },
          data: { image: null, deletionFailedAt: null, deletionFailure: null },
        });
        continue;
      }
      try {
        await this.removeAvatar(row.id, publicId);
      } catch {
        pending++;
      }
    }
    return { retried: rows.length, pending };
  }

  /**
   * Record that an erasure attempt failed: a code on the user row (shown in
   * the admin user detail) and a PII-free platform audit row (once per new
   * code). Never throws.
   */
  async flagFailure(userId: string, err: unknown): Promise<string> {
    const code = erasureFailureCode(err);
    try {
      await this.prisma.$transaction(async (tx) => {
        const before = await tx.user.findUnique({
          where: { id: userId },
          select: { deletionFailure: true },
        });
        await tx.user.update({
          where: { id: userId },
          data: { deletionFailedAt: new Date(), deletionFailure: code },
        });
        // One audit row per new failure, not one per daily retry.
        if (before?.deletionFailure === code) return;
        await writePlatformAudit(tx, {
          actorUserId: null,
          action: 'user.erasure_failed',
          targetType: 'user',
          targetId: userId,
          after: { code },
        });
      });
    } catch (flagErr) {
      this.logger.error(
        `Could not flag the failed erasure of user ${userId} (${code}): ${flagErr instanceof Error ? flagErr.name : 'unknown error'}`,
      );
    }
    return code;
  }

  /**
   * Businesses and franchises that block account deletion (BE-12, Q69).
   *
   * - A business blocks when the user is its owner of record (`ownerId`) or an
   *   active `restaurant_owner` member, and it is not deleted. Suspended
   *   businesses block too: anonymising their owner would orphan the tenant
   *   just the same.
   * - A franchise blocks when the user is its founding owner
   *   (`Franchise.ownerId`) and it is active.
   */
  async findDeletionBlockers(
    userId: string,
    db: Pick<Prisma.TransactionClient, 'business' | 'franchise'> = this.prisma,
  ): Promise<DeletionBlockers> {
    const [businesses, franchises] = await Promise.all([
      db.business.findMany({
        where: {
          status: { not: 'deleted' },
          OR: [
            { ownerId: userId },
            {
              businessUsers: {
                some: {
                  userId,
                  role: USER_ROLES.RESTAURANT_OWNER,
                  status: 'active',
                },
              },
            },
          ],
        },
        select: { id: true, name: true, slug: true },
        orderBy: { name: 'asc' },
      }),
      db.franchise.findMany({
        where: { ownerId: userId, status: 'active' },
        select: { id: true, name: true, slug: true },
        orderBy: { name: 'asc' },
      }),
    ]);
    return { businesses, franchises };
  }

  /**
   * Request account deletion with a 30-day grace period. Sets
   * `deletionRequestedAt`; the retention cron anonymises the account once the
   * grace period has passed. Sign-in keeps working, so the user can cancel.
   *
   * Refused with `ACCOUNT_OWNS_BUSINESSES` while the user owns a business or
   * founded an active franchise. A repeat request keeps the original date
   * rather than restarting the grace period. A new request is recorded in the
   * platform audit log (no PII) and confirmed by email with the date and a
   * link to cancel.
   */
  async requestDeletion(userId: string): Promise<DeletionStatus> {
    const blockers = await this.findDeletionBlockers(userId);
    if (blockers.businesses.length > 0 || blockers.franchises.length > 0) {
      throw new ConflictException({
        code: 'ACCOUNT_OWNS_BUSINESSES',
        message:
          'Transfer or delete the businesses and franchises you own before deleting your account.',
        details: blockers,
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { deletionRequestedAt: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found');

    let requestedAt = user.deletionRequestedAt;
    if (!requestedAt) {
      const at = new Date();
      requestedAt = at;
      await this.prisma.$transaction(async (tx) => {
        await tx.user.update({
          where: { id: userId },
          data: { deletionRequestedAt: at },
        });
        // The ledger (compliance PR-4): an erasure request, in progress
        // through the grace period.
        await openDsr(tx, {
          subjectKind: 'staff',
          subjectId: userId,
          kind: 'erasure',
          channel: 'self_service',
          status: 'in_progress',
          receivedAt: at,
        });
        await writePlatformAudit(tx, {
          actorUserId: userId,
          action: 'user.deletion_requested',
          targetType: 'user',
          targetId: userId,
          after: { scheduledFor: deletionScheduledFor(at).toISOString() },
        });
      });
      this.logger.log(`User ${userId} requested account deletion`);
      this.sendDeletionConfirmation(user.email, deletionScheduledFor(at));
    }

    const scheduledFor = deletionScheduledFor(requestedAt);
    return {
      message: `Account deletion requested. Your account will be anonymised on ${scheduledFor.toISOString().slice(0, 10)}, after a ${DELETION_GRACE_PERIOD_DAYS}-day grace period. You can still sign in and cancel until then.`,
      deletionRequestedAt: requestedAt,
      deletionScheduledFor: scheduledFor,
    };
  }

  /** Fire-and-forget: a mail outage must not undo the request. */
  private sendDeletionConfirmation(email: string, scheduledFor: Date): void {
    if (!this.mail) return;
    const date = scheduledFor.toISOString().slice(0, 10);
    this.mail
      .sendSecurityNotice(email, {
        subject: 'Your account is scheduled for deletion',
        preheader: `Your account will be deleted on ${date}.`,
        heading: 'Account deletion requested',
        paragraphs: [
          `We received a request to delete your account. It will be anonymised on ${date}, after a ${DELETION_GRACE_PERIOD_DAYS}-day grace period.`,
          'Until then you can still sign in and cancel the request. Tax invoices and the business records your work is part of are kept as the law requires, without your name or contact details.',
          'If you did not ask for this, sign in and cancel it now.',
        ],
        actions: [
          {
            label: 'Review or cancel',
            url: `${primaryFrontendUrl()}/dashboard/privacy`,
          },
        ],
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `Deletion confirmation not sent: ${err instanceof Error ? err.name : 'unknown error'}`,
        ),
      );
  }

  /**
   * Cancel a pending deletion request. A no-op when none is pending.
   */
  async cancelDeletion(userId: string): Promise<DeletionStatus> {
    await this.prisma.$transaction(async (tx) => {
      const cancelled = await tx.user.updateMany({
        where: { id: userId, deletionRequestedAt: { not: null } },
        data: {
          deletionRequestedAt: null,
          deletionFailedAt: null,
          deletionFailure: null,
        },
      });
      if (cancelled.count > 0) {
        await closeOpenDsrsFor(
          tx,
          { subjectKind: 'staff', subjectId: userId, kind: 'erasure' },
          { status: 'withdrawn', resolution: 'withdrawn' },
        );
        await writePlatformAudit(tx, {
          actorUserId: userId,
          action: 'user.deletion_cancelled',
          targetType: 'user',
          targetId: userId,
        });
      }
    });
    return {
      message: 'Deletion request cancelled. Your account stays active.',
      deletionRequestedAt: null,
      deletionScheduledFor: null,
    };
  }
}

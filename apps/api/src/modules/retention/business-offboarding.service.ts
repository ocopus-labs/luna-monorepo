import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import { Prisma } from '@prisma/client';
import { deviceRecordCache } from 'src/lib/auth/device-record-cache';
import { RETENTION, TEAM_MEMBER_REMOVED } from '@ocopus/domain';
import { writePlatformAudit } from 'src/lib/billing';
import { invalidateBusinessAccess } from 'src/lib/common/utils/access-cache.util';
import {
  eraseGuestsForRetention,
  utcTimestamp,
  type RetentionEraseSummary,
} from 'src/lib/retention';
import { PrismaService } from 'src/modules/prisma';
import {
  DAY_MS,
  daysBefore,
  type SweepOptions,
  type SweepResult,
} from './retention.config';

/** What a staff member's name becomes on a closed business's records. */
export const OFFBOARDED_STAFF_NAME = 'Staff member';

export interface OffboardSummary extends RetentionEraseSummary {
  staffNames: number;
  devices: number;
  memberships: number;
  recipients: number;
  apiKeys: number;
  assistantConversations: number;
}

/**
 * Tenant offboarding (compliance PR-3, DPDP s.8(7)(b), GDPR Art. 28(3)(g)).
 *
 * `business.delete` (owner) or an admin delete sets `status = 'deleted'` and
 * starts the closing period (`RETENTION.businessClosingDays`): every route
 * refuses the business except the exports and the owner's cancel
 * (`@AllowClosingBusiness`). When it ends this sweep runs, per business:
 *
 * **Phase 1 (erase)**, one transaction: guests crypto-erased with every copy
 * (statutory invoices keep the recipient, CGST Rule 46), bookings, delivery
 * pins and notes, guest feedback and reviews, appointment notes; staff names
 * on orders, receipts and tables replaced; devices, offline grants, PIN
 * registrations, sync state, push links, legacy tokens, recipients,
 * notification logs, invitations, manager PINs and assistant data deleted;
 * supplier contacts and bank details cleared;
 * memberships ended; API keys revoked; the business's contact, logo and
 * settings (payment credentials included) cleared. The business row, its
 * invoices (`orders`, `payments`, now without guest PII), its seller identity
 * (name, address, `businessInfo`, `settings.tax`) and the audit log stay. `pii_erased_at` is stamped.
 *
 * **Phase 2 (purge)**, `RETENTION.invoiceFieldYears` after phase 1: once its
 * audit rows are purged by the audit retention and no platform invoice is
 * inside its term, the business row is deleted and everything left cascades.
 *
 * A business with `legal_hold_until` in the future is skipped by both. A
 * business deleted before this sweep existed has no closing columns; its
 * closing period counts from its last update. Live businesses are never
 * touched (every statement is bounded to a deleted business's id), so the
 * offline, LAN hub and sync paths of live businesses are unaffected.
 */
@Injectable()
export class BusinessOffboardingService {
  private readonly logger = new Logger(BusinessOffboardingService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /** Deleted businesses whose closing period has ended, not yet erased. */
  async dueForErase(now: Date, limit: number): Promise<string[]> {
    const t = utcTimestamp(now);
    const closingMs = RETENTION.businessClosingDays * DAY_MS;
    const legacyCut = utcTimestamp(new Date(now.getTime() - closingMs));
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "businesses"
      WHERE "status" = 'deleted' AND "pii_erased_at" IS NULL
        AND (("closing_purge_after" IS NOT NULL AND "closing_purge_after" <= ${t})
             OR ("closing_purge_after" IS NULL AND "updated_at" <= ${legacyCut}))
        AND ("legal_hold_until" IS NULL OR "legal_hold_until" <= ${t})
      ORDER BY "id" LIMIT ${limit}`;
    return rows.map((r) => r.id);
  }

  /** Erased businesses past the invoice term, candidates for the final purge. */
  async dueForPurge(now: Date, limit: number): Promise<string[]> {
    const t = utcTimestamp(now);
    const cut = utcTimestamp(
      daysBefore(now, RETENTION.invoiceFieldYears * 365),
    );
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "businesses"
      WHERE "status" = 'deleted' AND "pii_erased_at" IS NOT NULL
        AND "pii_erased_at" <= ${cut}
        AND ("legal_hold_until" IS NULL OR "legal_hold_until" <= ${t})
      ORDER BY "id" LIMIT ${limit}`;
    return rows.map((r) => r.id);
  }

  async sweep(now: Date, opts: SweepOptions): Promise<SweepResult> {
    const erase = await this.dueForErase(now, opts.maxBatches);
    const purge = await this.dueForPurge(now, opts.maxBatches);
    const detail = {
      erased: 0,
      eraseFailed: 0,
      purged: 0,
      purgeWaiting: 0,
      purgeFailed: 0,
    };
    if (opts.dryRun) {
      return {
        sweep: 'business-offboarding',
        dryRun: true,
        due: erase.length + purge.length,
        affected: 0,
        batches: 0,
        capped: false,
        detail: { eraseDue: erase.length, purgeDue: purge.length },
      };
    }
    for (const id of erase) {
      try {
        await this.offboard(id, now);
        detail.erased++;
      } catch (err) {
        detail.eraseFailed++;
        this.logger.error(
          `Offboarding erase failed for business ${id}: ${errorCode(err)}`,
        );
      }
    }
    for (const id of purge) {
      try {
        if (await this.purge(id, now)) detail.purged++;
        else detail.purgeWaiting++;
      } catch (err) {
        detail.purgeFailed++;
        this.logger.error(
          `Offboarding purge failed for business ${id}: ${errorCode(err)}`,
        );
      }
    }
    return {
      sweep: 'business-offboarding',
      dryRun: false,
      due: erase.length + purge.length,
      affected: detail.erased + detail.purged,
      batches: erase.length + purge.length,
      capped:
        erase.length >= opts.maxBatches || purge.length >= opts.maxBatches,
      detail,
    };
  }

  /** Phase 1 for one business. Idempotent; refuses a live business. */
  async offboard(
    businessId: string,
    now: Date = new Date(),
  ): Promise<OffboardSummary> {
    const summary = await this.prisma.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<
          { status: string; pii_erased_at: Date | null }[]
        >`
          SELECT "status", "pii_erased_at" FROM "businesses"
          WHERE "id" = ${businessId} FOR UPDATE`;
        if (!row || row.status !== 'deleted') {
          throw new Error('OFFBOARD_NOT_DELETED');
        }
        return this.eraseInTx(tx, businessId, now);
      },
      { timeout: 5 * 60_000, maxWait: 10_000 },
    );
    await invalidateBusinessAccess(this.cache, this.prisma, businessId);
    this.logger.log(
      `Offboarded business ${businessId}: ${summary.customers} guest(s), ${summary.orders} order copies, ${summary.devices} device(s), ${summary.memberships} membership(s)`,
    );
    return summary;
  }

  private async eraseInTx(
    tx: Prisma.TransactionClient,
    id: string,
    now: Date,
  ): Promise<OffboardSummary> {
    const scope = { businessIds: [id] };
    const guests = await eraseGuestsForRetention(tx, scope, now);

    // Guest free text and links the erase helpers don't cover.
    await tx.$executeRaw`UPDATE "orders" SET "delivery_notes" = NULL, "feedback" = NULL
      WHERE "business_id" = ${id} AND ("delivery_notes" IS NOT NULL OR "feedback" IS NOT NULL)`;
    await tx.$executeRaw`UPDATE "deliveries" SET "latitude" = NULL, "longitude" = NULL, "notes" = NULL,
      "customer_name" = NULL, "customer_phone" = 'REDACTED', "customer_address" = 'REDACTED',
      "failed_reason" = NULL, "rider_lat" = NULL, "rider_lng" = NULL, "rider_located_at" = NULL,
      "rider_token" = NULL, "rider_token_expires_at" = NULL
      WHERE "business_id" = ${id}`;
    await tx.$executeRaw`UPDATE "receipt_deliveries" SET "recipient" = 'REDACTED'
      WHERE "business_id" = ${id} AND "recipient" <> 'REDACTED'`;
    await tx.$executeRaw`UPDATE "reservations" SET "notes" = NULL, "special_requests" = NULL
      WHERE "business_id" = ${id}`;
    await tx.$executeRaw`UPDATE "waitlist_entries" SET "notes" = NULL WHERE "business_id" = ${id}`;
    await tx.$executeRaw`UPDATE "appointments" SET "notes" = NULL, "cancellation_reason" = NULL
      WHERE "business_id" = ${id}`;
    await tx.menuItemReview.deleteMany({ where: { businessId: id } });
    // CX8: visit reviews (guest text and names) and private delivery ratings.
    await tx.businessReview.deleteMany({ where: { businessId: id } });
    await tx.deliveryFeedback.deleteMany({ where: { businessId: id } });
    await tx.serviceRequest.deleteMany({ where: { businessId: id } });
    await tx.qrBlock.deleteMany({ where: { businessId: id } });

    // Staff names on the records (invoice numbers, amounts and tax lines
    // untouched). Raw SQL so `updated_at` stays.
    const staffNames =
      await tx.$executeRaw`UPDATE "orders" SET "staff_name" = ${OFFBOARDED_STAFF_NAME}
      WHERE "business_id" = ${id} AND "staff_name" IS NOT NULL
        AND "staff_name" <> ${OFFBOARDED_STAFF_NAME}`;
    await tx.$executeRaw`UPDATE "purchase_receipts" SET "received_by_name" = ${OFFBOARDED_STAFF_NAME}
      WHERE "business_id" = ${id} AND "received_by_name" IS NOT NULL`;
    await tx.$executeRaw`UPDATE "purchase_bills" SET "created_by_name" = ${OFFBOARDED_STAFF_NAME}
      WHERE "business_id" = ${id} AND "created_by_name" IS NOT NULL`;
    await tx.$executeRaw`UPDATE "purchase_returns" SET "created_by_name" = ${OFFBOARDED_STAFF_NAME}
      WHERE "business_id" = ${id} AND "created_by_name" IS NOT NULL`;
    // RX-07b: and whoever voided one.
    await tx.$executeRaw`UPDATE "vendor_payments" SET
        "created_by_name" = CASE WHEN "created_by_name" IS NULL THEN NULL ELSE ${OFFBOARDED_STAFF_NAME} END,
        "voided_by_name" = CASE WHEN "voided_by_name" IS NULL THEN NULL ELSE ${OFFBOARDED_STAFF_NAME} END
      WHERE "business_id" = ${id} AND ("created_by_name" IS NOT NULL OR "voided_by_name" IS NOT NULL)`;
    // Suppliers (RX-02): the contact person, their phone and email, and the
    // sealed bank details go. Name, GSTIN, PAN, state and address stay: they
    // are the seller on the business's purchase records (CGST s.36).
    await tx.$executeRaw`UPDATE "suppliers" SET "contact_person" = NULL, "phone" = NULL,
      "email" = NULL, "bank_details" = NULL, "bank_account_last4" = NULL
      WHERE "business_id" = ${id}`;
    await tx.$executeRaw`UPDATE "tables" SET "current_session" = NULL
      WHERE "business_id" = ${id} AND "current_session" IS NOT NULL`;

    // Devices: shared devices are the business's; deleting them deletes their
    // sessions, PIN registrations, grants, sync rows and push addresses (FK
    // cascade). A personal device never carries a business
    // (`devices_owner_check`) and is its person's.
    await tx.offlineGrant.deleteMany({ where: { businessId: id } });
    await tx.devicePinUser.deleteMany({ where: { businessId: id } });
    await tx.$executeRaw`DELETE FROM "device_pairing_codes" WHERE "business_id" = ${id}`;
    await tx.$executeRaw`DELETE FROM "device_sync_state" WHERE "business_id" = ${id}`;
    const devices = await tx.$executeRaw`DELETE FROM "devices"
      WHERE "business_id" = ${id}`;
    // Raw SQL bypasses the device-cache extension (perf PR 2): drop every
    // cached device record (all instances), now and once more after commit.
    deviceRecordCache.invalidate(null);
    setTimeout(() => deviceRecordCache.invalidate(null), 2_000).unref?.();

    // Push and notifications.
    await tx.pushSubscriptionBusiness.deleteMany({
      where: { businessId: id },
    });
    await tx.deviceToken.deleteMany({ where: { businessId: id } });
    const recipients = await tx.notificationRecipient.deleteMany({
      where: { businessId: id },
    });
    await tx.notificationLog.deleteMany({ where: { businessId: id } });

    // People: memberships end (rows stay for the history they anchor),
    // PINs and invitations go, API keys stop working.
    await tx.managerPin.deleteMany({ where: { businessId: id } });
    await tx.teamInvitation.deleteMany({ where: { businessId: id } });
    const memberships = await tx.businessUser.updateMany({
      where: { businessId: id, status: { not: TEAM_MEMBER_REMOVED } },
      data: { status: TEAM_MEMBER_REMOVED, removedAt: now, deactivatedAt: now },
    });
    const apiKeys = await tx.apiKey.updateMany({
      where: { businessId: id, revokedAt: null },
      data: { isActive: false, revokedAt: now, inactiveReason: 'revoked' },
    });

    // Assistant: tool-call rows keep the audit facts without payload; the
    // conversations and agreements go.
    await tx.agentToolCall.updateMany({
      where: { businessId: id },
      data: { input: Prisma.DbNull, output: Prisma.DbNull, errorText: null },
    });
    const sessions = await tx.agentSession.deleteMany({
      where: { businessId: id },
    });
    await tx.agentConsent.deleteMany({ where: { businessId: id } });

    // The business itself: contact, logo and settings (payment credentials,
    // privacy contact, printers) go. Name, address and business info stay:
    // they are the seller on its invoices.
    const current = await tx.business.findUniqueOrThrow({
      where: { id },
      select: { settings: true },
    });
    const tax = (current.settings as Record<string, unknown> | null)?.tax;
    const keptSettings = tax && typeof tax === 'object' ? { tax } : {};
    await tx.business.update({
      where: { id },
      data: {
        contact: {},
        logo: null,
        description: null,
        // Only the GST registration stays (seller GSTIN, legal name, regime):
        // invoices and the tax export read it.
        settings: keptSettings as Prisma.InputJsonValue,
        guestEraseNoticeAt: null,
        piiErasedAt: now,
      },
    });

    const summary: OffboardSummary = {
      ...guests,
      staffNames,
      devices,
      memberships: memberships.count,
      recipients: recipients.count,
      apiKeys: apiKeys.count,
      assistantConversations: sessions.count,
    };
    await tx.auditLog.create({
      data: {
        businessId: id,
        userId: null,
        action: 'business.offboarded',
        resource: 'business',
        resourceId: id,
        details: summary as object,
      },
    });
    await writePlatformAudit(tx, {
      actorUserId: null,
      action: 'business.offboarded',
      targetType: 'business',
      targetId: id,
      businessId: id,
      after: { ...summary },
    });
    return summary;
  }

  /**
   * Phase 2 for one business: true when the row was deleted, false while
   * audit rows or platform invoices are still inside their terms.
   */
  async purge(businessId: string, now: Date = new Date()): Promise<boolean> {
    const auditCut = utcTimestamp(daysBefore(now, RETENTION.auditPurgeDays));
    await this.prisma
      .$queryRaw`SELECT "audit_chain_purge"(${businessId}, ${auditCut})`;
    const audit = await this.prisma.auditLog.count({
      where: { businessId },
    });
    const invoiceCut = daysBefore(now, RETENTION.platformInvoiceYears * 365);
    const liveInvoices = await this.prisma.platformInvoice.count({
      where: { businessId, issuedAt: { gte: invoiceCut } },
    });
    if (audit > 0 || liveInvoices > 0) return false;

    await this.prisma.$transaction(async (tx) => {
      await tx.platformInvoice.deleteMany({
        where: { businessId, issuedAt: { lt: invoiceCut } },
      });
      // Tables keyed by business_id without a cascading FK.
      for (const table of PURGE_TABLES) {
        await tx.$executeRaw(
          Prisma.sql`DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE "business_id" = ${businessId}`,
        );
      }
      await tx.business.delete({ where: { id: businessId } });
      await writePlatformAudit(tx, {
        actorUserId: null,
        action: 'business.purged',
        targetType: 'business',
        targetId: businessId,
        businessId: null,
      });
    });
    return true;
  }
}

/** Tables with a `business_id` and no cascading foreign key to businesses. */
export const PURGE_TABLES = [
  'change_log',
  'sync_commands',
  'sync_command_failures',
  'device_sync_state',
  'device_pairing_codes',
  'offline_grants',
  'device_pin_users',
  'push_subscription_businesses',
  'customer_consent_events',
  'customer_consents',
] as const;

function errorCode(err: unknown): string {
  if (err instanceof Prisma.PrismaClientKnownRequestError)
    return `DB_${err.code}`;
  if (err instanceof Error && /^[A-Z_]+$/.test(err.message)) return err.message;
  return 'OFFBOARD_FAILED';
}

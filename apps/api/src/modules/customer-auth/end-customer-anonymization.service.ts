import { Injectable, Logger } from '@nestjs/common';
import { eraseEstimateDetails } from 'src/lib/estimates/estimate-privacy';
import { createHash } from 'crypto';
import { Prisma } from '@prisma/client';
import {
  blindIndexFilter,
  phoneIndexCandidates,
  eraseCustomerPii,
  redactCustomerCopies,
  redactGuestBookings,
  withdrawAndZeroForErase,
} from '../../lib/crypto';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../../lib/tenant';
import { closeOpenDsrsFor, openDsr } from '../../lib/privacy';
import {
  invoiceTermCutoff,
  readStatutoryTaxIds,
  restoreStatutoryTaxIds,
} from '../../lib/retention';

/**
 * GDPR erasure (Article 17) for end-customer accounts. Mirrors the staff-side
 * AnonymizationService: a 30-day grace period (deletionRequestedAt) enforced by
 * a retention cron, then in-place anonymization that preserves relational
 * integrity — the account row and its order history stay, but every piece of
 * PII is redacted.
 *
 * An end-customer spans multiple businesses (one Customer profile each), so the
 * anonymization is legitimately cross-tenant and runs inside the sanctioned
 * TenantContext.runCrossTenant escape hatch.
 */
@Injectable()
export class EndCustomerAnonymizationService {
  private readonly logger = new Logger(EndCustomerAnonymizationService.name);

  constructor(private readonly prisma: PrismaService) {}

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
  }

  /**
   * Request erasure with a 30-day grace period. The retention cron performs the
   * irreversible anonymization once the grace period lapses.
   */
  async requestDeletion(endCustomerId: string): Promise<{ message: string }> {
    const at = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.endCustomer.update({
        where: { id: endCustomerId },
        data: { deletionRequestedAt: at },
      });
      // The ledger (compliance PR-4): one open erasure request per account.
      const open = await tx.dataSubjectRequest.findFirst({
        where: {
          subjectKind: 'end_customer',
          subjectId: endCustomerId,
          kind: 'erasure',
          status: { in: ['open', 'in_progress'] },
        },
        select: { id: true },
      });
      if (!open) {
        await openDsr(tx, {
          subjectKind: 'end_customer',
          subjectId: endCustomerId,
          kind: 'erasure',
          channel: 'self_service',
          status: 'in_progress',
          receivedAt: at,
        });
      }
    });
    this.logger.log(`End-customer ${endCustomerId} requested deletion`);
    return {
      message:
        'Account deletion requested. Your data will be anonymized after 30 days. Sign in again before then to cancel.',
    };
  }

  /** Cancel a pending erasure request. */
  async cancelDeletion(endCustomerId: string): Promise<{ message: string }> {
    await this.prisma.$transaction(async (tx) => {
      await tx.endCustomer.update({
        where: { id: endCustomerId },
        data: { deletionRequestedAt: null },
      });
      await closeOpenDsrsFor(
        tx,
        {
          subjectKind: 'end_customer',
          subjectId: endCustomerId,
          kind: 'erasure',
        },
        { status: 'withdrawn', resolution: 'withdrawn' },
      );
    });
    return { message: 'Deletion request cancelled.' };
  }

  /**
   * Irreversibly anonymize an end-customer and all their PII across every
   * business they transacted with. Preserves relational structure (accounts,
   * order history) but strips identifying data. Idempotent-safe: a missing
   * account is a no-op.
   */
  async anonymizeEndCustomer(endCustomerId: string): Promise<void> {
    await TenantContext.runCrossTenant(() =>
      this.prisma.$transaction(async (tx) => {
        const ec = await tx.endCustomer.findUnique({
          where: { id: endCustomerId },
        });
        if (!ec) return;

        const idHash = this.hash(endCustomerId);

        // 1. Redact the end-customer identity. email/phoneNumber are unique, so
        // use the id hash to keep the redacted values distinct.
        await tx.endCustomer.update({
          where: { id: endCustomerId },
          data: {
            name: 'Deleted User',
            email: `deleted-${idHash}@redacted.local`,
            phoneNumber: `REDACTED-${idHash}`,
            image: null,
            emailVerified: false,
            phoneNumberVerified: false,
            phoneNumberVerifiedAt: null,
            marketingOptIn: false,
            ageConfirmedAt: null,
            noticeVersion: null,
            // CX10: the notification switches go with the account.
            notifyPrefs: {},
          },
        });

        // 2. Redact the per-business Customer profiles that reference this
        // account, plus walk-in profiles with the same phone that were never
        // linked (matched on the global phone blind index), and the copies
        // orders, payments, deliveries and receipts made of them (BE-CUS-30).
        // Per-row placeholders, so two profiles never collide (BE-CUS-13).
        // Only a verified phone proves the walk-in rows are this person's.
        const walkInIds = await this.walkInCustomerIds(
          tx,
          ec.phoneNumberVerified ? ec.phoneNumber : null,
        );
        // An invoice the law requires to name its recipient (CGST Rule 46,
        // compliance PR-3/PR-4) keeps the name and address; the phone and
        // email go everywhere.
        const invoiceCutoff = invoiceTermCutoff(new Date());
        const keepStatutory = { invoiceCutoff };
        // A GST-registered buyer's GSTIN stays while its invoices are inside
        // their term (Rule 46(e)): read before the erase, written back after.
        const linkedIds = (
          await tx.customer.findMany({
            where: { endCustomerId },
            select: { id: true, businessId: true },
          })
        ).reduce(
          (m, c) =>
            m.set(c.businessId, [...(m.get(c.businessId) ?? []), c.id]),
          new Map<string, string[]>(),
        );
        const keepTaxIds = [];
        for (const [businessId, ids] of [...linkedIds, ...walkInIds]) {
          keepTaxIds.push(
            ...(await readStatutoryTaxIds(
              tx,
              { businessId, customerIds: ids },
              invoiceCutoff,
            )),
          );
        }
        // RX-70: the notes on their estimates and the estimates' links go.
        for (const [businessId, ids] of [...linkedIds, ...walkInIds]) {
          await eraseEstimateDetails(tx, {
            businessId,
            customerId: { in: ids },
          });
        }
        await redactCustomerCopies(tx, { endCustomerId }, { keepStatutory });
        // Reservations and waitlist entries, by phone index, before
        // eraseCustomerPii nulls it (compliance PR-2).
        await redactGuestBookings(tx, { endCustomerId });
        for (const [businessId, ids] of walkInIds) {
          await redactCustomerCopies(
            tx,
            { businessId, customerIds: ids },
            { keepStatutory },
          );
          await redactGuestBookings(tx, { businessId, customerIds: ids });
          await withdrawAndZeroForErase(tx, { businessId, customerIds: ids });
          await eraseCustomerPii(tx, { businessId, customerIds: ids }, null);
        }
        await withdrawAndZeroForErase(tx, { endCustomerId });
        await eraseCustomerPii(tx, { endCustomerId }, null);
        await restoreStatutoryTaxIds(tx, keepTaxIds);

        // 2a. Review text is theirs (compliance PR-4); the rating stays,
        // linked only to the anonymised account.
        await tx.menuItemReview.updateMany({
          where: { endCustomerId },
          data: { comment: null },
        });
        // CX8: the same for visit reviews: their words and the name they
        // showed go (a public review then reads "Verified guest"); the stars
        // stay with the anonymised account. Reviews on their profiles'
        // orders count too (written before a profile was linked, or on a
        // walk-in profile with their verified phone), as do the private
        // delivery ratings and the pre-CX8 JSON copy on those orders.
        const profileIds = [
          ...[...linkedIds.values()].flat(),
          ...[...walkInIds.values()].flat(),
        ];
        // QA-6 P1-3: plus every order the account placed itself (a Google
        // sign-in's order on a typed phone's profile), as the export has.
        const profileOrderIds = (
          await tx.order.findMany({
            where: profileIds.length
              ? {
                  OR: [{ customerId: { in: profileIds } }, { endCustomerId }],
                }
              : { endCustomerId },
            select: { id: true },
          })
        ).map((o) => o.id);
        await tx.businessReview.updateMany({
          where: profileOrderIds.length
            ? { OR: [{ endCustomerId }, { orderId: { in: profileOrderIds } }] }
            : { endCustomerId },
          data: { text: null, displayName: null },
        });
        if (profileOrderIds.length) {
          await tx.menuItemReview.updateMany({
            where: { orderId: { in: profileOrderIds }, comment: { not: null } },
            data: { comment: null },
          });
          await tx.deliveryFeedback.deleteMany({
            where: { orderId: { in: profileOrderIds } },
          });
          await tx.order.updateMany({
            where: {
              id: { in: profileOrderIds },
              NOT: { feedback: { equals: Prisma.AnyNull } },
            },
            data: { feedback: Prisma.DbNull },
          });
        }

        // 2b. Saved addresses are the account's own PII.
        await tx.endCustomerAddress.deleteMany({ where: { endCustomerId } });
        // 2c. CX10: the account's push browsers (sealed endpoints) and any
        // browser that followed one of its orders by the link.
        await tx.guestPushSubscription.deleteMany({
          where: profileOrderIds.length
            ? { OR: [{ endCustomerId }, { orderId: { in: profileOrderIds } }] }
            : { endCustomerId },
        });

        // 3. Delete auth artifacts (sessions, OAuth/password accounts). Both
        // cascade on account delete, but the account row is retained, so remove
        // them explicitly.
        await tx.endCustomerSession.deleteMany({ where: { endCustomerId } });
        await tx.endCustomerAccount.deleteMany({ where: { endCustomerId } });

        // 4. Purge verification tokens keyed by the (now redacted) identifiers.
        const identifiers = [ec.email, ec.phoneNumber].filter(
          (v): v is string => !!v,
        );
        if (identifiers.length > 0) {
          await tx.endCustomerVerification.deleteMany({
            where: { identifier: { in: identifiers } },
          });
        }

        // The ledger (compliance PR-4): the erasure request is answered.
        await closeOpenDsrsFor(
          tx,
          {
            subjectKind: 'end_customer',
            subjectId: endCustomerId,
            kind: 'erasure',
          },
          { status: 'completed', resolution: 'fulfilled' },
        );

        this.logger.log(
          `Anonymized end-customer ${endCustomerId} (hash: ${idHash})`,
        );
      }),
    );
  }

  /**
   * Walk-in `Customer` rows (no end-customer link) with this phone, grouped by
   * business. Matched on the blind index, which is global by design
   * (BE-CUS-53), so this finds the person's walk-in records everywhere.
   */
  private async walkInCustomerIds(
    tx: Prisma.TransactionClient,
    phone: string | null,
  ): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    const candidates = phone ? phoneIndexCandidates(phone) : [];
    if (candidates.length === 0) return out;
    const rows = await tx.customer.findMany({
      where: { phoneIndex: blindIndexFilter(candidates), endCustomerId: null },
      select: { id: true, businessId: true },
    });
    for (const r of rows) {
      out.set(r.businessId, [...(out.get(r.businessId) ?? []), r.id]);
    }
    return out;
  }
}

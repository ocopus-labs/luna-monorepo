import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RETENTION, privacySettingsOf } from '@ocopus/domain';
import { eraseGuestsForRetention, utcTimestamp } from 'src/lib/retention';
import { MailService } from 'src/modules/mail/mail.service';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  DAY_MS,
  type SweepOptions,
  type SweepResult,
} from './retention.config';

const HOUR_MS = 3_600_000;
const YEAR_MS = 365 * DAY_MS;

/**
 * Inactive-guest erasure (compliance PR-3). The restaurant is its guests'
 * data fiduciary, so this is **off unless the restaurant turns it on**
 * (`settings.privacy.inactiveGuestEraseYears`, one of
 * `RETENTION.inactiveGuest.allowedYears`). When on:
 *
 * 1. A run that finds guests with no order, appointment or edit for that
 *    many years (linked orders, walk-in orders matched by the phone's blind
 *    index, appointments, edits) emails the owner how many and when, and stamps
 *    `restaurants.guest_erase_notice_at` (DPDP Rules 2025, Rule 8(2)
 *    pattern: notice before erasure).
 * 2. At least `noticeHours` (48) later, the guests who were already due at
 *    the notice and have stayed inactive since are crypto-erased, exactly
 *    like a DSR erase except that statutory invoices keep the recipient
 *    (`eraseGuestsForRetention`). The stamp is cleared.
 *
 * A notice older than `noticeStaleDays` (the setting was turned off and on)
 * is replaced by a fresh one; turning the setting off clears it. One audit
 * row per business per erase, counts only.
 */
@Injectable()
export class InactiveGuestService {
  private readonly logger = new Logger(InactiveGuestService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly mail?: MailService,
  ) {}

  /** Live customers of one business with no activity since `cut`. */
  private dueSql(businessId: string, cut: Date): Prisma.Sql {
    const t = utcTimestamp(cut);
    return Prisma.sql`c."business_id" = ${businessId}
      AND c."status" IN ('active', 'inactive') AND c."erased_at" IS NULL
      AND c."created_at" < ${t} AND c."updated_at" < ${t}
      AND NOT EXISTS (SELECT 1 FROM "orders" o WHERE o."business_id" = c."business_id"
                      AND o."customer_id" = c."id" AND o."created_at" >= ${t})
      AND NOT EXISTS (SELECT 1 FROM "orders" w WHERE w."business_id" = c."business_id"
                      AND c."phone_index" IS NOT NULL
                      AND w."customer_info"->>'phoneIndex' = c."phone_index"
                      AND w."created_at" >= ${t})
      AND NOT EXISTS (SELECT 1 FROM "appointments" a WHERE a."business_id" = c."business_id"
                      AND a."customer_id" = c."id" AND a."created_at" >= ${t})
      AND NOT EXISTS (SELECT 1 FROM "customer_wallets" sv WHERE sv."business_id" = c."business_id"
                      AND sv."customer_id" = c."id" AND sv."balance" > 0)
      AND NOT EXISTS (SELECT 1 FROM "wallet_entries" we WHERE we."business_id" = c."business_id"
                      AND we."customer_id" = c."id" AND we."created_at" >= ${t})`;
  }

  async countDue(businessId: string, cut: Date): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "customers" c WHERE ${this.dueSql(businessId, cut)}`;
    return Number(rows[0]?.n ?? 0);
  }

  async sweep(now: Date, opts: SweepOptions): Promise<SweepResult> {
    const businesses = await this.prisma.business.findMany({
      where: {
        status: 'active',
        OR: [
          {
            settings: {
              path: ['privacy', 'inactiveGuestEraseYears'],
              not: Prisma.AnyNull,
            },
          },
          { guestEraseNoticeAt: { not: null } },
        ],
      },
      select: {
        id: true,
        name: true,
        settings: true,
        guestEraseNoticeAt: true,
        owner: { select: { email: true, anonymizedAt: true } },
      },
    });

    const detail = {
      businesses: 0,
      noticed: 0,
      waiting: 0,
      erased: 0,
      cleared: 0,
    };
    let due = 0;
    let affected = 0;
    let batches = 0;
    let capped = false;

    for (const b of businesses) {
      const years = privacySettingsOf(b.settings).inactiveGuestEraseYears;
      const notice = b.guestEraseNoticeAt;
      if (!years) {
        if (notice && !opts.dryRun) {
          await this.prisma.business.update({
            where: { id: b.id },
            data: { guestEraseNoticeAt: null },
          });
          detail.cleared++;
        }
        continue;
      }
      detail.businesses++;
      const ageMs = notice ? now.getTime() - notice.getTime() : Infinity;
      const stale = ageMs > RETENTION.inactiveGuest.noticeStaleDays * DAY_MS;

      if (!notice || stale) {
        const n = await this.countDue(
          b.id,
          new Date(now.getTime() - years * YEAR_MS),
        );
        due += n;
        if (n === 0) {
          if (notice && !opts.dryRun) {
            await this.prisma.business.update({
              where: { id: b.id },
              data: { guestEraseNoticeAt: null },
            });
          }
          continue;
        }
        if (opts.dryRun) continue;
        // No erase without a notice the owner was actually sent: the stamp
        // is set only after the email is accepted (or suppressed by
        // MAIL_DELIVERY=off in a test environment).
        if (await this.notifyOwner(b, n, years, now)) {
          await this.prisma.business.update({
            where: { id: b.id },
            data: { guestEraseNoticeAt: now },
          });
          detail.noticed++;
        }
        continue;
      }

      if (ageMs < RETENTION.inactiveGuest.noticeHours * HOUR_MS) {
        detail.waiting++;
        continue;
      }

      // Only those already due at the notice and still inactive since.
      const cut = new Date(notice.getTime() - years * YEAR_MS);
      const n = await this.countDue(b.id, cut);
      due += n;
      if (opts.dryRun) continue;
      let erased = 0;
      let last = 0;
      let i = 0;
      for (; i < opts.maxBatches; i++) {
        const ids = await this.prisma.$queryRaw<{ id: string }[]>`
          SELECT c."id" FROM "customers" c WHERE ${this.dueSql(b.id, cut)}
          ORDER BY c."id" LIMIT ${opts.batchSize}`;
        last = ids.length;
        if (!last) break;
        const summary = await this.prisma.$transaction(
          (tx) =>
            eraseGuestsForRetention(
              tx,
              { businessId: b.id, customerIds: ids.map((r) => r.id) },
              now,
            ),
          { timeout: 60_000 },
        );
        erased += summary.customers;
        await this.prisma.auditLog.create({
          data: {
            businessId: b.id,
            userId: null,
            action: 'customer.retention_erase',
            resource: 'customer',
            resourceId: null,
            details: { ...summary, inactiveYears: years } as object,
          },
        });
        if (last < opts.batchSize) break;
      }
      batches += i + 1;
      if (i >= opts.maxBatches && last >= opts.batchSize) capped = true;
      affected += erased;
      // Done (or capped: the next run continues under the same notice).
      if (!capped) {
        await this.prisma.business.update({
          where: { id: b.id },
          data: { guestEraseNoticeAt: null },
        });
      }
      detail.erased += erased;
    }

    return {
      sweep: 'inactive-guests',
      dryRun: opts.dryRun,
      due,
      affected,
      batches,
      capped,
      detail,
    };
  }

  private async notifyOwner(
    b: {
      id: string;
      name: string;
      owner: { email: string; anonymizedAt: Date | null } | null;
    },
    count: number,
    years: number,
    now: Date,
  ): Promise<boolean> {
    if (!this.mail || !b.owner || b.owner.anonymizedAt) {
      this.logger.warn(
        `Inactive-guest notice for business ${b.id} not sent: no reachable owner; erase skipped`,
      );
      return false;
    }
    const when = new Date(
      now.getTime() + RETENTION.inactiveGuest.noticeHours * HOUR_MS,
    );
    const date = new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    }).format(when);
    try {
      await this.mail.sendBillingNotice(
        b.owner.email,
        {
          subject: `${count} inactive guest record(s) will be erased`,
          preheader: `Erasure on ${date} under your guest retention setting.`,
          heading: 'Inactive guests will be erased',
          paragraphs: [
            `${b.name} is set to erase guests with no visit for ${years} year(s). ${count} guest record(s) qualify and will be erased on or after ${date} (IST).`,
            'Their name, phone, email and address are removed from the guest record and every copy on orders and bookings. Order totals, tax and invoice numbers stay, and invoices that legally need the buyer keep their name and address.',
            'To keep them, change the setting in Settings › Guest privacy before then.',
          ],
          actions: [],
        },
        `inactive-guests:${b.id}:${now.toISOString().slice(0, 10)}`,
      );
      return true;
    } catch (err) {
      // Logged without the address; the next run tries again.
      this.logger.warn(
        `Inactive-guest notice for business ${b.id} not sent: ${(err as Error).name}`,
      );
      return false;
    }
  }
}

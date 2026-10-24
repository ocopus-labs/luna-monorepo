import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { CronLock } from 'src/lib/locks';
import {
  formatDateOnlyInTz,
  wallClockMinutesOf,
} from 'src/lib/common/utils/date.util';
import { PrismaService } from 'src/modules/prisma';
import { EinvoiceDeadlineService } from './einvoice-deadline.service';

/** Businesses looked at per tick. */
const BATCH = 500;
/** The hourly classification looks back this far (one missed tick is covered). */
const CLASSIFY_LOOKBACK_MS = 2 * 60 * 60_000;
/** The daily scan runs on the first tick at or after 09:00 business time. */
const SCAN_FROM_MINUTE = 9 * 60;

interface Candidate {
  id: string;
  timezone: string;
}

/**
 * `EinvoiceDeadlineScheduler` (TAX-3): hourly, under `@CronLock` so one
 * instance runs it, for every active business whose tax settings put it
 * under the 30-day IRN limit (GST, e-invoicing on, AATO ₹10 crore or more;
 * the service re-checks with the domain reader):
 *
 * - classify the orders touched in the last 2 hours (an open B2B order is
 *   stamped before a till may take its payment offline);
 * - once per business-calendar day, from 09:00 business time, run the daily
 *   scan (classify the window, flag, email owners). The day is claimed in
 *   `notice_deliveries` (`einvoice:scan:<business>:<day>`), so a second
 *   instance or tick is a no-op.
 */
@Injectable()
export class EinvoiceDeadlineScheduler {
  private readonly logger = new Logger(EinvoiceDeadlineScheduler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly deadlines: EinvoiceDeadlineService,
  ) {}

  @Cron('0 20 * * * *')
  @CronLock('tax:einvoice-deadline', { ttlMs: 20 * 60_000 })
  async tick(now: Date = new Date()): Promise<{ scanned: number }> {
    let scanned = 0;
    for (const c of await this.candidates()) {
      try {
        await this.deadlines.classify(c.id, {
          since: new Date(now.getTime() - CLASSIFY_LOOKBACK_MS),
        });
        if (await this.dueToday(c, now)) {
          await this.deadlines.scanBusiness(c.id, now);
          scanned += 1;
        }
      } catch (err) {
        this.logger.warn(
          `e-invoice deadline for ${c.id} failed this tick: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'unknown'}`,
        );
      }
    }
    return { scanned };
  }

  /** Past 09:00 locally and today's scan not claimed yet: claim it. */
  async dueToday(c: Candidate, now: Date): Promise<boolean> {
    if (wallClockMinutesOf(now, c.timezone) < SCAN_FROM_MINUTE) return false;
    const day = formatDateOnlyInTz(now, c.timezone);
    const claimed = await this.prisma.noticeDelivery.createMany({
      data: [
        {
          noticeKey: `einvoice:scan:${c.id}:${day}`,
          userId: 'system',
          businessId: c.id,
          status: 'suppressed',
          error: 'scan',
        },
      ],
      skipDuplicates: true,
    });
    return claimed.count > 0;
  }

  /** Active businesses on a real zone whose stored tax settings opt in. */
  private async candidates(): Promise<Candidate[]> {
    return this.prisma.$queryRaw<Candidate[]>(Prisma.sql`
      SELECT r.id, r.timezone
      FROM businesses r
      JOIN pg_timezone_names tz ON tz.name = r.timezone
      WHERE r.status = 'active'
        AND (r.settings->'tax'->>'enabled') = 'true'
        AND (r.settings->'tax'->>'regime') = 'gst_india'
        AND (r.settings->'tax'->'gstConfig'->>'eInvoiceEnabled') = 'true'
        AND (r.settings->'tax'->'gstConfig'->'einvoice'->>'aatoBand') = '10cr_plus'
      ORDER BY r.id
      LIMIT ${BATCH}`);
  }
}

import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { DAILY_SUMMARY_LIMITS, dailySummarySettingsOf } from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import {
  formatDateOnlyInTz,
  minutesOfDay,
  wallClockMinutesOf,
} from 'src/lib/common/utils/date.util';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  DailySummaryDataService,
  shiftDay,
} from './daily-summary-data.service';
import { DailySummarySenderService } from './daily-summary-sender.service';

/** Businesses looked at per tick (the rest wait 5 minutes). */
const BATCH = 200;

interface Candidate {
  id: string;
  timezone: string;
}

/**
 * `DailySummaryScheduler` (§1.7, WA-06): every 5 minutes, under `@CronLock`
 * so one instance runs it, pick the businesses that have the summary on, an
 * active recipient without a row for yesterday's business day, and a local
 * time at or past their `sendAt`; queue yesterday's summary for them. The
 * per-recipient row key makes a second run (or a second instance) a no-op.
 *
 * "Yesterday" is on each business's own clock (`Restaurant.timezone`), and
 * the send window ends at local midnight: a summary never goes out a day
 * late. Plan entitlement is resolved per business at send time (Starter and
 * up on WhatsApp; email otherwise).
 */
@Injectable()
export class DailySummaryScheduler {
  private readonly logger = new Logger(DailySummaryScheduler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly data: DailySummaryDataService,
    private readonly sender: DailySummarySenderService,
  ) {}

  @Cron('0 */5 * * * *')
  @CronLock('notifications:daily-summary', { ttlMs: 4 * 60_000 })
  async tick(now: Date = new Date()): Promise<number> {
    const candidates = await this.candidates();
    let queued = 0;
    for (const c of candidates) {
      try {
        queued += await this.runOne(c.id, now);
      } catch (err) {
        this.logger.warn(
          `daily summary for ${c.id} failed this tick: ${err instanceof Error ? err.message.split('\n')[0].slice(0, 200) : 'unknown'}`,
        );
      }
    }
    if (queued > 0) this.logger.log(`daily summary: ${queued} queued`);
    return queued;
  }

  /**
   * Retention (daily, 03:30 server time): a recipient of a member who left
   * the business more than 30 days ago is deleted (their number with it;
   * deliveries cascade), and WhatsApp webhook events older than 90 days go.
   */
  @Cron('0 30 3 * * *')
  @CronLock('notifications:daily-summary-retention', { ttlMs: 10 * 60_000 })
  async sweep(): Promise<{ recipients: number; events: number }> {
    const recipients = await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM notification_recipients nr
      USING business_users bu
      WHERE bu.restaurant_id = nr.restaurant_id
        AND bu.user_id = nr.user_id
        AND bu.status = 'removed'
        AND bu.removed_at < now() - make_interval(days => ${DAILY_SUMMARY_LIMITS.leftRetentionDays})`);
    const events = await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM webhook_events
      WHERE provider = 'whatsapp'
        AND created_at < now() - make_interval(days => ${DAILY_SUMMARY_LIMITS.webhookRetentionDays})`);
    if (recipients + events > 0) {
      this.logger.log(
        `daily summary retention: ${recipients} recipients, ${events} webhook events deleted`,
      );
    }
    return { recipients, events };
  }

  /** One business: due now? then queue yesterday's summary. */
  async runOne(restaurantId: string, now: Date = new Date()): Promise<number> {
    const b = await this.data.business(restaurantId, now);
    if (!b) return 0;
    const settings = dailySummarySettingsOf(b.settings);
    if (!settings.enabled) return 0;
    const sendAt = minutesOfDay(settings.sendAt) ?? 9 * 60;
    if (wallClockMinutesOf(now, b.timeZone) < sendAt) return 0;
    const day = shiftDay(formatDateOnlyInTz(now, b.timeZone), -1);
    const r = await this.sender.enqueueBusiness(b, day, now);
    return r.queued;
  }

  /**
   * Enabled, active businesses on a real zone, past their send time, with
   * an active recipient that has no scheduled row for that business's
   * yesterday.
   */
  private async candidates(): Promise<Candidate[]> {
    return this.prisma.$queryRaw<Candidate[]>(Prisma.sql`
      SELECT r.id, r.timezone
      FROM restaurants r
      JOIN pg_timezone_names tz ON tz.name = r.timezone
      WHERE r.status = 'active'
        AND (r.settings->'notifications'->'dailySummary'->>'enabled') = 'true'
        -- Due: the business clock is at or past its send time (default 09:00).
        AND (now() AT TIME ZONE r.timezone)::time >= (CASE
              WHEN (r.settings->'notifications'->'dailySummary'->>'sendAt') ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
              THEN (r.settings->'notifications'->'dailySummary'->>'sendAt')::time
              ELSE TIME '09:00' END)
        AND EXISTS (
          SELECT 1 FROM notification_recipients nr
          WHERE nr.restaurant_id = r.id
            AND nr.status = 'active'
            AND NOT EXISTS (
              SELECT 1 FROM daily_summary_deliveries d
              WHERE d.recipient_id = nr.id
                AND d.kind = 'scheduled'
                AND d.business_day = ((now() AT TIME ZONE r.timezone)::date - 1)
            )
        )
      ORDER BY r.id
      LIMIT ${BATCH}`);
  }
}

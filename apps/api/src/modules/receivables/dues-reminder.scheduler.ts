import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import {
  duesReminderSettingsOf,
  duesReminderWeekKey,
  isQuietHour,
  type DuesReminderSettings,
} from '@ocopus/domain';
import { CronLock } from 'src/lib/locks';
import {
  isValidTimeZone,
  wallClockMinutesOf,
} from 'src/lib/common/utils/date.util';
import { PrismaService } from 'src/modules/prisma';
import type { ReceivableSummary } from 'src/lib/receivables';
import { DuesReminderService, type DuesRun } from './dues-reminder.service';
import { ReceivablesService } from './receivables.service';
import { isReminderDue, lastRemindedAt } from './reminder-state';

interface RunResult {
  looked: boolean;
  sent: number;
  skipped: number;
}

interface DueQuery {
  businessId: string;
  settings: DuesReminderSettings;
  weekKey: string;
  today: string;
  now: Date;
}

/** Businesses read per page (every enabled one is looked at each tick). */
const BUSINESS_BATCH = 200;
/** Reminders sent per business per tick (the rest wait 15 minutes). */
const PER_BUSINESS = 50;

/**
 * RX-69: every 15 minutes, under `@CronLock` so one instance runs it, send
 * the scheduled dues reminders. Only businesses that turned the schedule on
 * (`receivable_reminder_settings.enabled`, off by default) and are active;
 * never inside their quiet hours (business clock). A customer is reminded
 * when their oldest unpaid bill is at least `overdueDays` past due and
 * nobody reminded them (by hand or the schedule) in the last 7 days; one
 * scheduled reminder per customer per ISO week (the partial unique index),
 * so a second tick or instance is a no-op. Batched; logs counts only.
 */
@Injectable()
export class DuesReminderScheduler {
  private readonly logger = new Logger(DuesReminderScheduler.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly receivables: ReceivablesService,
    private readonly reminders: DuesReminderService,
  ) {}

  @Cron('0 */15 * * * *')
  @CronLock('receivables:dues-reminders', { ttlMs: 14 * 60_000 })
  async tick(
    now: Date = new Date(),
  ): Promise<{ businesses: number; sent: number; skipped: number }> {
    let businesses = 0;
    let sent = 0;
    let skipped = 0;
    // Every enabled business, a page at a time (cursor on the key), so the
    // 201st is reached in the same tick.
    let after: string | undefined;
    for (;;) {
      const rows = await this.prisma.receivableReminderSettings.findMany({
        where: { enabled: true, ...(after && { businessId: { gt: after } }) },
        orderBy: { businessId: 'asc' },
        take: BUSINESS_BATCH,
      });
      for (const row of rows) {
        try {
          const r = await this.runOne(row.businessId, row, now);
          if (r.looked) businesses += 1;
          sent += r.sent;
          skipped += r.skipped;
        } catch (err) {
          this.logger.warn(
            `dues reminders: a business failed this tick (${(err as Error).name})`,
          );
        }
      }
      if (rows.length < BUSINESS_BATCH) break;
      after = rows[rows.length - 1].businessId;
    }
    if (sent + skipped > 0) {
      this.logger.log(
        `dues reminders: ${businesses} businesses, ${sent} sent, ${skipped} skipped`,
      );
    }
    return { businesses, sent, skipped };
  }

  /** One business: active, outside quiet hours, then its due customers. */
  async runOne(
    businessId: string,
    rawSettings: unknown,
    now: Date,
  ): Promise<RunResult> {
    const settings = duesReminderSettingsOf(rawSettings);
    const none = { looked: false, sent: 0, skipped: 0 };
    if (!settings.enabled) return none;
    if (!(await this.openNow(businessId, settings, now))) return none;
    const { summaries, currency, today } = await this.receivables.summariesOf(
      businessId,
      null,
    );
    const late = [...summaries.entries()].filter(([, s]) =>
      isReminderDue(settings, s, null, today, now),
    );
    if (!late.length) return { looked: true, sent: 0, skipped: 0 };
    const weekKey = duesReminderWeekKey(today);
    const due = await this.dueOf(late, {
      businessId,
      settings,
      weekKey,
      today,
      now,
    });
    const run: DuesRun = {
      businessId,
      currency,
      settings,
      trigger: 'scheduled',
      actor: null,
      weekKey,
      now,
    };
    return this.remindAll(run, due);
  }

  /** The business is active and, on its own clock, outside its quiet hours. */
  private async openNow(
    businessId: string,
    settings: DuesReminderSettings,
    now: Date,
  ): Promise<boolean> {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
      select: { status: true, timezone: true },
    });
    if (!business || business.status !== 'active') return false;
    const tz = isValidTimeZone(business.timezone ?? '')
      ? business.timezone
      : 'Asia/Kolkata';
    return !isQuietHour(
      wallClockMinutesOf(now, tz),
      settings.quietStart,
      settings.quietEnd,
    );
  }

  /** The late customers not yet reminded this week nor in the gap, capped per tick. */
  private async dueOf(
    late: Array<[string, ReceivableSummary]>,
    q: DueQuery,
  ): Promise<Array<[string, ReceivableSummary]>> {
    const { businessId, settings, weekKey, today, now } = q;
    const ids = late.map(([id]) => id);
    const [last, thisWeek] = await Promise.all([
      lastRemindedAt({ db: this.prisma, businessId }, ids),
      this.prisma.receivableReminder.findMany({
        where: {
          businessId,
          trigger: 'scheduled',
          weekKey,
          customerId: { in: ids },
        },
        select: { customerId: true },
      }),
    ]);
    const done = new Set(thisWeek.map((r) => r.customerId));
    return late
      .filter(
        ([id, s]) =>
          !done.has(id) &&
          isReminderDue(settings, s, last.get(id) ?? null, today, now),
      )
      .slice(0, PER_BUSINESS);
  }

  private async remindAll(
    run: DuesRun,
    due: Array<[string, ReceivableSummary]>,
  ): Promise<RunResult> {
    let sent = 0;
    let skipped = 0;
    for (const [customerId, summary] of due) {
      const r = await this.reminders.remindOne(run, { customerId, summary });
      if (r.status === 'sent' || r.status === 'suppressed') sent += 1;
      else skipped += 1;
    }
    return { looked: true, sent, skipped };
  }
}

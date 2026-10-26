import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { EXPENSE_STATUSES } from '@ocopus/domain';
import { touchAccounting } from 'src/lib/accounting';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import {
  approvalColumns,
  approvalContext,
  decideApproval,
} from './expense-approval';

@Injectable()
export class ExpenseSchedulerService {
  private readonly logger = new Logger(ExpenseSchedulerService.name);

  constructor(private prisma: PrismaService) {}

  /**
   * Add the pending copy each repeating expense is due (BE-FIN-15).
   *
   * - "Today" is the business's own day (`Restaurant.timezone`).
   * - Rejected templates never generate; a stopped one (`isRecurring` false)
   *   isn't read at all; nothing is added after `recurringEndDate`.
   * - A copy is linked to its template (`recurringSourceId`), and
   *   `(recurringSourceId, expenseDate)` is unique, so a re-run, a second
   *   instance, a same-title manual expense or a renamed template can neither
   *   suppress nor duplicate a period.
   */
  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  @CronLock('expense:recurring')
  async processRecurringExpenses(): Promise<void> {
    this.logger.log('Processing recurring expenses...');

    const recurringExpenses = await this.prisma.expense.findMany({
      where: {
        isRecurring: true,
        recurringFrequency: { not: null },
        status: { not: EXPENSE_STATUSES.REJECTED },
      },
      include: {
        business: { select: { timezone: true, currency: true } },
      },
    });

    let created = 0;
    let skipped = 0;

    for (const expense of recurringExpenses) {
      try {
        const tz = expense.business?.timezone;
        const bizTimezone = tz && isValidTimeZone(tz) ? tz : 'UTC';
        // Anchor on the template's own expenseDate: the template *is* the
        // first occurrence, so generation starts one period after it. Every
        // occurrence missed in the catch-up window is added, oldest first.
        const periods = this.computeDuePeriods(
          expense.expenseDate ?? expense.createdAt,
          expense.recurringFrequency,
          bizTimezone,
        );
        if (periods.length === 0) {
          skipped++;
          continue;
        }

        // A copy is approved like the template's author would add it (D8):
        // an owner's straight away, a manager's waits for an owner.
        const who = await approvalContext(
          this.prisma,
          expense.businessId,
          expense.createdBy,
        );
        const decision = decideApproval(who.role, who.otherApprovers);

        for (const period of periods) {
          // Nothing after the end date (both calendar dates, D9).
          if (
            expense.recurringEndDate &&
            period.due.getTime() > expense.recurringEndDate.getTime()
          ) {
            skipped++;
            continue;
          }

          // De-duplicate on the period, not the exact date: a copy filed
          // under an older anchor (the template's date was edited, or moved
          // by the D9 date migration) still counts for its period.
          const existingForPeriod = await this.prisma.expense.findFirst({
            where: {
              businessId: expense.businessId,
              recurringSourceId: expense.id,
              expenseDate: { gt: period.previous, lte: period.due },
            },
            select: { id: true },
          });
          if (existingForPeriod) {
            skipped++;
            continue;
          }

          try {
            await this.prisma.$transaction(async (tx) => {
              const copy = await tx.expense.create({
                data: {
                  businessId: expense.businessId,
                  categoryId: expense.categoryId,
                  title: expense.title,
                  description: expense.description,
                  amount: expense.amount,
                  // The business's currency (BE-FIN-32), not a legacy default
                  // the template may still carry.
                  currency: expense.business?.currency || expense.currency,
                  expenseDate: period.due,
                  paymentMethod: expense.paymentMethod,
                  vendorName: expense.vendorName,
                  vendorContact: expense.vendorContact,
                  receiptUrl: expense.receiptUrl,
                  taxAmount: expense.taxAmount,
                  taxPercentage: expense.taxPercentage,
                  isRecurring: false, // A copy is not itself a template
                  recurringSourceId: expense.id,
                  tags: expense.tags,
                  ...approvalColumns(decision, expense.createdBy, new Date()),
                  createdBy: expense.createdBy,
                },
              });
              // RX-28: an auto-approved copy is in the books at once.
              await touchAccounting(tx, {
                businessId: expense.businessId,
                docType: 'expense',
                docIds: [copy.id],
              });
            });
            created++;
          } catch (error) {
            // Another run added this period between the read and the write.
            if ((error as { code?: string })?.code === 'P2002') {
              skipped++;
              continue;
            }
            throw error;
          }
        }
      } catch (error) {
        this.logger.error(
          `Failed to process recurring expense ${expense.id}: ${(error as Error).message}`,
        );
      }
    }

    this.logger.log(
      `Recurring expenses processed: ${created} created, ${skipped} skipped`,
    );
  }

  /**
   * The most recent occurrence of a recurring expense that is due (on or
   * before today in the business's timezone), and the occurrence before it.
   *
   * Occurrence 0 is the anchor (the template itself), so this returns `null`
   * until at least one full period has passed — the template's own period is
   * never cloned. Occurrences are computed from the anchor each time rather
   * than by repeated stepping, and month/year steps clamp to the last day of
   * the target month, so a template on the 31st recurs on Feb 28/29, Apr 30…
   * instead of drifting into the following month.
   *
   * All arithmetic is on UTC calendar dates to avoid drift when the server's
   * timezone differs from the restaurant's.
   */
  computeCurrentPeriod(
    anchor: Date,
    frequency: string | null,
    timezone = 'UTC',
  ): {
    due: Date;
    previous: Date;
    k: number;
    occurrence: (k: number) => Date;
    today: number;
  } | null {
    const nowInTz = new Date(
      new Date().toLocaleString('en-US', { timeZone: timezone }),
    );
    const today = Date.UTC(
      nowInTz.getFullYear(),
      nowInTz.getMonth(),
      nowInTz.getDate(),
    );
    const base = new Date(
      Date.UTC(
        anchor.getUTCFullYear(),
        anchor.getUTCMonth(),
        anchor.getUTCDate(),
      ),
    );

    const occurrence = (k: number): Date => {
      switch (frequency) {
        case 'daily':
          return new Date(base.getTime() + k * DAY_MS);
        case 'weekly':
          return new Date(base.getTime() + k * 7 * DAY_MS);
        case 'monthly':
          return addMonthsClamped(base, k);
        case 'yearly':
          return addMonthsClamped(base, k * 12);
        default:
          return base;
      }
    };

    let k: number;
    switch (frequency) {
      case 'daily':
        k = Math.floor((today - base.getTime()) / DAY_MS);
        break;
      case 'weekly':
        k = Math.floor((today - base.getTime()) / (7 * DAY_MS));
        break;
      case 'monthly': {
        const t = new Date(today);
        k =
          (t.getUTCFullYear() - base.getUTCFullYear()) * 12 +
          (t.getUTCMonth() - base.getUTCMonth());
        break;
      }
      case 'yearly':
        k = new Date(today).getUTCFullYear() - base.getUTCFullYear();
        break;
      default:
        return null;
    }

    // The month/year estimate can overshoot by one when today's day-of-month
    // is before the anchor's.
    while (k > 0 && occurrence(k).getTime() > today) k--;
    if (k < 1) return null;

    return {
      due: occurrence(k),
      previous: occurrence(k - 1),
      k,
      occurrence,
      today,
    };
  }

  /**
   * Every occurrence due in the last `lookbackDays` (business day), oldest
   * first, so a missed cron run (deploy, outage, a held lock) still adds the
   * day it skipped. The template's own period is never included, and nothing
   * older than the window is back-filled.
   */
  computeDuePeriods(
    anchor: Date,
    frequency: string | null,
    timezone = 'UTC',
    lookbackDays = CATCH_UP_DAYS,
  ): { due: Date; previous: Date }[] {
    const current = this.computeCurrentPeriod(anchor, frequency, timezone);
    if (!current) return [];
    const floor = current.today - lookbackDays * DAY_MS;
    const out: { due: Date; previous: Date }[] = [];
    for (let k = current.k; k >= 1 && out.length < CATCH_UP_DAYS + 1; k--) {
      const due = current.occurrence(k);
      if (due.getTime() < floor) break;
      out.push({ due, previous: current.occurrence(k - 1) });
    }
    return out.reverse();
  }
}

/** How far back a missed occurrence is still added (one month and a bit). */
const CATCH_UP_DAYS = 35;

const DAY_MS = 24 * 60 * 60 * 1000;

/** `date` plus `months` calendar months, clamped to the target month's end. */
function addMonthsClamped(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(date.getUTCDate(), lastDay)));
}

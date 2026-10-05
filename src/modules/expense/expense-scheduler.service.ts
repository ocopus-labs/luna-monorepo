import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { PrismaService } from 'src/modules/prisma/prisma.service';

@Injectable()
export class ExpenseSchedulerService {
  private readonly logger = new Logger(ExpenseSchedulerService.name);

  constructor(private prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  @CronLock('expense:recurring')
  async processRecurringExpenses(): Promise<void> {
    this.logger.log('Processing recurring expenses...');

    const recurringExpenses = await this.prisma.expense.findMany({
      where: {
        isRecurring: true,
        recurringFrequency: { not: null },
      },
      include: {
        restaurant: { select: { settings: true } },
      },
    });

    let created = 0;
    let skipped = 0;

    for (const expense of recurringExpenses) {
      try {
        // Skip if past recurring end date
        if (expense.recurringEndDate && new Date() > expense.recurringEndDate) {
          skipped++;
          continue;
        }

        const bizTimezone =
          (expense.restaurant?.settings as any)?.timezone || 'UTC';
        // Anchor on the template's own expenseDate: the template *is* the
        // first occurrence, so generation starts one period after it.
        const period = this.computeCurrentPeriod(
          expense.expenseDate ?? expense.createdAt,
          expense.recurringFrequency,
          bizTimezone,
        );

        if (!period) {
          skipped++;
          continue;
        }
        const nextDueDate = period.due;

        // Check if an expense was already created for this period. The window
        // is half-open, (previous occurrence, due]: the previous period's
        // clone sits exactly on `previous` and must not count, or every other
        // period would be skipped (CAT-06).
        const existingForPeriod = await this.prisma.expense.findFirst({
          where: {
            restaurantId: expense.restaurantId,
            title: expense.title,
            categoryId: expense.categoryId,
            expenseDate: {
              gt: period.previous,
              lte: nextDueDate,
            },
            id: { not: expense.id },
          },
        });

        if (existingForPeriod) {
          skipped++;
          continue;
        }

        // Create a new expense clone
        await this.prisma.expense.create({
          data: {
            restaurantId: expense.restaurantId,
            categoryId: expense.categoryId,
            title: expense.title,
            description: expense.description,
            amount: expense.amount,
            currency: expense.currency,
            expenseDate: nextDueDate,
            paymentMethod: expense.paymentMethod,
            vendorName: expense.vendorName,
            vendorContact: expense.vendorContact,
            receiptUrl: expense.receiptUrl,
            taxAmount: expense.taxAmount,
            taxPercentage: expense.taxPercentage,
            isRecurring: false, // Clone is not itself recurring
            tags: expense.tags,
            notes: `Auto-generated from recurring expense`,
            status: 'pending',
            createdBy: expense.createdBy,
          },
        });

        created++;
      } catch (error) {
        this.logger.error(
          `Failed to process recurring expense ${expense.id}: ${error.message}`,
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
  ): { due: Date; previous: Date } | null {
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

    const occurrence = (k: number): Date | null => {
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
          return null;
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

    return { due: occurrence(k), previous: occurrence(k - 1) };
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `date` plus `months` calendar months, clamped to the target month's end. */
function addMonthsClamped(date: Date, months: number): Date {
  const y = date.getUTCFullYear();
  const m = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(date.getUTCDate(), lastDay)));
}

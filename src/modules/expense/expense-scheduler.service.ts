import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from 'src/modules/prisma/prisma.service';

@Injectable()
export class ExpenseSchedulerService {
  private readonly logger = new Logger(ExpenseSchedulerService.name);

  constructor(private prisma: PrismaService) {}

  @Cron(CronExpression.EVERY_DAY_AT_1AM)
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
        const nextDueDate = this.computeNextDueDate(
          expense.createdAt,
          expense.recurringFrequency,
          bizTimezone,
        );

        if (!nextDueDate || nextDueDate > new Date()) {
          skipped++;
          continue;
        }

        // Check if an expense was already created for this period
        const existingForPeriod = await this.prisma.expense.findFirst({
          where: {
            restaurantId: expense.restaurantId,
            title: expense.title,
            categoryId: expense.categoryId,
            expenseDate: {
              gte: this.getPeriodStart(nextDueDate, expense.recurringFrequency),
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
   * Compute the most recent past due date using UTC to avoid
   * timezone drift when the server runs in a different timezone
   * than the restaurant.
   */
  private computeNextDueDate(
    createdAt: Date,
    frequency: string,
    timezone = 'UTC',
  ): Date | null {
    // Compute "now" in the business's timezone
    const nowInTz = new Date(
      new Date().toLocaleString('en-US', { timeZone: timezone }),
    );
    const date = new Date(
      Date.UTC(
        createdAt.getUTCFullYear(),
        createdAt.getUTCMonth(),
        createdAt.getUTCDate(),
      ),
    );
    const nowUtc = new Date(
      Date.UTC(nowInTz.getFullYear(), nowInTz.getMonth(), nowInTz.getDate()),
    );

    switch (frequency) {
      case 'daily':
        while (date <= nowUtc) date.setUTCDate(date.getUTCDate() + 1);
        date.setUTCDate(date.getUTCDate() - 1);
        return date;

      case 'weekly':
        while (date <= nowUtc) date.setUTCDate(date.getUTCDate() + 7);
        date.setUTCDate(date.getUTCDate() - 7);
        return date;

      case 'monthly':
        while (date <= nowUtc) date.setUTCMonth(date.getUTCMonth() + 1);
        date.setUTCMonth(date.getUTCMonth() - 1);
        return date;

      case 'yearly':
        while (date <= nowUtc) date.setUTCFullYear(date.getUTCFullYear() + 1);
        date.setUTCFullYear(date.getUTCFullYear() - 1);
        return date;

      default:
        return null;
    }
  }

  private getPeriodStart(dueDate: Date, frequency: string): Date {
    const start = new Date(dueDate);

    switch (frequency) {
      case 'daily':
        start.setDate(start.getDate() - 1);
        break;
      case 'weekly':
        start.setDate(start.getDate() - 7);
        break;
      case 'monthly':
        start.setMonth(start.getMonth() - 1);
        break;
      case 'yearly':
        start.setFullYear(start.getFullYear() - 1);
        break;
    }

    return start;
  }
}

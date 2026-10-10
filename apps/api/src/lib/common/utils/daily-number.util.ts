import type { Prisma } from '@prisma/client';
import { formatDateOnlyInTz, isValidTimeZone } from './date.util';

/**
 * BE-ORD-11 / BE-POS-09: the short order number staff and customers call out
 * (1, 2, 3 …), restarting at the start of each business-timezone day.
 *
 * Call inside the order-create transaction. The counter row for the business
 * and day is bumped with one `INSERT … ON CONFLICT … DO UPDATE … RETURNING`,
 * which takes the row lock until the transaction ends: concurrent creates for
 * the same business wait their turn, and a rolled-back create gives its
 * number back. `(restaurant_id, business_day, daily_number)` is also unique on
 * `orders` as a backstop.
 */
export interface DailyNumber {
  dailyNumber: number;
  /** YYYY-MM-DD in the business timezone. */
  businessDay: string;
}

type DailyNumberTx = Pick<
  Prisma.TransactionClient,
  '$queryRawUnsafe' | 'restaurant'
>;

export async function assignDailyNumber(
  tx: DailyNumberTx,
  restaurantId: string,
  now: Date = new Date(),
  /**
   * The business's timezone when the caller already read it (before opening
   * the transaction), saving a round-trip inside it. Omit to read it here.
   */
  knownTimezone?: string | null,
): Promise<DailyNumber> {
  const timezone =
    knownTimezone !== undefined
      ? knownTimezone
      : (
          await tx.restaurant.findUnique({
            where: { id: restaurantId },
            select: { timezone: true },
          })
        )?.timezone;
  const tz = timezone && isValidTimeZone(timezone) ? timezone : 'UTC';
  const businessDay = formatDateOnlyInTz(now, tz);
  const rows = await tx.$queryRawUnsafe<Array<{ last_number: number }>>(
    `INSERT INTO "order_day_counters" ("restaurant_id", "day", "last_number", "updated_at")
     VALUES ($1, $2, 1, CURRENT_TIMESTAMP)
     ON CONFLICT ("restaurant_id", "day")
     DO UPDATE SET "last_number" = "order_day_counters"."last_number" + 1, "updated_at" = CURRENT_TIMESTAMP
     RETURNING "last_number"`,
    restaurantId,
    businessDay,
  );
  const dailyNumber = Number(rows?.[0]?.last_number);
  if (!Number.isInteger(dailyNumber) || dailyNumber < 1) {
    throw new Error('Could not assign the daily order number');
  }
  return { dailyNumber, businessDay };
}

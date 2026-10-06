import type { PrismaService } from 'src/modules/prisma/prisma.service';
import { formatDateOnlyInTz, isValidTimeZone } from './date.util';

/**
 * Today's calendar date (`YYYY-MM-DD`) in the business's own timezone
 * (`Restaurant.timezone`), for date-string columns such as
 * `Reservation.reservationDate`.
 *
 * BE-DR-08: these lookups used `new Date().toISOString()`, the server's UTC
 * date, so between midnight and 05:30 IST an Indian restaurant saw
 * yesterday's reservations on the floor plan. A missing or unknown zone
 * falls back to UTC (the column default).
 */
export async function businessToday(
  prisma: Pick<PrismaService, 'restaurant'>,
  restaurantId: string,
  now: Date = new Date(),
): Promise<string> {
  const row = await prisma.restaurant.findUnique({
    where: { id: restaurantId },
    select: { timezone: true },
  });
  const tz =
    row?.timezone && isValidTimeZone(row.timezone) ? row.timezone : 'UTC';
  return formatDateOnlyInTz(now, tz);
}

import { NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

/**
 * Safe writes to `Restaurant.settings`.
 *
 * `settings` is one JSON blob shared by many screens (general settings,
 * payment methods and credentials, UPI, GST/tax, loyalty, ordering, online
 * ordering). Every writer used to read the blob, change its own key and write
 * the whole blob back, so two saves in parallel (payment methods + UPI, say)
 * each wrote a blob that lacked the other's change: the last one won and the
 * other was silently lost.
 *
 * Every writer now does its read-modify-write inside a transaction that first
 * takes the business row lock, so concurrent writers serialise and each one
 * merges into the blob the previous one committed.
 */

export type BusinessSettings = Record<string, any>;

type SettingsTx = Pick<
  Prisma.TransactionClient,
  'restaurant' | '$queryRawUnsafe'
>;

/**
 * Lock the business row (`SELECT … FOR UPDATE`) and read its settings. Call
 * inside `prisma.$transaction`, then write the merged blob with
 * `tx.restaurant.update` in the same transaction.
 */
export async function readSettingsForUpdate(
  tx: SettingsTx,
  restaurantId: string,
): Promise<BusinessSettings> {
  await tx.$queryRawUnsafe(
    'SELECT id FROM "restaurants" WHERE id = $1 FOR UPDATE',
    restaurantId,
  );
  const row = await tx.restaurant.findUnique({
    where: { id: restaurantId },
    select: { settings: true },
  });
  if (!row) throw new NotFoundException('Business not found');
  return { ...((row.settings ?? {}) as BusinessSettings) };
}

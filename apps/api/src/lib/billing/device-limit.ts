import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { resolveEntitlement, type EntitlementPrisma } from './entitlement';

/**
 * The paired-device limit (pricing v3 §3.12: Free 1, Starter 3, Growth and
 * up unlimited; a `tier:` grant lends its tier's limit).
 *
 * Enforced only where a device is added: issuing a pairing code and
 * claiming one, each inside a transaction that holds the business's device
 * advisory lock (`lockBusinessDevices`), so two claims racing for the last
 * place serialise and the second sees the first's row. Devices already over
 * the limit (a downgrade, or paired before v3) are never revoked: the limit
 * only stops new ones.
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

/** Transaction-scoped lock on a business's device set (PgBouncer-safe). */
export async function lockBusinessDevices(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  businessId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`devices:${businessId}`}))`;
}

export interface DeviceLimitCheck {
  allowed: boolean;
  /** Active (not revoked) shared devices paired to the business. */
  used: number;
  /** -1 = unlimited. */
  limit: number;
}

export type DeviceLimitPrisma = EntitlementPrisma & {
  device: Pick<Prisma.TransactionClient['device'], 'count'>;
};

/**
 * Whether the business may pair one more shared device. Pass the
 * transaction that holds `lockBusinessDevices` so the count and the insert
 * agree. Personal devices (no business) never count.
 */
export async function checkDeviceLimitIn(
  db: DeviceLimitPrisma,
  restaurantId: string,
): Promise<DeviceLimitCheck> {
  // An empty id would drop the filter and count every tenant's devices.
  if (!restaurantId) throw new Error('checkDeviceLimitIn needs a business id');
  const [entitlement, used] = await Promise.all([
    resolveEntitlement(db, restaurantId),
    db.device.count({
      where: { restaurantId, kind: 'shared', revokedAt: null },
    }),
  ]);
  const limit = entitlement.limits.devices;
  return { allowed: limit === -1 || used < limit, used, limit };
}

/** 409 `DEVICE_LIMIT` with `{ used, limit }` (the device dialog's upsell). */
export function deviceLimitRefusal(check: DeviceLimitCheck): ConflictException {
  const { used, limit } = check;
  return new ConflictException({
    code: 'DEVICE_LIMIT',
    used,
    limit,
    details: { used, limit },
    message: `This business has ${used} paired ${used === 1 ? 'device' : 'devices'} and its plan includes ${limit}. Remove one or upgrade to pair another.`,
  });
}

/** Throws `DEVICE_LIMIT` unless one more device fits (call under the lock). */
export async function assertDeviceLimit(
  db: DeviceLimitPrisma,
  restaurantId: string,
): Promise<void> {
  const check = await checkDeviceLimitIn(db, restaurantId);
  if (!check.allowed) throw deviceLimitRefusal(check);
}

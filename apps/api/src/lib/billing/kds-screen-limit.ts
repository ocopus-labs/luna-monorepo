import { ConflictException } from '@nestjs/common';
import { kdsScreenLimit } from '@ocopus/domain';
import type { Prisma } from '@prisma/client';
import { resolveEntitlement, type EntitlementPrisma } from './entitlement';

/**
 * The kitchen screen limit (pricing v4, DECISIONS #5): Starter runs one
 * kitchen screen, Growth and up any number (`KDS_SCREEN_LIMITS`; a `tier:`
 * grant lends its tier's limit). A kitchen screen is an active kitchen
 * station: each one is its own board on the kitchen display.
 *
 * Enforced only where a screen is added (creating a station, switching an
 * inactive one back on), inside a transaction that holds the business's
 * station advisory lock, so two creates racing for the last place
 * serialise. Stations already over the limit (a downgrade) are never
 * switched off: the limit only stops new ones, as with devices.
 *
 * Plain functions, no `@Injectable` (src/lib).
 */

/** Transaction-scoped lock on a business's kitchen stations (PgBouncer-safe). */
export async function lockBusinessKitchenScreens(
  tx: Pick<Prisma.TransactionClient, '$executeRaw'>,
  businessId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`kitchen-screens:${businessId}`}))`;
}

export interface KdsScreenLimitCheck {
  allowed: boolean;
  /** Active kitchen stations of the business. */
  used: number;
  /** -1 = unlimited. */
  limit: number;
}

export type KdsScreenLimitPrisma = EntitlementPrisma & {
  kitchenStation: Pick<Prisma.TransactionClient['kitchenStation'], 'count'>;
};

/**
 * Whether the business may run one more kitchen screen. Pass the
 * transaction that holds `lockBusinessKitchenScreens`.
 */
export async function checkKdsScreenLimitIn(
  db: KdsScreenLimitPrisma,
  businessId: string,
): Promise<KdsScreenLimitCheck> {
  // An empty id would drop the filter and count every tenant's stations.
  if (!businessId) throw new Error('checkKdsScreenLimitIn needs a business id');
  const [entitlement, used] = await Promise.all([
    resolveEntitlement(db, businessId),
    db.kitchenStation.count({ where: { businessId, isActive: true } }),
  ]);
  const limit = kdsScreenLimit(entitlement.tier, entitlement.grants);
  return { allowed: limit === -1 || used < limit, used, limit };
}

/** 409 `KDS_SCREEN_LIMIT` with `{ used, limit }`. */
export function kdsScreenLimitRefusal(
  check: KdsScreenLimitCheck,
): ConflictException {
  const { used, limit } = check;
  return new ConflictException({
    code: 'KDS_SCREEN_LIMIT',
    details: { used, limit },
    message: `This business runs ${used} kitchen ${used === 1 ? 'screen' : 'screens'} and its plan includes ${limit}. Switch one off or upgrade to add another.`,
  });
}

/** Throws `KDS_SCREEN_LIMIT` unless one more screen fits (call under the lock). */
export async function assertKdsScreenLimit(
  db: KdsScreenLimitPrisma,
  businessId: string,
): Promise<void> {
  const check = await checkKdsScreenLimitIn(db, businessId);
  if (!check.allowed) throw kdsScreenLimitRefusal(check);
}

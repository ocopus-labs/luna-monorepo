import type { Prisma } from '@prisma/client';

/**
 * ML-1 (MULTI-LOCATION-OPTIONS "Decision 2026-11-16", PD-23): from when HQ
 * reads an outlet, `businesses.franchise_visible_from`.
 *
 * "Same owner" is the one fact the schema already holds: the outlet's
 * `owner_id` is the franchise's founding `owner_id`. Such an outlet is the
 * owner's own store, so HQ (the owner and the people they put in HQ) sees it
 * from its first day, unless the owner turns that off. Every other outlet (a
 * franchisee, or a co-owner's own business) is clipped at its join, as
 * before. A later company preset (ML-6) may choose the value per company; it
 * writes the same column and the read guard below still applies.
 *
 * Two layers, so a missed write can never widen a franchisee's window:
 * - writes (`restampVisibleFrom`, `writeHistoryChoice`) set the column by
 *   the rule, inside the transaction that changes membership or ownership;
 * - every read (`effectiveVisibleFrom`, used by `hqScope`) re-checks the
 *   ownership and ignores the column for another owner's outlet.
 */

/** The outlet's owner is the franchise's owner (both known, equal). */
export function isSameOwner(
  ownerId: string | null | undefined,
  franchiseOwnerId: string | null | undefined,
): boolean {
  return !!ownerId && ownerId === franchiseOwnerId;
}

export interface VisibilityFacts {
  ownerId: string | null | undefined;
  franchiseOwnerId: string | null | undefined;
  joinedAt: Date | null;
  visibleFrom: Date | null;
}

/**
 * The instant HQ reads the outlet from. Fail closed: no join stamp reads as
 * `now`; another owner's outlet is clipped at its join whatever the column
 * says; the owner's own outlet reads from the column, never later than the
 * join.
 */
export function effectiveVisibleFrom(f: VisibilityFacts, now: Date): Date {
  const joined = f.joinedAt ?? now;
  if (!f.visibleFrom || !isSameOwner(f.ownerId, f.franchiseOwnerId)) {
    return joined;
  }
  return f.visibleFrom < joined ? f.visibleFrom : joined;
}

/**
 * Whether HQ is shown the outlet's history from before it joined: its
 * window starts at (or before) the business's creation.
 */
export function showsHistoryBeforeJoin(
  visibleFrom: Date | null,
  createdAt: Date,
): boolean {
  return !!visibleFrom && visibleFrom.getTime() <= createdAt.getTime();
}

type RawWriter = Pick<Prisma.TransactionClient, '$executeRaw'>;

/**
 * Sets `franchise_visible_from` by the rule for the named businesses that
 * are in a franchise: the franchise owner's own outlet from `created_at`,
 * any other from `franchise_joined_at`. Call it in the transaction that
 * links an outlet or changes its owner (after the owner moved), so an outlet
 * sold to someone else is clipped again in the same commit.
 */
export async function restampVisibleFrom(
  tx: RawWriter,
  businessIds: readonly string[],
): Promise<number> {
  if (!businessIds.length) return 0;
  return tx.$executeRaw`
    UPDATE "businesses" b
       SET "franchise_visible_from" = CASE
             WHEN b."owner_id" = f."owner_id" THEN b."created_at"
             ELSE b."franchise_joined_at"
           END
      FROM "franchises" f
     WHERE f."id" = b."franchise_id"
       AND b."id" = ANY(${[...businessIds]}::text[])`;
}

/**
 * The owner's "Show history from before this store joined" choice. Written
 * only while the caller still owns the outlet *and* the franchise (the
 * conditions are in the UPDATE, so a concurrent transfer can't slip past):
 * 1 row on success, 0 when that no longer holds.
 */
export async function writeHistoryChoice(
  tx: RawWriter,
  input: {
    businessId: string;
    franchiseId: string;
    ownerId: string;
    show: boolean;
  },
): Promise<number> {
  return tx.$executeRaw`
    UPDATE "businesses" b
       SET "franchise_visible_from" = CASE
             WHEN ${input.show} THEN b."created_at"
             ELSE b."franchise_joined_at"
           END
      FROM "franchises" f
     WHERE f."id" = b."franchise_id"
       AND b."id" = ${input.businessId}
       AND b."franchise_id" = ${input.franchiseId}
       AND b."owner_id" = ${input.ownerId}
       AND f."owner_id" = b."owner_id"`;
}

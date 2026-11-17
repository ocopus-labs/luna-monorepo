import { Prisma } from '@prisma/client';

/**
 * ML-1 (MULTI-LOCATION-OPTIONS "Decision 2026-11-16", PD-23): from when HQ
 * reads an outlet, `businesses.franchise_visible_from`.
 *
 * "Same owner" is the one fact the schema already holds: the outlet's
 * `owner_id` is the franchise's founding `owner_id`. Such an outlet is the
 * owner's own store, so HQ (the owner and the people they put in HQ) may see
 * it from the day the *current* owner had it: the floor
 * `GREATEST(created_at, owner_since)`, never a previous owner's time. Every
 * other outlet (a franchisee, or a co-owner's own business) is clipped at
 * its join, as before. A business that joined by a join code (relation
 * `franchisee`) consented to "from the moment it joins", so even the
 * founder's starts there; its owner may turn the history on later.
 * A later company preset (ML-6) may choose the value per company; it writes
 * the same column and the read guard below still applies.
 *
 * Two layers, so a missed write can never widen the window:
 * - writes (`restampVisibleFrom`, `writeHistoryChoice`) set the column by
 *   the rule, inside the transaction that changes membership or ownership;
 * - every read (`effectiveVisibleFrom`, used by `hqScope`) re-checks the
 *   ownership, ignores the column for another owner's outlet and never
 *   reads before the floor.
 */

/** The outlet's owner is the franchise's owner (both known, equal). */
export function isSameOwner(
  ownerId: string | null | undefined,
  franchiseOwnerId: string | null | undefined,
): boolean {
  return !!ownerId && ownerId === franchiseOwnerId;
}

/**
 * The earliest instant of the current owner's time: the later of the
 * business's creation and when its current owner took it over.
 */
export function historyFloor(f: {
  createdAt: Date;
  ownerSince?: Date | null;
}): Date {
  return f.ownerSince && f.ownerSince > f.createdAt
    ? f.ownerSince
    : f.createdAt;
}

export interface VisibilityFacts {
  ownerId: string | null | undefined;
  franchiseOwnerId: string | null | undefined;
  joinedAt: Date | null;
  visibleFrom: Date | null;
  createdAt: Date;
  ownerSince?: Date | null;
}

/**
 * The instant HQ reads the outlet from. Fail closed: no join stamp reads as
 * `now`; another owner's outlet is clipped at its join whatever the column
 * says; the owner's own outlet reads from the column (the join when it has
 * none), never before the floor.
 */
export function effectiveVisibleFrom(f: VisibilityFacts, now: Date): Date {
  const joined = f.joinedAt ?? now;
  if (!isSameOwner(f.ownerId, f.franchiseOwnerId)) return joined;
  const floor = historyFloor(f);
  const from = f.visibleFrom ?? joined;
  return from > floor ? from : floor;
}

/** HQ is shown the outlet's history from before it joined. */
export function showsHistoryBeforeJoin(
  visibleFrom: Date | null,
  joinedAt: Date | null,
): boolean {
  return !!visibleFrom && !!joinedAt && visibleFrom < joinedAt;
}

type RawWriter = Pick<Prisma.TransactionClient, '$executeRaw'>;

/** `GREATEST(created_at, owner_since)` on `businesses b`. */
const FLOOR_SQL = Prisma.sql`GREATEST(b."created_at", COALESCE(b."owner_since", b."created_at"))`;

/**
 * Sets `franchise_visible_from` by the rule for the named businesses that
 * are in a franchise: the franchise owner's own outlet from its floor (from
 * its join, never before the floor, when it joined by a code); any other
 * from `franchise_joined_at`. Call it in the transaction that links an
 * outlet or changes its owner (after the owner moved), so an outlet sold to
 * someone else is clipped again in the same commit.
 */
export async function restampVisibleFrom(
  tx: RawWriter,
  businessIds: readonly string[],
): Promise<number> {
  if (!businessIds.length) return 0;
  return tx.$executeRaw`
    UPDATE "businesses" b
       SET "franchise_visible_from" = CASE
             WHEN b."owner_id" <> f."owner_id" THEN b."franchise_joined_at"
             WHEN b."franchise_relation" = 'franchisee'
               THEN GREATEST(b."franchise_joined_at", ${FLOOR_SQL})
             ELSE ${FLOOR_SQL}
           END
      FROM "franchises" f
     WHERE f."id" = b."franchise_id"
       AND b."id" = ANY(${[...businessIds]}::text[])`;
}

/**
 * The owner's "Show history from before this store joined": on reads from
 * the floor, off from the join (never before the floor either way). Written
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
             WHEN ${input.show} THEN ${FLOOR_SQL}
             ELSE GREATEST(b."franchise_joined_at", ${FLOOR_SQL})
           END
      FROM "franchises" f
     WHERE f."id" = b."franchise_id"
       AND b."id" = ${input.businessId}
       AND b."franchise_id" = ${input.franchiseId}
       AND b."owner_id" = ${input.ownerId}
       AND f."owner_id" = b."owner_id"`;
}
